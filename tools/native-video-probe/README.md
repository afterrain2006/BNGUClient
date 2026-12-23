# 视频显示测试工具

这里保留两样东西：`main.cpp` 是最初的独立验证窗口；`compare.py` 用来比较**现有客户端**的原生硬解和旧版兼容显示。正式接入代码在 `src-tauri/src/native_video.cpp` 和 `native_video.rs`，界面仍然使用原来的 Vue 页面。

## 比较什么

测试在本机向 `127.0.0.1:3335` 发送同一份 1920×1080、60 帧/秒的 H.265 视频，沿用客户端原来的 UDP 分片格式。视频上每帧都有一个黑白编号条，旧版在浏览器中读取编号，新版从解码帧取得编号。两版都在网页准备刷新时记录当前编号，再与发送时间对照。

这个结果是**测试流发出后，客户端处理到显示准备阶段的时间**。不包含摄像头编码、无线图传、Windows 最终合成和屏幕扫描，不能拿它代替“镜头到屏幕”延迟。新版还记录 `native-present-submit`，那是更早的提交显示时间，不能直接与旧版的浏览器读数放在同一列比较。

新版的浏览器观察点通过一条编号通知得知原生层提交了哪一帧；旧版观察点通过读取已解码的图片得知编号。它们都没有证明这一帧已经实际出现在屏幕上。通知传递、网页刷新和抽样还会引入几毫秒误差。真实端到端对比应在接回图传后，用高速摄影同时拍到拍摄对象和客户端屏幕。

## 如何复测

先按 [原生视频说明](../../docs/native-video.md) 编译客户端。然后准备 Python 3 和可用的 FFmpeg，在项目根目录运行（替换成自己的绝对路径）：

```powershell
python tools/native-video-probe/compare.py --exe "D:/项目/build-lite/native-video/BNGUClient.exe" --ffmpeg "D:/项目/build-lite/native-video/ffmpeg.exe" --output "D:/项目/artifacts/video-ab" --seconds 20
```

- 每版发送 20 秒，跳过前 3 秒预热。默认两版均输出完整 1080p；加 `--legacy-max-height 720` 可测旧版原来的降分辨率设置。
- 测试专用缓存和日志写进 `--output`，不会使用日常缓存。不会连接 MQTT，也不会启用机器人控制。
- `--mode native` 或 `--mode mjpeg` 可单独跑一版；`--gpu intel` / `--gpu nvidia` 可指定新版使用哪张显卡。默认选择当前屏幕所在的显卡。
- `--native-first` 可交换测试顺序。`--drop-fragment-frame 450` 可模拟丢失第 450 帧的一个 UDP 分片，用于检查恢复；有丢包的结果不应混入正常延迟对比。
- 测试结束会关闭它启动的客户端；请先结束其他占用测试端口的程序。不要用日常连接中的客户端参与自动测试。
- `summary.json` 保存延迟与帧率，`sender.csv` 保存发送时间，`frames.csv` 保存输出编号和时间，`client.log` 保存解码器与运行统计。
- 读取黑白编号只在明确启动测试模式时运行；正常使用客户端没有这项读图开销。

测试视频长 5 秒、共 300 帧，循环发送。旧版按黑白编号寻找最近一次对应的发送时间，因此脚本只接受 2 秒以内的有效样本；它不适合测量累计超过 5 秒的严重积压。旧版读图抽样和新版通知会额外占用少量时间，结果以毫秒级估计解读。

## 最初的独立窗口

`CMakeLists.txt` 与 `main.cpp` 需要 Windows SDK、FFmpeg 共享版 SDK 和 WebView2 NuGet SDK。它验证 GPU 解码、视频颜色转换、DirectComposition 叠加和透明 HTML 按钮。它只播放文件，不接收真实图传，也不能单独验证正式客户端的延迟。

CMake 还提供 `native-renderer-check` 目标，直接编译正式客户端的 `native_video.cpp`。它会在自己创建的隐藏测试窗口中连续检查三次创建与释放、改变输出大小、10 倍缩放和关键帧重置，不会操作其他应用的窗口。

## 与同学客户端比较

`compare_peer.py` 运行同学端的原有 Dashboard 和流式 Canvas，再运行我们的原生客户端。需要先在同学端加入测试记录入口；仓库提供了 [测试补丁](peer-benchmark.patch)，它不改变视频算法，适用于报告中的 `6acad9c` 快照。测试结果和方法限制见 [同学客户端对比记录](../../docs/video-peer-comparison-2026-11-15.md)。

在同学源码的独立副本中应用补丁，然后按该项目原有方法编译 Release：

```powershell
git -C "D:/同学客户端源码" apply --ignore-space-change "D:/BNGUClient/tools/native-video-probe/peer-benchmark.patch"
```

`--ignore-space-change` 用于兼容该快照中已有的 CRLF 换行。补丁仅在独立测试缓存里明确启用后启动测量，不会自动连接机器人。

脚本参数包括 `--peer-exe`、`--peer-root`、`--exe`、`--ffmpeg`、`--clip`、`--output`。`--source-resolution` 标注 720p 或 1080p；`--prewarm` 在正式测试前给同学端发送 8 秒、15 帧/秒的视频，用于单独比较已启动后的稳定路径；`--unthrottled` 仅给两个测试进程设置相同的浏览器后台调度参数。启用预热的结果不能拿来比较冷启动速度。

## 许可证

独立编写的测试脚本采用 [MIT + NO CLAUDE（MITNC-1.0）](../../LICENSE-MITNC)。本授权不覆盖基于其他项目的补丁、第三方库、关联的客户端代码或外部测试素材。
