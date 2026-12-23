# 原生硬解显示视频

Windows 便携包和默认桌面构建启用 `native-video`。H.265 视频优先走 Windows 的 D3D11VA 硬件解码接口，直接在显卡上显示。血条、准星、小地图和菜单继续由现有界面叠在视频上。

旧版路径仍保留，便于兼容其他电脑和对比效果。原生路径跳过“转 JPEG → 本机 HTTP → 浏览器解 JPEG”，不会把解码后的整帧画面读回 CPU。显卡内部仍需要做颜色转换和写入显示表面，因此这里不把它称作完全没有复制。

## 使用

按 P 打开连接向导，在第 4 步找到「画面显示方式」。

- **自动（GPU 优先，FFmpeg 备用）** 是默认选项。H.265 优先使用原生 GPU 硬解。原生初始化、设备或显示失败时，保持 UDP 监听并切换到兼容显示。重新启动图传会再试 GPU。遇到损坏的码流会先等下一个关键帧。自动检测到 MJPEG 时直接显示收到的 JPEG 帧。
- **原生硬解（Windows）** 强制使用显卡解码 H.265，失败会提示错误，便于排查驱动问题。
- **兼容显示（FFmpeg / MJPEG）** 对 H.265 调用随包的 `ffmpeg.exe`，由它选择可用的解码方式，再将 JPEG 帧送到界面。外部程序不可用时仍可尝试内置 CPU 解码。高分辨率输入在此路径下默认缩至最高 720p。

原生路径也使用 FFmpeg 的动态库解析 H.265，正常显示时无需运行外部 `ffmpeg.exe`。保留所有随包 DLL，否则 Windows 可能无法启动客户端。

改完后重新连接视频生效。监听地址、端口、机器人编号和 MQTT 设置不需要因为显示方式不同而改变。

要显示真正的 60 帧，发送端也必须提供 60 帧。原生显示没有人为限制到 30 帧，会按收到的帧连续解码和显示。实际帧率仍受发送端、显卡、驱动及屏幕影响。

## 编译带原生显示功能的 Windows 客户端

准备好 Node.js、Rust、Visual Studio C++ 编译环境，再下载 **Windows x64 共享版 FFmpeg SDK**。压缩包中应当同时有 `include`、`lib`、`bin` 三个目录和 `LICENSE.txt`。使用便携包的队友无需安装 SDK。

本机验证使用了 [BtbN FFmpeg 8.1 共享版](https://github.com/BtbN/FFmpeg-Builds/releases)。可将 SDK 解压至 `src-tauri/vendor/ffmpeg/`，或在项目根目录执行以下命令指定实际路径。

```powershell
$env:BNGU_FFMPEG_SDK = "D:/依赖/ffmpeg-sdk"
npm.cmd run build:desktop
```

完成后运行 `build-lite/native-video/BNGUClient.exe`。把同目录下的 DLL、FFmpeg 程序和 `resources` 文件夹一起保留；不要只拷贝主程序。

缺少 SDK 时默认构建会停止并说明原因。只需兼容显示时可显式运行 `npm.cmd run build:desktop:compat`。直接运行 `scripts/build-native-video.ps1` 不加 `-Release` 时，开发版单独放在 `build-lite/native-video-debug/`。`native-video` 和 `internal-ffmpeg` 不能同时启用。

## 对比延迟

复测方法与计时边界见 [视频对比工具](../tools/native-video-probe/README.md)。本机测试不包含摄像头和无线图传，因此不能把程序内部的几十毫秒直接当成镜头到屏幕的结果。现场仍需同时拍摄实物与屏幕，比较同一事件出现的时间差。

当前电脑上两轮 1080p60 对比的结果见 [2026-11-15 本机测试记录](video-latency-results-2026-11-15.md)。

与同学校区客户端的 Release 对比、计时标签问题和镜头到屏幕延迟的条件估算，见 [同学客户端对比记录](video-peer-comparison-2026-11-15.md)。
