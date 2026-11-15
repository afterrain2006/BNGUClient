// Exercises the production native renderer's resize, reset and teardown.
// Owns a hidden test HWND; never controls any other application window.
#include <windows.h>
#include <cstdint>
#include <iostream>
#include <stdexcept>
extern "C" {
#include <libavformat/avformat.h>
struct FrameResult { uint32_t frames, width, height, vendor; int64_t sequence; };
void* bngu_native_create(uintptr_t, char*, size_t) noexcept;
void bngu_native_destroy(void*) noexcept;
int bngu_native_viewport(void*, int, int, int, int, double, bool, char*, size_t) noexcept;
int bngu_native_feed(void*, const uint8_t*, int, int64_t, bool, FrameResult*, char*, size_t) noexcept;
}
int main(int argc, char** argv) {
    if (argc != 2) return 2;
    try {
        WNDCLASSW wc{}; wc.lpfnWndProc = DefWindowProcW; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"BNGU.NativeLifecycleCheck";
        if (!RegisterClassW(&wc)) throw std::runtime_error("RegisterClass failed");
        HWND window = CreateWindowW(wc.lpszClassName, L"Native renderer lifecycle test", WS_OVERLAPPEDWINDOW,
            0, 0, 1280, 720, nullptr, nullptr, wc.hInstance, nullptr);
        if (!window) throw std::runtime_error("CreateWindow failed");
        for (int cycle = 0; cycle < 3; ++cycle) {
            char error[512]{};
            void* renderer = bngu_native_create(reinterpret_cast<uintptr_t>(window), error, sizeof(error));
            if (!renderer) throw std::runtime_error(error);
            AVFormatContext* input = nullptr;
            if (avformat_open_input(&input, argv[1], nullptr, nullptr) < 0) throw std::runtime_error("Fixture open failed");
            AVPacket* packet = av_packet_alloc();
            unsigned frames = 0, packets = 0;
            if (bngu_native_viewport(renderer, 0, 0, 1280, 720, 1, true, error, sizeof(error))) throw std::runtime_error(error);
            while (av_read_frame(input, packet) >= 0) {
                if (packets == 120 && bngu_native_viewport(renderer, 8, 16, 1920, 1080, 10, true, error, sizeof(error))) throw std::runtime_error(error);
                if (packets == 180 && bngu_native_viewport(renderer, 0, 0, 1280, 720, 1, true, error, sizeof(error))) throw std::runtime_error(error);
                FrameResult result{};
                // The generated fixture repeats headers at each 60-frame IDR.
                bool reset = packets == 240;
                if (bngu_native_feed(renderer, packet->data, packet->size, packets, reset, &result, error, sizeof(error))) throw std::runtime_error(error);
                frames += result.frames; ++packets; av_packet_unref(packet);
            }
            av_packet_free(&packet); avformat_close_input(&input);
            if (packets != 300 || frames < 295) throw std::runtime_error("Unexpected packet/frame count");
            bngu_native_destroy(renderer);
            std::cout << "cycle=" << cycle << " packets=" << packets << " frames=" << frames << " resize_zoom10_reset_destroy=PASS\n";
        }
        DestroyWindow(window);
        return 0;
    } catch (const std::exception& e) { std::cerr << "FAIL " << e.what() << '\n'; return 1; }
}
