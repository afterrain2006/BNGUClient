// Standalone experiment. Does not change the production Tauri video path.
#include <windows.h>
#include <mmsystem.h>
#include <d3d11.h>
#include <dxgi1_3.h>
#include <dcomp.h>
#include <wrl.h>
#include <WebView2.h>
#include <chrono>
#include <iostream>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>
#include <algorithm>
#include <iomanip>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_d3d11va.h>
}
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Callback;
using Clock = std::chrono::steady_clock;
static void check(HRESULT hr, const char* operation) {
    if (FAILED(hr)) { std::ostringstream s; s << operation << " HRESULT=0x" << std::hex << unsigned(hr); throw std::runtime_error(s.str()); }
}
static void avcheck(int result, const char* operation) {
    if (result < 0) { char msg[256]; av_strerror(result, msg, sizeof(msg)); throw std::runtime_error(std::string(operation) + ": " + msg); }
}
static double millis(Clock::duration duration) { return std::chrono::duration<double, std::milli>(duration).count(); }
static AVPixelFormat gpuFormat(AVCodecContext*, const AVPixelFormat* formats) {
    for (; *formats != AV_PIX_FMT_NONE; ++formats) if (*formats == AV_PIX_FMT_D3D11) return *formats;
    return AV_PIX_FMT_NONE; // No silent software fallback: this probe must demonstrate hardware decode.
}
struct Probe {
    HWND window{};
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11VideoDevice> videoDevice;
    ComPtr<ID3D11VideoContext> videoContext;
    ComPtr<IDXGISwapChain2> swap;
    ComPtr<IDCompositionDevice> composition;
    ComPtr<IDCompositionTarget> target;
    ComPtr<IDCompositionVisual> root, videoVisual, hudVisual;
    ComPtr<ID3D11VideoProcessorEnumerator> processorEnum;
    ComPtr<ID3D11VideoProcessor> processor;
    ComPtr<ICoreWebView2Environment> environment;
    ComPtr<ICoreWebView2CompositionController> webComposition;
    ComPtr<ICoreWebView2Controller> webController;
    ComPtr<ICoreWebView2> web;
    AVBufferRef* hwDevice{};
    AVCodecContext* decoder{};
    AVFormatContext* input{};
    AVPacket* packet{av_packet_alloc()};
    AVFrame* frame{av_frame_alloc()};
    std::string source;
    std::wstring adapterName;
    int stream{-1}, width{}, height{}, clicks{}, restarts{};
    unsigned frames{}, packets{}, hardwareFrames{};
    double decodeTotal{}, presentTotal{}, decodeMax{}, presentMax{};
    bool webReady{}, done{};
    double fps{30};
    int duration{30};
    Clock::time_point started{Clock::now()}, nextFrame{Clock::now()}, nextStats{Clock::now()};
    std::ofstream log;
    ~Probe() {
        if (webController) webController->Close();
        av_frame_free(&frame); av_packet_free(&packet); avcodec_free_context(&decoder);
        avformat_close_input(&input); av_buffer_unref(&hwDevice);
    }
    void record(const std::string& s) { std::cout << s << std::endl; log << s << std::endl; }
    void initGpu(bool intel) {
        ComPtr<IDXGIFactory2> factory; check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)), "CreateDXGIFactory");
        ComPtr<IDXGIAdapter1> adapter;
        for (UINT i = 0; ; ++i) {
            ComPtr<IDXGIAdapter1> candidate;
            if (factory->EnumAdapters1(i, &candidate) == DXGI_ERROR_NOT_FOUND) break;
            DXGI_ADAPTER_DESC1 desc{}; candidate->GetDesc1(&desc);
            if ((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) == 0 && desc.VendorId == (intel ? 0x8086u : 0x10deu)) {
                adapter = candidate; adapterName = desc.Description; break;
            }
        }
        if (!adapter) throw std::runtime_error("Requested GPU adapter is not present");
        check(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
            D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, &context), "D3D11CreateDevice");
        check(device.As(&videoDevice), "ID3D11VideoDevice");
        check(context.As(&videoContext), "ID3D11VideoContext");
        hwDevice = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_D3D11VA);
        if (!hwDevice) throw std::runtime_error("av_hwdevice_ctx_alloc failed");
        auto* d = reinterpret_cast<AVD3D11VADeviceContext*>(reinterpret_cast<AVHWDeviceContext*>(hwDevice->data)->hwctx);
        d->device = device.Get(); d->device->AddRef();
        d->device_context = context.Get(); d->device_context->AddRef();
        avcheck(av_hwdevice_ctx_init(hwDevice), "av_hwdevice_ctx_init");
        DXGI_SWAP_CHAIN_DESC1 desc{};
        desc.Width = 1280; desc.Height = 720; desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        desc.SampleDesc.Count = 1; desc.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
        desc.BufferCount = 2; desc.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL;
        desc.AlphaMode = DXGI_ALPHA_MODE_IGNORE;
        desc.Flags = DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT;
        ComPtr<IDXGISwapChain1> swap1;
        check(factory->CreateSwapChainForComposition(device.Get(), &desc, nullptr, &swap1), "CreateSwapChainForComposition");
        check(swap1.As(&swap), "IDXGISwapChain2");
        check(swap->SetMaximumFrameLatency(1), "SetMaximumFrameLatency");
        ComPtr<IDXGIDevice> dxgiDevice; check(device.As(&dxgiDevice), "IDXGIDevice");
        check(DCompositionCreateDevice(dxgiDevice.Get(), IID_PPV_ARGS(&composition)), "DCompositionCreateDevice");
        check(composition->CreateTargetForHwnd(window, TRUE, &target), "CreateTargetForHwnd");
        check(composition->CreateVisual(&root), "CreateVisual root");
        check(composition->CreateVisual(&videoVisual), "CreateVisual video");
        check(composition->CreateVisual(&hudVisual), "CreateVisual hud");
        check(videoVisual->SetContent(swap.Get()), "SetContent video");
        check(root->AddVisual(videoVisual.Get(), FALSE, nullptr), "Add video");
        check(root->AddVisual(hudVisual.Get(), TRUE, videoVisual.Get()), "Add HUD above video");
        check(target->SetRoot(root.Get()), "SetRoot");
        check(composition->Commit(), "Commit");
        std::wcout << L"GPU: " << adapterName << std::endl;
        record(std::string("GPU vendor=") + (intel ? "Intel" : "NVIDIA") + " device=shared_decode_and_present");
    }
    void openSource() {
        avformat_close_input(&input);
        avcheck(avformat_open_input(&input, source.c_str(), nullptr, nullptr), "open H.265 source");
        avcheck(avformat_find_stream_info(input, nullptr), "find stream info");
        stream = av_find_best_stream(input, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
        avcheck(stream, "find video stream");
        auto* s = input->streams[stream];
        if (s->codecpar->codec_id != AV_CODEC_ID_HEVC) throw std::runtime_error("Expected HEVC input");
        if (!decoder) {
            decoder = avcodec_alloc_context3(avcodec_find_decoder(AV_CODEC_ID_HEVC));
            if (!decoder) throw std::runtime_error("decoder allocation failed");
            avcheck(avcodec_parameters_to_context(decoder, s->codecpar), "copy decoder parameters");
            decoder->hw_device_ctx = av_buffer_ref(hwDevice); decoder->get_format = gpuFormat;
            decoder->thread_count = 1; decoder->flags |= AV_CODEC_FLAG_LOW_DELAY;
            avcheck(avcodec_open2(decoder, avcodec_find_decoder(AV_CODEC_ID_HEVC), nullptr), "open HEVC D3D11VA decoder");
            // Raw HEVC has no container timestamps: prefer its bitstream rate.
            if (s->r_frame_rate.num && s->r_frame_rate.den) fps = av_q2d(s->r_frame_rate);
            if (fps < 1 || fps > 240) fps = 30;
        } else { avcodec_flush_buffers(decoder); ++restarts; }
    }
    void initHud() {
        check(CreateCoreWebView2EnvironmentWithOptions(nullptr, L"webview2-profile", nullptr,
          Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([this](HRESULT hr, ICoreWebView2Environment* env) -> HRESULT {
            try {
                check(hr, "Create WebView2 environment"); environment = env;
                ComPtr<ICoreWebView2Environment3> env3; check(env->QueryInterface(IID_PPV_ARGS(&env3)), "WebView2 environment3");
                check(env3->CreateCoreWebView2CompositionController(window,
                  Callback<ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler>([this](HRESULT result, ICoreWebView2CompositionController* ctrl) -> HRESULT {
                    try {
                        check(result, "Create composition controller"); webComposition = ctrl;
                        check(ctrl->QueryInterface(IID_PPV_ARGS(&webController)), "Web controller");
                        ComPtr<ICoreWebView2Controller2> ctrl2; check(webController.As(&ctrl2), "Controller2");
                        check(ctrl2->put_DefaultBackgroundColor({0, 0, 0, 0}), "Transparent WebView2 background");
                        check(ctrl->put_RootVisualTarget(hudVisual.Get()), "Attach HUD visual");
                        check(webController->get_CoreWebView2(&web), "Get CoreWebView2");
                        EventRegistrationToken token;
                        check(web->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                          [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                            LPWSTR message = nullptr;
                            if (SUCCEEDED(args->TryGetWebMessageAsString(&message))) {
                                if (std::wstring(message) == L"hud-click") { ++clicks; record("HUD_CLICK count=" + std::to_string(clicks)); }
                                if (std::wstring(message) == L"hud-ready") { webReady = true; record("HUD_READY transparent_composition_controller=1"); }
                                CoTaskMemFree(message);
                            }
                            return S_OK;
                          }).Get(), &token), "WebMessageReceived");
                        check(web->NavigateToString(LR"HTML(<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:#eaffff;font:16px 'Segoe UI',sans-serif}
.panel{position:absolute;left:24px;top:22px;background:#071b29c9;border:1px solid #46e4d8aa;padding:16px 20px;border-radius:12px;box-shadow:0 4px 20px #0005}
h2{margin:0 0 8px;font-size:20px}p{margin:7px 0}.small{font-size:13px;color:#bdd1dc}button{background:#4de1d1;border:0;border-radius:6px;padding:9px 15px;color:#082a32;cursor:pointer;font:inherit}
#cross{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:44px monospace;color:#50ffe5;text-shadow:0 0 4px #000}
#bottom{position:absolute;bottom:22px;left:24px;right:24px;display:flex;justify-content:space-between;background:#071b29c9;padding:12px 16px;border-radius:8px}
</style></head><body><div class="panel"><h2>H.265 GPU video + transparent WebView2</h2><p id="stats">Waiting for hardware frames...</p><p class="small">Video stays on GPU; HTML is composited above it.</p><button onclick="this.textContent='HUD clicks: '+(++window.n);chrome.webview.postMessage('hud-click')">Test HUD input</button></div><div id="cross">+</div><div id="bottom"><span>Native video probe / separate from BNGUClient</span><span id="clock"></span></div><script>window.n=0;setInterval(()=>document.getElementById('clock').textContent=new Date().toLocaleTimeString(),100);chrome.webview.postMessage('hud-ready');</script></body></html>)HTML"), "NavigateToString");
                        resize(); check(webController->put_IsVisible(TRUE), "Show HUD");
                        check(composition->Commit(), "Commit HUD");
                    } catch (const std::exception& e) { record(e.what()); PostMessage(window, WM_CLOSE, 0, 0); }
                    return S_OK;
                  }).Get()), "Create composition WebView2");
            } catch (const std::exception& e) { record(e.what()); PostMessage(window, WM_CLOSE, 0, 0); }
            return S_OK;
          }).Get()), "CreateCoreWebView2EnvironmentWithOptions");
    }
    void resize() {
        RECT bounds{}; GetClientRect(window, &bounds);
        if (bounds.right <= 0 || bounds.bottom <= 0) return;
        if (webController) check(webController->put_Bounds(bounds), "HUD resize");
        if (videoVisual) {
            ComPtr<IDCompositionScaleTransform> scale;
            check(composition->CreateScaleTransform(&scale), "Scale transform");
            scale->SetScaleX(bounds.right / 1280.0f); scale->SetScaleY(bounds.bottom / 720.0f);
            videoVisual->SetTransform(scale.Get()); composition->Commit();
        }
    }
    void render() {
        if (frame->format != AV_PIX_FMT_D3D11 || !frame->hw_frames_ctx) throw std::runtime_error("CPU frame received: hardware path validation failed");
        ++hardwareFrames;
        auto* texture = reinterpret_cast<ID3D11Texture2D*>(frame->data[0]);
        UINT slice = static_cast<UINT>(reinterpret_cast<uintptr_t>(frame->data[1]));
        if (width != frame->width || height != frame->height) {
            width = frame->width; height = frame->height;
            D3D11_VIDEO_PROCESSOR_CONTENT_DESC desc{}; desc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
            desc.InputWidth = width; desc.InputHeight = height; desc.OutputWidth = 1280; desc.OutputHeight = 720;
            desc.InputFrameRate = {static_cast<UINT>(fps * 1000), 1000}; desc.OutputFrameRate = desc.InputFrameRate;
            desc.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
            processor.Reset(); processorEnum.Reset();
            check(videoDevice->CreateVideoProcessorEnumerator(&desc, &processorEnum), "VideoProcessorEnumerator");
            check(videoDevice->CreateVideoProcessor(processorEnum.Get(), 0, &processor), "CreateVideoProcessor");
            videoContext->VideoProcessorSetStreamAutoProcessingMode(processor.Get(), 0, FALSE);
            D3D11_VIDEO_PROCESSOR_COLOR_SPACE color{};
            color.YCbCr_Matrix = 1; color.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
            videoContext->VideoProcessorSetStreamColorSpace(processor.Get(), 0, &color);
            color.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_0_255;
            videoContext->VideoProcessorSetOutputColorSpace(processor.Get(), &color);
        }
        ComPtr<ID3D11Texture2D> backbuffer; check(swap->GetBuffer(0, IID_PPV_ARGS(&backbuffer)), "Get backbuffer");
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC in{}; in.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D; in.Texture2D.ArraySlice = slice;
        ComPtr<ID3D11VideoProcessorInputView> inputView;
        check(videoDevice->CreateVideoProcessorInputView(texture, processorEnum.Get(), &in, &inputView), "GPU decoder texture input view");
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC out{}; out.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
        ComPtr<ID3D11VideoProcessorOutputView> outputView;
        check(videoDevice->CreateVideoProcessorOutputView(backbuffer.Get(), processorEnum.Get(), &out, &outputView), "GPU backbuffer output view");
        D3D11_VIDEO_PROCESSOR_STREAM streamDesc{}; streamDesc.Enable = TRUE; streamDesc.pInputSurface = inputView.Get();
        RECT src{0, 0, width, height}, dst{0, 0, 1280, 720};
        videoContext->VideoProcessorSetStreamSourceRect(processor.Get(), 0, TRUE, &src);
        videoContext->VideoProcessorSetStreamDestRect(processor.Get(), 0, TRUE, &dst);
        check(videoContext->VideoProcessorBlt(processor.Get(), outputView.Get(), frames, 1, &streamDesc), "VideoProcessorBlt GPU");
        check(swap->Present(0, 0), "Present");
    }
    void tick() {
        auto now = Clock::now();
        if (millis(now - started) > duration * 1000.0) { PostMessage(window, WM_CLOSE, 0, 0); return; }
        if (now < nextFrame) return;
        nextFrame += std::chrono::microseconds(static_cast<long long>(1000000.0 / fps));
        // File playback is paced; never burst through overdue frames to build a presentation queue.
        if (now - nextFrame > std::chrono::milliseconds(100)) nextFrame = now;
        auto begin = Clock::now();
        bool got = false;
        for (int attempt = 0; attempt < 128 && !got; ++attempt) {
            int result = avcodec_receive_frame(decoder, frame);
            if (result == 0) { got = true; break; }
            if (result != AVERROR(EAGAIN) && result != AVERROR_EOF) avcheck(result, "receive hardware frame");
            if (av_read_frame(input, packet) < 0) { openSource(); continue; }
            if (packet->stream_index == stream) { avcheck(avcodec_send_packet(decoder, packet), "send HEVC packet"); ++packets; }
            av_packet_unref(packet);
        }
        if (!got) throw std::runtime_error("No decoded frame after 128 packets");
        double decodeMs = millis(Clock::now() - begin); decodeTotal += decodeMs; decodeMax = std::max(decodeMax, decodeMs);
        begin = Clock::now(); render();
        double presentMs = millis(Clock::now() - begin); presentTotal += presentMs; presentMax = std::max(presentMax, presentMs);
        ++frames; av_frame_unref(frame);
        if (now >= nextStats) {
            nextStats = now + std::chrono::seconds(1);
            stats(false);
            if (webReady) {
                std::wostringstream script;
                script << L"document.getElementById('stats').textContent='" << adapterName << L" | D3D11VA | " << width << L" x " << height << L" | frames " << frames << L"';";
                web->ExecuteScript(script.str().c_str(), nullptr);
            }
        }
    }
    void stats(bool final) {
        double seconds = millis(Clock::now() - started) / 1000.0;
        std::ostringstream s; s << std::fixed << std::setprecision(3)
          << (final ? "FINAL" : "STATS") << " frames=" << frames << " hardware_frames=" << hardwareFrames
          << " packets=" << packets << " loops=" << restarts << " elapsed_s=" << seconds << " presented_fps=" << frames / std::max(seconds, .001)
          << " decode_submit_receive_cpu_ms_avg=" << decodeTotal / std::max(frames, 1u) << " max=" << decodeMax
          << " gpu_blt_present_cpu_ms_avg=" << presentTotal / std::max(frames, 1u) << " max=" << presentMax
          << " hud_ready=" << webReady << " hud_clicks=" << clicks
          << " cpu_readbacks=0 jpeg_encodes=0";
        record(s.str());
    }
};
static Probe* app;
static LRESULT CALLBACK windowProc(HWND hwnd, UINT message, WPARAM wp, LPARAM lp) {
    try {
        if (app) {
            if (message == WM_SIZE) { app->resize(); return 0; }
            if (message == WM_TIMER) { app->tick(); return 0; }
            if (message == WM_MOUSEMOVE || message == WM_LBUTTONDOWN || message == WM_LBUTTONUP) {
                if (app->webComposition) {
                    if (message == WM_LBUTTONDOWN) { SetCapture(hwnd); app->webController->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
                    if (message == WM_LBUTTONUP) ReleaseCapture();
                    POINT point{static_cast<short>(LOWORD(lp)), static_cast<short>(HIWORD(lp))};
                    auto kind = message == WM_MOUSEMOVE ? COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE : message == WM_LBUTTONDOWN ? COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN : COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP;
                    app->webComposition->SendMouseInput(kind, (wp & MK_LBUTTON) ? COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_LEFT_BUTTON : COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS_NONE, 0, point);
                }
                return 0;
            }
        }
    } catch (const std::exception& e) { app->record(std::string("ERROR ") + e.what()); app->done = true; DestroyWindow(hwnd); return 0; }
    if (message == WM_DESTROY) { PostQuitMessage(0); return 0; }
    return DefWindowProc(hwnd, message, wp, lp);
}
int main(int argc, char** argv) {
    if (argc < 2) { std::cerr << "Usage: native-video-probe <test.h265> [seconds=30] [nvidia|intel]\n"; return 2; }
    try {
        check(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED), "CoInitializeEx"); SetProcessDPIAware();
        Probe probe; app = &probe; probe.source = argv[1]; if (argc > 2) probe.duration = std::stoi(argv[2]);
        probe.log.open("probe.log", std::ios::trunc);
        WNDCLASS wc{}; wc.lpfnWndProc = windowProc; wc.hInstance = GetModuleHandle(nullptr); wc.lpszClassName = L"BNGU.NativeVideoProbe"; wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
        RegisterClass(&wc);
        RECT bounds{0, 0, 1280, 720}; AdjustWindowRect(&bounds, WS_OVERLAPPEDWINDOW, FALSE);
        probe.window = CreateWindow(wc.lpszClassName, L"BNGU native H.265 + WebView2 HUD probe", WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT, CW_USEDEFAULT, bounds.right - bounds.left, bounds.bottom - bounds.top, nullptr, nullptr, wc.hInstance, nullptr);
        if (!probe.window) throw std::runtime_error("CreateWindow failed");
        probe.initGpu(argc > 3 && std::string(argv[3]) == "intel"); probe.openSource();
        probe.initHud();
        // Start-Process hides the console. Its startup show flag also affects the
        // first ShowWindow call, so explicitly show our test surface afterwards.
        ShowWindow(probe.window, SW_SHOW); ShowWindow(probe.window, SW_SHOW); probe.resize();
        probe.started = probe.nextFrame = Clock::now(); timeBeginPeriod(1); SetTimer(probe.window, 1, 5, nullptr);
        MSG message{};
        while (GetMessage(&message, nullptr, 0, 0) > 0) { TranslateMessage(&message); DispatchMessage(&message); }
        timeEndPeriod(1); probe.stats(true); app = nullptr;
        return probe.done || !probe.hardwareFrames || !probe.webReady ? 1 : 0;
    } catch (const std::exception& e) { std::cerr << "ERROR " << e.what() << std::endl; return 1; }
}
