# 遇到问题怎么办

实车联调优先看[现场速查](field-test.md)。按 P 打开向导，第 5 步可复制排障摘要。Windows 下可运行 [field-check.cmd](../scripts/field-check.cmd) 核对本机端口和进程。

按你看到的现象找对应一节。先不要重装全部工具、删除项目、清空 Cache 或关闭防火墙。很多问题只是打开了另一份程序、输错了地址，或把视频连接和数据连接当成了一步。

文中的命令在**项目根目录的 PowerShell** 执行；不知道怎么打开，先看 [安装指南第 3 节](installation-and-usage.md#3-下载代码打开正确文件夹)。

## 1. 命令报错，程序还没打开

| 看到什么 | 先做什么 |
| --- | --- |
| 找不到 `package.json`、`ENOENT` | 运行 `Get-Location` 和 `Test-Path .\package.json`；后者必须是 True。进入 BNGUClient 根目录，不是 src |
| `npm.ps1` 无法加载、禁止运行脚本 | 把命令开头的 `npm` 改成 `npm.cmd`，不用永久放宽系统安全设置 |
| 无法识别 `git`、`node`、`cargo` | 关闭终端和 VS Code 后重新打开；还没有就补装对应工具 |
| `link.exe`、`windows.h`、C++ 编译器找不到 | 在 C++ Build Tools 安装器勾选“使用 C++ 的桌面开发”，包含 MSVC 和 Windows SDK |
| 提示 WebView2 缺失 | 安装 [微软 WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download) |
| `npm ci` 下载失败、连接超时 | 检查网络，保存第一条错误；不要随机替换陌生下载源或跳过依赖 |
| `Compiling` 很久 | 第一次要编译桌面程序；这行本身不是报错。看是否还有新输出，不要因等待就连续再开几次 |
| 只有网页，没有桌面窗口 | 用 `npm.cmd run tauri -- dev`，不是 `npm run dev` |
| 找不到 `messages.proto` | 检查 `rules/rm2026/proto/messages.proto` 是否存在，确认下载的是完整的本仓库；不要删除启动检查脚本 |

工具安装步骤见 [安装指南](installation-and-usage.md)。发生错误后先处理这一条，不要继续执行后面的命令。

## 2. 程序打开了，但状态数据连不上

1. 使用本机测试服务时，确认第二个终端还在运行，显示 `Broker listening on 127.0.0.1:3333`。
2. 按 **P**（或点右上角「连接向导」）打开连接配置向导：
   - **步骤 1（比赛规则）**：核对目标赛季（本机 RM2026 测试服务需选 RMUC 2026）。
   - **步骤 2（操控位置与机器人身份）**：必须先选择阵营与当前规则允许连接的岗位，生成只读 `Client ID`。RMUC 2027 中的待验证岗位不可用于连接；未选有效身份时，步骤 3 会提示缺少前置条件并禁止发起 MQTT 连接。
   - **步骤 3（MQTT 数据通信）**：主机填 `127.0.0.1`，端口填 `3333`，服务器地址为 `mqtt://127.0.0.1:3333`。仅支持后端明文 TCP `mqtt://`，非法地址、端口或 `mqtts://` / `ws://` 等协议会直接提示错误且不会回退到 `127.0.0.1`。
3. 点击 **「连接 MQTT」**（或在步骤 5 点 **「确认并应用连接」**）。
4. 观察向导中的 **分离状态卡**：
   - 若 **MQTT 传输** 显示已连接，但 **规则监听** 显示 **注册失败（未就绪）**，请直接点击 **「重试规则监听」** 或断开后重连；服务器离线或重连失败时，已保存的合法配置不会被清空。
   - 若正在切换赛季或操控身份，需等待旧会话完全退出后再发起新连接。
   - 如需密码认证，在步骤 3 输入即可（密码仅存于当前会话内存，重启后需重新输入）。

连接官方程序时，先确认它已通过 `Start.bat` 正常启动、已登录对应机器人。不要同时启动本机测试服务。

可在 PowerShell 检查本机数据端口：

```powershell
Test-NetConnection 127.0.0.1 -Port 3333
```

看 `TcpTestSucceeded` 是否为 True。False 表示先查服务和端口；True 只表示数据端口可达，**不能证明视频正常，也不能证明机器人数据已经正确收到**。

本机官方选手端提供数据时，真实设备同样使用 `127.0.0.1:3333`。只有服务在其他电脑上时才换地址。官方程序的具体连接步骤见 [连接官方选手端](official-client-connection.md)。

## 3. 已连接，但血量还是横线或模块灯灰色

- 在向导第 3 步查看“本次连接已接收”是否增加。若不增加，先检查服务有没有发数据。
- 在向导第 2 步选择与 Client ID 对应的查看对象。本机测试服务默认发 **红方3号步兵** 的数据，连接实机时按实际编号选择。
- Client ID 和显示机器人是两个设置。去“机器人状态”页下方的“已接收机器人”表确认收到的是哪个 ID。
- `—` 表示没收到；数字 `0` 是真实的零值，不代表连接失败。
- 灰色模块灯：本机测试服务根本不发送模块报告。用 [状态灯预览](../tools/robot-state-preview/README.md) 单独确认灯的显示。
- 数据过期或刚重连时，程序会等新消息，不会把旧值当作新报告。

看到 `StaticStatus … does not match` 一类提示，意思是收到的机器人编号和本次连接编号不一致。本机服务配 Client ID 3；不要靠切换显示机器人、硬改代码里的 ID 来掩盖不匹配。

## 4. 有数据但没视频，或有视频但按键不动

### 没视频

1. 本机服务终端应显示 `UDP Video: 127.0.0.1:3334`。
2. 在连接向导 **步骤 4（UDP 视频图传）**（或自定义设置 → 高级网络与解码）：UDP 监听端口填 `3334`，编码类型选 **自动识别**，**来源 IP 过滤** 建议先留空（接收任意来源）。UDP 参数完全独立于 MQTT 主机和操控身份，可直接点 **「启动 / 测试 UDP 图传」** 单独验证。
3. 根据向导显示的 **UDP 运行阶段** 判断卡在哪一步：
   - **端口已监听**：监听端口已打开，但尚未收到任何 UDP 包（优先排查发送端目标 IP/端口、本机防火墙，以及是否填错了独立的来源 IP 过滤）。
   - **等待首帧** 表示已收到 UDP 字节流，正在等第一帧图像。检查编码类型是否匹配、是否仍在等 H.265 关键帧。建议先用「自动（GPU 优先，FFmpeg 备用）」。若仍无画面，可手动选「兼容显示（FFmpeg / MJPEG）」并重启 UDP 来排查原生硬解环境。
   - **有画面** 表示已输出视频帧。结合分辨率、FPS 与解码后端标签确认状态。
   - **图传中断** 表示已有画面后约 3 秒没有新帧。当前画面可能已过期。比较两份排障摘要中的收包字节和输出帧数，区分停发与解码停止。
   - **运行错误**：端口占用或后端启动失败，向导会直接显示具体错误原因，且保留你之前保存的合法配置。
4. 确认 `tools/rm2026-mock-server/assets/test.h265` 存在。正常下载的仓库已带测试文件，不需要先安装额外视频工具。
5. 看启动客户端的终端有没有 `UDP` 或解码错误，把第一条错误保存下来。

本机官方后台转发时，视频发往 `127.0.0.1:3334`。跨电脑转发时，视频要发往运行客户端这台电脑的网卡 IP；只有在需要限定单一发送端时才填写 **来源 IP 过滤**。

官方选手端也没有画面时，先检查接收端 USB 和官方图传驱动。官方有画面、自定义客户端停在「端口已监听」或「等待首帧」时，先看收包 MB 和输出帧数：收包为 0 优先查转发与来源过滤；收包增加而输出为 0 再查编码与解码器。

### 按键没反应

1. 先连接本机测试服务，确认 MQTT 已连接。
2. 关闭菜单和编辑面板，点击 **启用键鼠控制**。
3. 按 W 后看测试服务终端是否收到 `KeyboardMouseControl`。
4. 如果点击了终端或切到其他软件，客户端会暂停控制；返回后重新启用。
5. 按 Esc 打开菜单后同样需要重新启用。按住 Backspace 只是临时释放，松开可能恢复。

测试服务收到 W，只证明客户端发送了“W 按下”。真实机器人如何移动由电控决定；客户端不替电控设置动作或速度。

## 5. 提示端口被占用了

端口可以理解为电脑上一个程序接收数据用的编号。一个编号已经被占住时，再开一份服务就可能失败。

| 编号 | 正常是谁使用 |
| --- | --- |
| TCP 1420 | 桌面开发命令自动启动的网页服务 |
| TCP 3333 | 官方选手端或本机测试服务的数据入口，两者选一个 |
| UDP 3334 | 客户端的视频接收入口 |

先回到自己开的终端，看看是不是重复启动了。已有 `tauri -- dev` 时不要另开 `npm run dev`；测试服务也只开一份。先用 Ctrl+C 结束**自己开的多余那份**，不要结束不认识的进程。

不知道谁占用时，只读检查：

```powershell
Get-NetTCPConnection -LocalPort 1420,3333 -ErrorAction SilentlyContinue | Select-Object LocalPort,OwningProcess
Get-NetUDPEndpoint -LocalPort 3334 -ErrorAction SilentlyContinue | Select-Object LocalPort,OwningProcess
```

没有输出一般表示没有查到占用。`OwningProcess` 是进程编号，可以在任务管理器“详细信息”中核对。不要复制一条命令去关闭全部 Node 或全部客户端进程。

想避开原端口，可在**项目根目录**启动另一组本机测试端口：

```powershell
npm.cmd run dev --prefix tools/rm2026-mock-server -- --mqtt-port 1885 --udp-port 3336
```

客户端同时把 MQTT 端口改成 **1885**、UDP 监听端口改成 **3336**，核对服务器地址为 `mqtt://127.0.0.1:1885`。只改一边不行。IP 和 Client ID 仍是 127.0.0.1、3。

## 6. 改了代码或配置，为什么还是老样子

先分清你改的是哪份代码、运行的是哪份程序：

- VS Code 用“文件 → 打开文件夹”打开正确的 BNGUClient 根目录。目录整理后，旧 Dashboard 文件在 `src/pages/Cockpit.vue`；旧标签关掉，从新目录重新打开。
- `npm.cmd run tauri -- dev` 使用当前源码；以前生成的 exe 不会跟着源代码自动改变。
- 修改源代码后仍双击旧 exe，就仍是旧程序。重新构建，确认打开的是 debug 还是 release。
- XML/YAML 可能有源码版和程序旁的运行副本，见 [配置路径说明](installation-and-usage.md#7-配置文件在哪里改了为什么没生效)。
- 如果启动时向导顶部出现 **配置迁移或恢复提示**（例如 `bnguclient.setupConfig.v1` 格式损坏、缺项或旧岗位在新规则下失效），客户端会自动保留原始记录并安全恢复默认/有效项，需用户核对并手动确认后才会重新启用自动连接。
- 自定义设置中的「HUD 布局配置管理」只保存面板布局，不负责网络参数；网络与身份参数请通过向导的「离线保存」或「确认并保存」持久化。
- 改完资源后重新启动程序；不要假定每个 XML/YAML 都会立即刷新。

项目根目录查看：

```powershell
Get-Location
git remote -v
git status
git log -1 --oneline
```

`origin` 应是 `afterrain2006/BNGUClient`。有本地修改时先备份，不要用 `git reset --hard` 强行刷新。

## 7. 怎么把有用的错误信息发给维护者

先截图第一条错误和前后几行，不要只截最后一句“退出码 1”。再附：

- Windows/Linux 版本；运行的是开发命令、debug exe 还是 release exe。
- 项目路径和启动命令。
- 是本机测试还是实机；填的 IP、端口、Client ID。
- 点了哪些按钮、预期出现什么、实际出现什么。
- `git log -1 --oneline` 的结果；涉及编译再附 Node、Rust 版本。

不要发密码、令牌、整份 Cache/WebView、完整电脑用户目录或几 GB 的 node_modules/target。真正没做过的实机测试要写“没测”，不要用本地成功代替。

## 8. 开发者再往下看：日志和断点

“断点”就是让程序在某行暂停，方便看那一刻收到了什么数据；普通使用不需要这一步。

在驾驶舱按 Esc 打开自定义设置，进入「调试与系统」并开启「调试模式」。返回视野按 F12 打开内部检查窗口。Console 看错误，Sources 找文件下断点。

在 Console 只读查看实际连接：

```javascript
await window.api.mqtt.getStatus()
await window.api.udpStream.getStatus()
```

数据连接看 `connected`、`clientId`；视频看 `running` 和 `stats`。不要在 Console 随手发送实机控制命令。

更多桌面日志需要在启动前设置，项目根目录 PowerShell：

```powershell
$env:BNGUCLIENT_LOG = 'info,bnguclient_lib::udp_bridge=debug'
$env:RUST_BACKTRACE = '1'
npm.cmd run tauri -- dev
```

这里只影响当前终端。日志看启动终端，不会自动生成一整套 Cache/logs 文件。界面内日志只保留最近 200 条，不是永久记录。

| 要查哪一步 | 文件 |
| --- | --- |
| 桌面是否收到 MQTT 原始数据 | `src/communication/mqtt/mqttAdapter.ts` |
| 是否交给规则，是否分发到状态 | `src/communication/mqtt/mqttRuleRunner.ts` |
| 连接切换后是否停止旧消息处理 | `src/app/mqttSessionLifecycle.ts` |
| 向导配置存储、旧配置迁移、步骤校验与离线保存 | `src/app/setupConfigStore.ts` |
| 连接向导界面与声明式规则表单渲染 | `src/ui/setup/SetupWizardDialog.vue`、`src/ui/setup/RuleConfigSchemaRenderer.vue` |
| UDP 参数快照校验与运行阶段推导 | `src/communication/udp/udpEndpoint.ts`、`src/ui/cockpit/useCockpitVideo.ts` |
| RM2026 / RM2027 解码、规则声明、编号与字段解释 | `rules/rm2026/`、`rules/rm2027/` |
| 机器人状态有没有更新 | `src/state/telemetry/robotStore.ts` |
| 状态怎样整理给界面 | `src/telemetry/useTelemetryView.ts` |
| 按键是否合并、发送、释放 | `src/communication/control/controlSender.ts` |
| 视频收包、组帧、解码 | `src-tauri/src/udp_bridge.rs`、`src-tauri/src/video_decoder.rs` |

视频统计里的 `totalBytes` 是收包量，`assembledFrames` 是拼好的帧数，`decodedFrames` 是解码出的帧数。按这个顺序查，别因为画面黑就去修改 MQTT 规则。

## 9. 提交代码前的检查

全部在项目根目录 PowerShell 执行：

```powershell
npm.cmd run check
npm.cmd run build
npm.cmd run typecheck --prefix tools/rm2026-mock-server
npm.cmd test --prefix tools/rm2026-mock-server
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --no-fail-fast
git diff --check
```

`check` 包含类型检查、客户端测试和协议校验。`build` 只生成网页，不代表 Rust 程序或安装器构建成功。要测完整桌面构建，再运行 `npm.cmd run build:desktop`。

GitHub 页面点 **Actions**，选择对应提交，打开失败的任务，找第一条具体错误。旧提交的红叉不会因为新提交成功就消失，前端绿色也不等于其他任务全部通过。
