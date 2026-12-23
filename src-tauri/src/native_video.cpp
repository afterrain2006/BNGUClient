// Windows-only GPU presentation. No JPEG encoding or GPU -> CPU frame transfer.
// All calls for a session run on its decoder worker, including destruction.
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_3.h>
#include <dcomp.h>
#include <wrl.h>
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_d3d11va.h>
}
using Microsoft::WRL::ComPtr;
namespace {
void check(HRESULT hr, const char* op) {
    if (FAILED(hr)) { char text[256]; snprintf(text, sizeof(text), "%s (HRESULT 0x%08lx)", op, static_cast<unsigned long>(hr)); throw std::runtime_error(text); }
}
struct CodecError : std::runtime_error { using std::runtime_error::runtime_error; };
void avcheck(int value, const char* op) {
    if (value >= 0) return;
    char text[256];
    av_strerror(value, text, sizeof(text));
    auto message = std::string(op) + ": " + text;
    // Damaged packets can recover at the next IDR. Device and allocation
    // errors need a different decoder, even if reported by libavcodec.
    if (value == AVERROR_INVALIDDATA) throw CodecError(message);
    throw std::runtime_error(message);
}
void errorText(char* dest, size_t length, const char* text) {
    if (dest && length) snprintf(dest, length, "%s", text);
}
AVPixelFormat hardwareFormat(AVCodecContext*, const AVPixelFormat* formats) {
    for (; *formats != AV_PIX_FMT_NONE; ++formats) if (*formats == AV_PIX_FMT_D3D11) return *formats;
    return AV_PIX_FMT_NONE;
}
struct Result {
    uint32_t frames, width, height, vendor;
    int64_t sequence;
};
struct Session {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11VideoDevice> videoDevice;
    ComPtr<ID3D11VideoContext> videoContext;
    ComPtr<IDXGISwapChain2> swap;
    ComPtr<IDCompositionDevice> composition;
    ComPtr<IDCompositionTarget> target;
    ComPtr<IDCompositionVisual> root, visual;
    ComPtr<ID3D11VideoProcessorEnumerator> processorEnum;
    ComPtr<ID3D11VideoProcessor> processor;
    AVBufferRef* hw{};
    AVCodecContext* decoder{};
    AVCodecParserContext* parser{};
    AVPacket* packet{};
    AVFrame* frame{};
    uint32_t vendor{};
    int outputWidth{1}, outputHeight{1}, decodedWidth{}, decodedHeight{};
    int left{}, top{};
    double zoom{1};
    bool comInitialized{};
    std::vector<uint8_t> padded;
    ~Session() {
        av_packet_free(&packet); av_frame_free(&frame); avcodec_free_context(&decoder);
        if (parser) av_parser_close(parser);
        av_buffer_unref(&hw);
        if (target) target->SetRoot(nullptr);
        if (composition) { composition->Commit(); composition->WaitForCommitCompletion(); }
        processor.Reset(); processorEnum.Reset(); visual.Reset(); root.Reset(); target.Reset(); composition.Reset();
        swap.Reset(); videoContext.Reset(); videoDevice.Reset(); context.Reset(); device.Reset();
        if (comInitialized) CoUninitialize();
    }
    void init(HWND window) {
        check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "COM initialization"); comInitialized = true;
        ComPtr<IDXGIFactory2> factory; check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)), "DXGI factory");
        ComPtr<IDXGIAdapter1> adapter, first;
        HMONITOR monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        char requested[32]{}; GetEnvironmentVariableA("BNGU_NATIVE_GPU", requested, sizeof(requested));
        for (UINT i = 0; ; ++i) {
            ComPtr<IDXGIAdapter1> candidate;
            HRESULT status = factory->EnumAdapters1(i, &candidate);
            if (status == DXGI_ERROR_NOT_FOUND) break;
            check(status, "Enumerate GPU adapters");
            DXGI_ADAPTER_DESC1 desc{}; check(candidate->GetDesc1(&desc), "GPU adapter description");
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;
            if (!first) first = candidate;
            if (*requested) {
                if ((strcmp(requested, "nvidia") == 0 && desc.VendorId == 0x10de) ||
                    (strcmp(requested, "intel") == 0 && desc.VendorId == 0x8086)) { adapter = candidate; break; }
            } else {
                for (UINT j = 0; ; ++j) {
                    ComPtr<IDXGIOutput> output;
                    HRESULT outputStatus = candidate->EnumOutputs(j, &output);
                    if (outputStatus == DXGI_ERROR_NOT_FOUND) break;
                    check(outputStatus, "Enumerate GPU outputs");
                    DXGI_OUTPUT_DESC od{}; check(output->GetDesc(&od), "GPU output description");
                    if (od.Monitor == monitor) { adapter = candidate; break; }
                }
                if (adapter) break;
            }
        }
        if (!adapter && !*requested) adapter = first;
        if (!adapter) throw std::runtime_error("Requested GPU is unavailable");
        DXGI_ADAPTER_DESC1 ad{}; adapter->GetDesc1(&ad); vendor = ad.VendorId;
        check(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
            D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, &context), "D3D11 device");
        check(device.As(&videoDevice), "D3D11 video device"); check(context.As(&videoContext), "D3D11 video context");
        bool supportsHevc = false;
        for (UINT i = 0; i < videoDevice->GetVideoDecoderProfileCount(); ++i) {
            GUID profile{};
            if (SUCCEEDED(videoDevice->GetVideoDecoderProfile(i, &profile)) && IsEqualGUID(profile, D3D11_DECODER_PROFILE_HEVC_VLD_MAIN)) {
                supportsHevc = true; break;
            }
        }
        if (!supportsHevc) throw std::runtime_error("GPU does not support HEVC Main hardware decode; select compatibility display");
        hw = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_D3D11VA);
        if (!hw) throw std::runtime_error("FFmpeg D3D11 device allocation failed");
        auto* d = reinterpret_cast<AVD3D11VADeviceContext*>(reinterpret_cast<AVHWDeviceContext*>(hw->data)->hwctx);
        d->device = device.Get(); d->device->AddRef(); d->device_context = context.Get(); d->device_context->AddRef();
        avcheck(av_hwdevice_ctx_init(hw), "FFmpeg D3D11 device init");
        DXGI_SWAP_CHAIN_DESC1 sd{}; sd.Width = 1; sd.Height = 1;
        sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM; sd.SampleDesc.Count = 1;
        sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.BufferCount = 2;
        sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL; sd.AlphaMode = DXGI_ALPHA_MODE_IGNORE;
        sd.Flags = DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT;
        ComPtr<IDXGISwapChain1> swap1;
        check(factory->CreateSwapChainForComposition(device.Get(), &sd, nullptr, &swap1), "GPU composition swapchain");
        check(swap1.As(&swap), "Swapchain2"); check(swap->SetMaximumFrameLatency(1), "Limit presentation queue");
        ComPtr<IDXGIDevice> dxgi; check(device.As(&dxgi), "DXGI device");
        check(DCompositionCreateDevice(dxgi.Get(), IID_PPV_ARGS(&composition)), "DirectComposition device");
        // Below the WebView child window: the Vue HUD keeps normal browser input.
        check(composition->CreateTargetForHwnd(window, FALSE, &target), "Video target under WebView");
        check(composition->CreateVisual(&root), "Video clip visual"); check(composition->CreateVisual(&visual), "Video content visual");
        check(visual->SetContent(swap.Get()), "GPU video content");
        check(root->AddVisual(visual.Get(), FALSE, nullptr), "Attach video visual");
        check(target->SetRoot(root.Get()), "Attach video target"); check(composition->Commit(), "Commit video visual");
        const AVCodec* codec = avcodec_find_decoder(AV_CODEC_ID_HEVC);
        decoder = avcodec_alloc_context3(codec); parser = av_parser_init(AV_CODEC_ID_HEVC);
        packet = av_packet_alloc(); frame = av_frame_alloc();
        if (!decoder || !parser || !packet || !frame) throw std::runtime_error("HEVC decoder allocation failed");
        decoder->get_format = hardwareFormat; decoder->hw_device_ctx = av_buffer_ref(hw);
        decoder->thread_count = 1; decoder->flags |= AV_CODEC_FLAG_LOW_DELAY;
        avcheck(avcodec_open2(decoder, codec, nullptr), "HEVC D3D11VA decoder");
    }
    void viewport(int x, int y, int w, int h, double z, bool visible) {
        w = std::clamp(w, 1, 16384); h = std::clamp(h, 1, 16384); z = std::clamp(z, 1.0, 10.0);
        if (w != outputWidth || h != outputHeight) {
            check(swap->ResizeBuffers(2, w, h, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT), "Resize video surface");
            outputWidth = w; outputHeight = h; processor.Reset(); processorEnum.Reset();
        }
        left = x; top = y; zoom = z;
        D2D_RECT_F clip{static_cast<float>(x), static_cast<float>(y), static_cast<float>(x + w), static_cast<float>(y + h)};
        if (!visible) clip = {};
        check(root->SetClip(clip), "Video viewport clip");
        D2D_MATRIX_3X2_F transform{static_cast<float>(z), 0, 0, static_cast<float>(z),
            static_cast<float>(x + (1 - z) * w / 2), static_cast<float>(y + (1 - z) * h / 2)};
        check(visual->SetTransform(transform), "Video zoom and position"); check(composition->Commit(), "Commit video viewport");
    }
    void reset() {
        avcodec_flush_buffers(decoder); av_parser_close(parser); parser = av_parser_init(AV_CODEC_ID_HEVC);
        if (!parser) throw std::runtime_error("HEVC parser reset failed");
    }
    void present() {
        if (frame->format != AV_PIX_FMT_D3D11 || !frame->hw_frames_ctx) throw std::runtime_error("HEVC hardware decode unavailable; select compatibility display");
        if (!processor || decodedWidth != frame->width || decodedHeight != frame->height) {
            decodedWidth = frame->width; decodedHeight = frame->height;
            processor.Reset(); processorEnum.Reset();
            D3D11_VIDEO_PROCESSOR_CONTENT_DESC desc{}; desc.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
            desc.InputWidth = decodedWidth; desc.InputHeight = decodedHeight;
            desc.OutputWidth = outputWidth; desc.OutputHeight = outputHeight;
            desc.InputFrameRate = {60, 1}; desc.OutputFrameRate = {60, 1}; desc.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
            check(videoDevice->CreateVideoProcessorEnumerator(&desc, &processorEnum), "Video processor formats");
            check(videoDevice->CreateVideoProcessor(processorEnum.Get(), 0, &processor), "Video processor");
            videoContext->VideoProcessorSetStreamAutoProcessingMode(processor.Get(), 0, FALSE);
        }
        auto* texture = reinterpret_cast<ID3D11Texture2D*>(frame->data[0]);
        auto slice = static_cast<UINT>(reinterpret_cast<uintptr_t>(frame->data[1]));
        ComPtr<ID3D11Texture2D> backbuffer; check(swap->GetBuffer(0, IID_PPV_ARGS(&backbuffer)), "Video backbuffer");
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv{}; iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D; iv.Texture2D.ArraySlice = slice;
        ComPtr<ID3D11VideoProcessorInputView> inputView;
        check(videoDevice->CreateVideoProcessorInputView(texture, processorEnum.Get(), &iv, &inputView), "GPU decoder texture");
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov{}; ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
        ComPtr<ID3D11VideoProcessorOutputView> outputView;
        check(videoDevice->CreateVideoProcessorOutputView(backbuffer.Get(), processorEnum.Get(), &ov, &outputView), "GPU output texture");
        D3D11_VIDEO_PROCESSOR_COLOR_SPACE cs{};
        cs.YCbCr_Matrix = frame->colorspace == AVCOL_SPC_BT470BG || frame->colorspace == AVCOL_SPC_SMPTE170M ? 0 : 1;
        cs.Nominal_Range = frame->color_range == AVCOL_RANGE_JPEG ? D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_0_255 : D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
        videoContext->VideoProcessorSetStreamColorSpace(processor.Get(), 0, &cs);
        cs = {}; cs.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_0_255;
        videoContext->VideoProcessorSetOutputColorSpace(processor.Get(), &cs);
        D3D11_VIDEO_COLOR black{}; black.RGBA.A = 1;
        videoContext->VideoProcessorSetOutputBackgroundColor(processor.Get(), FALSE, &black);
        double fit = std::min(double(outputWidth) / decodedWidth, double(outputHeight) / decodedHeight);
        int w = static_cast<int>(decodedWidth * fit), h = static_cast<int>(decodedHeight * fit);
        RECT src{0, 0, decodedWidth, decodedHeight};
        RECT dst{(outputWidth - w) / 2, (outputHeight - h) / 2, (outputWidth + w) / 2, (outputHeight + h) / 2};
        videoContext->VideoProcessorSetStreamSourceRect(processor.Get(), 0, TRUE, &src);
        videoContext->VideoProcessorSetStreamDestRect(processor.Get(), 0, TRUE, &dst);
        D3D11_VIDEO_PROCESSOR_STREAM stream{}; stream.Enable = TRUE; stream.pInputSurface = inputView.Get();
        check(videoContext->VideoProcessorBlt(processor.Get(), outputView.Get(), 0, 1, &stream), "GPU video color conversion");
        check(swap->Present(0, 0), "GPU video present");
    }
    void receive(Result& result) {
        while (true) {
            int rc = avcodec_receive_frame(decoder, frame);
            if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) break;
            avcheck(rc, "Receive HEVC hardware frame");
            present(); ++result.frames; result.width = frame->width; result.height = frame->height;
            result.sequence = frame->pts; av_frame_unref(frame);
        }
    }
    Result feed(const uint8_t* data, int size, int64_t sequence) {
        Result result{}; result.vendor = vendor; result.sequence = -1;
        // FFmpeg's bitstream parser requires zero padding beyond the payload.
        padded.assign(data, data + size); padded.resize(size + AV_INPUT_BUFFER_PADDING_SIZE, 0);
        const uint8_t* cursor = padded.data(); int remaining = size;
        while (remaining > 0) {
            uint8_t* output{}; int outputSize{};
            int consumed = av_parser_parse2(parser, decoder, &output, &outputSize, cursor, remaining, sequence, sequence, 0);
            avcheck(consumed, "Parse HEVC stream");
            if (outputSize) {
                packet->data = output; packet->size = outputSize; packet->pts = parser->pts; packet->dts = parser->dts;
                int rc = avcodec_send_packet(decoder, packet);
                if (rc == AVERROR(EAGAIN)) { receive(result); rc = avcodec_send_packet(decoder, packet); }
                avcheck(rc, "Submit HEVC packet"); receive(result);
            }
            if (!consumed && !outputSize) break;
            cursor += consumed; remaining -= consumed;
        }
        return result;
    }
};
}
extern "C" {
void* bngu_native_create(uintptr_t hwnd, char* error, size_t length) noexcept {
    auto* s = new (std::nothrow) Session();
    if (!s) { errorText(error, length, "Video session allocation failed"); return nullptr; }
    try { s->init(reinterpret_cast<HWND>(hwnd)); return s; }
    catch (const std::exception& e) { errorText(error, length, e.what()); delete s; return nullptr; }
}
void bngu_native_destroy(void* session) noexcept { delete static_cast<Session*>(session); }
int bngu_native_viewport(void* session, int x, int y, int width, int height, double zoom, bool visible, char* error, size_t length) noexcept {
    try { static_cast<Session*>(session)->viewport(x, y, width, height, zoom, visible); return 0; }
    catch (const std::exception& e) { errorText(error, length, e.what()); return -1; }
}
int bngu_native_feed(void* session, const uint8_t* data, int size, int64_t sequence, bool reset, Result* result, char* error, size_t length) noexcept {
    try { auto* s = static_cast<Session*>(session); if (reset) s->reset(); *result = s->feed(data, size, sequence); return 0; }
    catch (const CodecError& e) { errorText(error, length, e.what()); return -2; }
    catch (const std::exception& e) { errorText(error, length, e.what()); return -1; }
}
}
