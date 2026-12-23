# 安装与使用：一步一步跑起来

先在自己电脑上看到程序窗口，再用本机测试服务看到画面和数据，最后才连接真实机器人。第一次使用不需要改代码，不需要 Python 或 AI 环境。

本页主要按普通 Windows 10/11 的 64 位 Intel/AMD 电脑说明；Linux 在最后单独说明。ARM 电脑不要照抄 x64 下载选项，当前没有它的完整使用验证。

## 直接使用 Windows 便携版

从 [最新正式版](https://github.com/afterrain2006/BNGUClient/releases/latest) 下载附件中以 `-win64.zip` 结尾的文件。完整解压到自己有写入权限的目录，双击 `BNGUClient.exe`。检查弹出的连接向导，按 [第 6 节](#6-平时怎么用向导和自定义设置) 熟悉操作。可直接跳过下面的开发环境安装步骤。

| 便携包里的文件 | 用途 |
| --- | --- |
| `BNGUClient.exe` | 启动客户端 |
| `*.dll`、`ffmpeg.exe` | DLL 是原生硬解和外部 FFmpeg 共用的运行库。保留整套文件，客户端启动时需要加载其中的 DLL |
| `resources/` | 机器人配置、地图和面板模板，需要和程序放在一起 |
| `Cache/` | 首次运行后生成，保存本机的界面和连接设置 |
| `field-check.cmd`、`现场排障.txt` | 查看本机端口占用、按步骤排查连接和图传问题 |
| `LICENSE` | 软件许可证 |

升级前关闭客户端，备份旧目录。要沿用设置，可将旧目录的 `Cache` 复制到新解压的目录，再启动并核对赛季、岗位和连接地址。自行修改过的资源文件请逐项核对。与他人分享程序时请使用下载的原始压缩包。

下面第 1～4 节适用于需要修改代码或自己构建客户端的用户。第 5 节的本机模拟服务需要另外下载源码并安装 Node.js。

## 1. 先认识两个词，避免走错路

- **项目根目录**：下载下来的 `BNGUClient` 文件夹，里面能同时看到 `package.json`、`src`、`src-tauri`、`rules`。不是 `src` 文件夹里面。
- **终端**：输入命令的窗口。Windows 可以用 PowerShell；本文的 Windows 命令在 PowerShell 里执行，不是在浏览器地址栏里执行。

复制命令时只复制代码框里的内容，一行一行执行。不要把教程里的 `PS C:\...>` 提示文字也复制进去。看到错误先停在该步骤，不要继续粘贴后面的命令。

本文 Windows 命令使用 `npm.cmd`，它和通常见到的 `npm` 做同一件事，但能避开部分电脑上 PowerShell 不允许运行 npm.ps1 的问题。Linux 用 `npm`，不带 `.cmd`。

## 2. Windows 先安装这些工具

以下工具只需要安装一次。安装时需要联网，部分工具会要求管理员确认；普通启动项目不需要一直以管理员身份运行。

| 工具 | 去哪里下载，怎么选 | 用来做什么 |
| --- | --- | --- |
| Git | [Git for Windows](https://git-scm.com/downloads/win)，普通电脑选 x64 安装器；大多数选项保持默认 | 下载和更新代码 |
| Node.js | [官方下载页](https://nodejs.org/en/download)，选择 **22.x**、Windows、x64、`.msi`；本项目本地使用 22.x 验证，不是要求你选网页上最大的版本号 | 运行项目命令；安装器会一起装 npm |
| Microsoft C++ Build Tools | [官方安装器入口](https://visualstudio.microsoft.com/visual-cpp-build-tools/)，打开后勾选 **“使用 C++ 的桌面开发 / Desktop development with C++”**，保留其中的 MSVC 和 Windows SDK | 编译桌面程序和视频解码代码 |
| WebView2 Runtime | [微软下载页](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download)，找 **Evergreen Bootstrapper** 并安装；如果已装会提示 | 显示客户端窗口内容 |
| Rust | [官方下载页](https://rust-lang.org/tools/install/)，Windows 下载并运行 rustup-init；前面的 C++ 工具装好后再装它，普通电脑使用默认 MSVC 工具链 | 编译电脑通信和视频部分 |

不确定 C++ 工具勾选项时，可对照 [Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)。不需要安装 Android Studio，也不需要安装 Python、CUDA、TensorRT 或 AI 模型。

装完后关闭旧终端再打开；如果使用 VS Code，完全退出再打开，让它识别新工具。按 Windows 键，搜索 **PowerShell** 并打开，逐行输入：

```powershell
git --version
node --version
npm.cmd --version
rustc --version
cargo --version
rustup show active-toolchain
```

成功时每条都有版本信息，最后一条通常包含 `x86_64-pc-windows-msvc`。如果提示“无法识别”，先重新打开终端；还不行就检查对应工具是否装成功。Rust 用错工具链时，按官方说明执行 `rustup default stable-msvc`。如果提示 Rust 太旧，可执行 `rustup update stable` 后重试，不要修改项目文件绕过错误。

## 3. 下载代码，打开正确文件夹

### 第一次下载

在刚打开的 PowerShell 逐行执行：

```powershell
Set-Location $env:USERPROFILE
git clone https://github.com/afterrain2006/BNGUClient.git
Set-Location .\BNGUClient
Get-Location
Test-Path .\package.json
```

这会把项目下载到你的个人文件夹，例如 `C:\Users\张三\BNGUClient`。`$env:USERPROFILE` 会自动换成你自己的位置，不需要把“张三”照抄进去。最后一条应显示 **True**。

如果 `git clone` 提示目标目录已经存在，不要删除它，也不要在里面再次下载。改为打开已有项目，先检查它是不是正确仓库。

### 已经有项目

在资源管理器打开你的项目文件夹，点击顶部地址栏，输入 `powershell` 并按回车。也可以在 PowerShell 使用实际路径，例如：

```powershell
Set-Location 'D:\projects\BNGUClient'
Test-Path .\package.json
git remote -v
```

`D:\projects\BNGUClient` 只是路径示例，电脑没有 D 盘就换成你自己的位置。`origin` 应指向 `afterrain2006/BNGUClient`。不要打开参考原项目 `JNU-SHARK/SharkClient` 或其他旧副本。

用 VS Code 时，选择 **文件 → 打开文件夹**，打开整个 `BNGUClient`，再选 **终端 → 新建终端**。不是只打开一个 `.vue` 文件。

## 4. 第一次启动真正的客户端

确认上一步 `Test-Path .\package.json` 为 True，逐行执行：

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd run tauri -- dev
```

| 命令 | 正在做什么 | 什么时候进入下一步 |
| --- | --- | --- |
| `npm.cmd ci` | 下载项目需要的组件 | 回到可以输入命令的提示行，且没有以错误结束 |
| `npm.cmd run check` | 检查代码、自动测试和协议文件 | 检查通过且没有失败测试 |
| `npm.cmd run tauri -- dev` | 编译并打开桌面客户端 | 等桌面窗口出现；这个命令运行中不回到提示行是正常的 |

第一次编译会比较慢，中途显示 `Downloading` 或 `Compiling` 不代表卡死。出错时看第一条报错，见 [排错说明](debugging.md)。

窗口默认全屏，启动时弹出连接向导。数据为 `—` 或显示「未连接」时，客户端已经打开，正在等待数据。开发模式下请保持终端运行，同时启动 `npm run dev` 会占用同一端口。

只有浏览器页面、没有桌面窗口？通常是启动成了 `npm run dev`。停止它后用上面的 `npm.cmd run tauri -- dev`。

## 5. 没有机器人也能测试

下面的 Mock 是“本机测试服务”：让这台电脑假扮机器人，发送变化的数据和循环测试画面。不需要裁判系统或真实电控，也不验证真实机器人的动作。

本节使用测试服务默认的红方3号步兵作为示例。这些编号只适用于本节的模拟测试，连接真实机器人时按第 8 节填写实际参数。

### 5.1 再打开一个终端，启动测试服务

如果使用便携版，先照第 3 节下载源码，然后打开 PowerShell。如果从源码运行客户端，保持原终端运行，另开一个 PowerShell。进入项目根目录后启动模拟服务。

```powershell
Set-Location "$env:USERPROFILE\BNGUClient"
npm.cmd ci --prefix tools/rm2026-mock-server
npm.cmd run dev --prefix tools/rm2026-mock-server
```

如果项目在其他位置，第一行换成实际路径。不要只复制后两行，却留在一个不相关的文件夹。

看到以下内容就说明服务已启动：

```text
Broker listening on 127.0.0.1:3333
UDP Video:
127.0.0.1:3334
```

随后会不断显示 `[STATS]`，那是正常的运行记录，不是报错。两个终端都保持开启。测试视频在 `tools/rm2026-mock-server/assets/test.h265`，仓库已附带；文件存在时不需要另装 FFmpeg。

### 5.2 通过启动连接向导配置规则、身份与 MQTT

每次启动客户端后，默认会自动打开 **连接配置向导**（随时可按可配置的 **P** 键或点右上角「连接向导」重新打开）。向导固定按 5 个步骤排列，支持自由点击任意步骤提前填写并 **离线保存**：

1. **比赛规则**
2. **操控位置与机器人身份**
3. **MQTT 数据通信**
4. **UDP 视频图传**
5. **配置确认与连接状态**

向导顶部会同时区分显示 **已保存配置**、**草稿状态** 与 **当前运行状态**。缺少前置条件时只会提示并限制依赖它的连接动作，不会阻止查看其他步骤或离线保存合法参数。

按以下顺序完成本机模拟测试：

1. **步骤 1（比赛规则）**：首次启动默认是 **RMUC 2027**。由于 `tools/rm2026-mock-server` 按 RM2026 协议发送模拟报文，可先点击切换为 **RMUC 2026**（各赛季的操控身份按规则 ID 独立保存；切换规则时公共 MQTT 地址、UDP 参数与显示偏好会自动保留）。
2. **步骤 2（操控位置与机器人身份）**：
   - 在 **操控位置** 先选 **红方 (Red)**，再选 **3 号步兵**。系统会按当前规则校验并派生只读 `Client ID = 3`（RMUC 2027 中的待验证岗位不可用于连接）。
   - 在独立的 **查看机器人** 下拉框选择 **红方3号步兵**（切换查看对象不会改变实际操控身份）。
3. **步骤 3（MQTT 数据通信）**：按表格核对端点；仅支持后端明文 TCP `mqtt://` 协议，非法地址或端口会直接提示原因且不会回退到 `127.0.0.1`：

| 界面上的名字 | 填写内容 | 注意 |
| --- | --- | --- |
| MQTT 主机 / IP | `127.0.0.1` | 只填地址，不带 `mqtt://` |
| MQTT 端口 | `3333` | 1～65535 整数 |
| 服务器地址（`mqtt://`） | `mqtt://127.0.0.1:3333` | 仅支持明文 `mqtt://`，非法输入会阻止连接 |
| 派生 Client ID（只读） | 自动显示 `3` | 由步骤 2 校验派生；未选身份时禁止发起 MQTT 连接 |
| 用户名 / 密码 | 留空 | 密码仅存本次会话内存，**不会写入本地配置** |

4. 点击 **「连接 MQTT」**（或在完成步骤 4 后于步骤 5 点击 **「确认并应用连接」**）。在状态卡确认 **MQTT 传输** 为 **已连接**、**规则监听** 为 **已就绪**，且“已接收”条数持续增加。若传输已连接但规则监听注册失败，可直接点 **「重试规则监听」** 恢复。

### 5.3 独立配置并测试 UDP 视频图传

UDP 图传完全独立于比赛规则与 MQTT 连接，不需要先选择操控身份即可编辑、离线保存和启动测试：

1. 切换到向导 **步骤 4（UDP 视频图传）**：
   - **UDP 监听端口**：`3334`
   - **来源 IP 过滤（可选）**：本机调试推荐 **留空**（接收任意来源），或填写 `127.0.0.1`。**UDP 来源过滤已与 MQTT 主机解耦，修改 MQTT 主机不会覆盖这里的设置。**
   - **编码类型**选「自动检测」，**画面显示方式**选「自动（GPU 优先，FFmpeg 备用）」。Windows 便携版收到 H.265 会优先使用原生硬解，原生初始化或显示失败时自动切到兼容显示。第 4 步的「解码」一栏会显示实际使用的方式。旧配置手动指定的显示方式会保留。
2. 点击 **「启动 / 测试 UDP 图传」**，向导会把经校验的参数作为一份快照交给图传模块，并实时区分运行阶段：**端口已监听** → **等待首帧** → **有画面**（若启动异常则显示 **运行错误**，且不会清空已保存的合法配置）。
3. 切换到 **步骤 5（配置确认与连接状态）**，核对配置摘要与运行状态后：
   - 点 **「离线保存」**：仅把当前合法参数保存到本地（首次或迁移后不自动连接）。
   - 点 **「仅确认并保存」** 或 **「确认并应用连接」**：标记当前配置已确认；后续再次启动客户端时，会自动恢复该配置并执行一次 MQTT 自动连接尝试。
4. 点击 **「进入驾驶舱」**（或按 **P** / **Esc**）关闭向导，查看画面与遥测数据。

**两个机器人设置不要混淆：**
- **「操控位置」**（自动生成 `Client ID = 3`）决定这次实际连接和键鼠操控的身份。
- **「查看机器人」** 下拉框只决定屏幕显示谁的状态；切换「查看机器人」不会改变实际操控对象。
- 如果在 **连接中、已连接或自动重连** 期间切换了「比赛规则」或「操控位置」，客户端会立即退出操控、断开旧连接并清空旧会话数据；旧连接完全退出前会暂停新连接请求，切换后仅需重新核对受影响的身份与 MQTT 步骤，公共端点、UDP 和显示偏好都会保留。

### 5.4 检查键鼠输入有没有发出去

1. 返回视频视野，点击底部 **启用键鼠控制**。
2. 按住 W 一小会儿再松开，或移动鼠标。不要连接实机做这一段测试。
3. 看第二个终端，应出现 `RX CONTROL` / `KeyboardMouseControl`。
4. 打开 `tools/rm2026-mock-server/metrics/runtime.json`，最近命令里按住 W 时应出现 `keyboardValue: 1`，松开后为 `0`。文件会自动更新，不要手动修改。
5. 再按住 W，按 Esc 打开菜单。菜单打开后应释放按键；关菜单后不会自动重新控制，要再次点“启用键鼠控制”。

点击第二个终端会让客户端失去焦点，控制也会暂停，这是预期行为。回到客户端需要重新启用。

### 5.5 什么算测试成功

- 能看到循环测试视频。
- 红方3号步兵的状态有数据，消息条数增加。
- 启用控制后，测试服务能收到按键；松开后键位回到 0。
- 打开菜单不会断开画面，但会停止操控。

**模块灯灰色不算失败。** 这个测试服务不发送 `RobotModuleStatus`（模块状态报告）。要单独看灯的各种状态，见 [状态灯预览说明](../tools/robot-state-preview/README.md)。

测试服务只在本机监听，不需要改静态 IP、打开路由器端口或关闭防火墙。端口被占用时，见 [端口占用处理](debugging.md#5-提示端口被占用了)。

### 5.6 关闭程序，下次再开

客户端按 **Esc → 自定义设置 → 调试与系统 → 退出客户端 → 确定**。然后回到两个终端，分别按 **Ctrl+C** 停止命令。

下次不需要重新下载代码；进入项目根目录后，第一个终端运行 `npm.cmd run tauri -- dev`，第二个终端运行 `npm.cmd run dev --prefix tools/rm2026-mock-server`。下次启动时客户端会自动打开连接向导并恢复此前保存的配置（`bnguclient.setupConfig.v1`）；若上次已经确认配置且仍合法，会保留一次 MQTT 自动连接尝试（密码不会被持久化）。

## 6. 平时怎么用向导和自定义设置

连接向导与自定义设置 **彼此互斥，共用一套配置**。打开任一界面时都会立即释放键鼠操控，关闭后需由用户主动点击「启用键鼠控制」重新启用。

| 你要做什么 | 点击或按什么 |
| --- | --- |
| 打开/关闭连接向导 | **P**（可在自定义设置修改），或右上角「连接向导」 |
| 打开/关闭独立自定义设置 | **Esc**（子弹窗与快捷键录制优先处理 Esc），或右上角「自定义设置」 |
| 切换比赛规则、选操控身份、配 MQTT/UDP | 连接向导步骤 1～5 |
| HUD 布局、准星、缩放、规则可选开关 | 自定义设置 → HUD、准星与显示 |
| 自定义全局快捷键 | 自定义设置 → 快捷键 |
| 高级网络与解码（含 UDP 绑定/来源过滤/解码器） | 自定义设置 → 高级网络与解码 |
| 调试模式、MQTT 指令面板、版本与退出 | 自定义设置 → 调试与系统 |
| 看收到的数据、导出状态文件 | 左侧「机器人状态」 → 导出当前状态 |
| 看自定义原始字节 | 左侧「自定义数据」 |
| 调整血条、小地图等面板 | 左侧「面板编辑」，完成后点「完成编辑」 |
| 弹丸购买菜单 | **F8** |
| 收起两侧状态面板 | **F10**，再按恢复 |
| 切换全屏 | **F11**（可在自定义设置打开/关闭） |
| 打开内部排错窗口 | 自定义设置开启「调试模式」后按 **F12** |
| 临时把鼠标还给桌面 | 已启用控制时按住 Backspace；想持续暂停请按 Esc 或 P |

`Ctrl+1/2/3/4` 可直接打开自定义设置 / 操作中心 / 机器人状态 / 自定义数据。输入框打字或快捷键录制中不会触发这些跳转。

机器人状态导出的是当前状态 JSON 文件，通过系统下载功能保存；是否弹出保存位置由系统决定。不是录像，也不能靠它回放整场比赛。血量趋势最多记 120 个采样点，切换机器人或重新连接后清空。

## 7. 配置文件在哪里，改了为什么没生效

**只改连接地址时，用客户端设置窗口，不需要编辑下面的文件。** 以下是维护机器人列表、面板等内容时才需要的位置。

表里的路径从项目根目录算起。例如项目在 `D:\projects\BNGUClient`，`resources/RobotConfig.yaml` 就是 `D:\projects\BNGUClient\resources\RobotConfig.yaml`。用资源管理器打开，或用 VS Code 打开后修改。

| 文件或文件夹 | 里面是什么 | 什么时候需要改 |
| --- | --- | --- |
| `resources/RoboSelect.yaml` | 机器人下拉框里的名字列表 | 增减显示选项 |
| `resources/RobotConfig.yaml` | 名字对应的机器人 ID、类型，以及自定义数据格式文件的路径 | 和上面的名字列表一起调整 |
| `resources/HUDPanel/` | 血条、小地图等面板模板 | 调整自定义面板；优先用工作台操作 |
| `resources/DashboardConfig/` | 保存的面板位置、大小等布局 XML | 在“视频源 → 界面配置”中保存/选择 |
| `resources/CustomElement/` | 绘图和装饰模板 | 调整绘图模板 |
| `resources/CustomByteBlockConfigs/` | 电控自定义数据的样例文件 | 最终协议确定后再由开发者修改，目前解析未完成 |
| `resources/MessageMQTTConfig.yaml` | 消息显示的配置 | 调整现有消息面板 |
| `rules/rm2026/proto/messages.proto`、`rules/rm2027/proto/messages.proto` | RM2026 / RM2027 消息的正式格式定义 | 只有协议变更时才改，普通连接不用改 |
| `rules/rm2026/defaults.ts`、`rules/rm2027/defaults.ts` | 各赛季默认 MQTT 地址和订阅列表 | 开发者改默认值；临时连接直接改菜单 |

例如列表中的 `红方3号步兵`，在 `RoboSelect.yaml` 和 `RobotConfig.yaml` 中名字要完全一致，不能多空格。YAML 用空格缩进，不要用 Tab。不要把样例注释中的宽泛 ID 范围当成程序支持范围；当前连接只接受 1～11 或 101～111，具体用哪个编号按实际设备确认。

### 连接配置持久化与 HUD 布局配置的区别

- **连接向导 / 自定义设置中的「离线保存」与「确认配置」**：以版本化结构保存到浏览器存储 `bnguclient.setupConfig.v1`，公共参数（MQTT 端点、UDP 参数、显示偏好）与各赛季规则身份隔离存储；旧版配置会自动迁移并保留原始记录，密码与运行状态对象绝不写入本地。
- **自定义设置 → HUD 布局配置管理**：保存的是 HUD 面板位置、大小和模板 XML（位于 `resources/DashboardConfig/`），不负责网络端点和身份配置。

### 源码和运行副本不要改混了

程序优先使用它找到的运行资源文件夹；如果 exe 旁边已有 `resources` 或旧打包方式的 `_up_/resources`，修改项目根目录的另一份可能不会生效。打包时也可能复制资源，源码和运行副本不保证是同一份。

开发者可在项目根目录用下面的命令找常见副本：

```powershell
Get-ChildItem -Path .\resources, .\src-tauri\target\debug -Filter RobotConfig.yaml -Recurse -ErrorAction SilentlyContinue | Select-Object FullName
```

修改前先备份文件。确认正在运行哪一份程序后，再改它实际使用的资源。改完关闭客户端并重新启动；不要依赖“重新加载界面”按钮，该按钮当前未完成，也不要假定每个 XML/YAML 都会立即刷新。

### 临时设置放在哪里

默认在 **exe 所在文件夹的 `Cache`** 中。例如：

- 开发运行或调试构建：`src-tauri/target/debug/Cache/`。
- 正式构建：`src-tauri/target/release/Cache/`。
- `Cache/settings.json`：通过桌面设置接口保存的内容，不是全部设置的总表。
- `Cache/WebView/`：界面保存的快捷键、调试开关、HUD 呈现偏好等；不要手工编辑里面的数据库。

开发版和正式版的 exe 不同，可能使用不同的 Cache。设置过 `BNGUCLIENT_CACHE_DIR` 时以该位置为准。排错时先备份并找准具体设置，**不要上来就删除整个 Cache 或项目文件夹**。

## 8. 改成连接真实机器人

先确认数据接口由哪台电脑提供。官方选手端和本客户端在同一台电脑时，使用本机地址；接口在另一台电脑上时，填写提供接口的电脑地址。

### 官方选手端和自定义客户端在同一台电脑

1. 停止本机测试服务，避免与官方程序抢用端口。
2. 用官方包根目录的 `Start.bat` 启动官方选手端，接好图传接收端 USB，确认官方程序能看到机器人和画面。
3. 在连接向导 **步骤 1（比赛规则）** 确认目标赛季（默认 **RMUC 2027**，2026 环境切换为 **RMUC 2026**）。
4. 在 **步骤 2（操控位置与机器人身份）** 先选红方或蓝方，再选当前要操作的机器人岗位（自动派生只读 `Client ID`），并按需选择独立的 **查看机器人**。
5. 在 **步骤 3（MQTT 数据通信）** 保留主机 `127.0.0.1`、端口 `3333`（`mqtt://127.0.0.1:3333`），按需填写用户名与本次会话密码，点击 **「连接 MQTT」** 检查传输与规则监听均就绪。
6. 在 **步骤 4（UDP 视频图传）** 确认监听端口 `3334`（来源过滤留空或填 `127.0.0.1`），点击 **「启动 / 测试 UDP 图传」**，或在 **步骤 5** 点击 **「确认并应用连接」**。

`127.0.0.1` 表示这台电脑自己，是 IP 地址，不是端口号。UDP 接收服务默认绑定本机 `0.0.0.0`，来源过滤字段独立于 MQTT 主机。

### 服务在另一台电脑或使用赛场提供的接口

把步骤 3 的 MQTT 主机改成对方实际提供服务的地址，并确认 MQTT 端口与当前赛季身份。视频发送端应把视频发到**运行自定义客户端这台电脑的网卡 IP**，目标端口与步骤 4 的 UDP 监听端口一致；若需要限制只接收特定发送端，再在步骤 4 单独填写 **来源 IP 过滤**（修改 MQTT 主机不会覆盖该项）。

官方通信协议 V1.3.0 正文列出的地址是服务器 `192.168.12.1:3333`、自定义客户端 `192.168.12.2`；附录示例代码默认 IP 为 `127.0.0.1`。本项目默认使用本机连接地址，赛场接入按对应版本的官方文件和现场要求配置。

详细接线、驱动、官方程序启动和故障处理见 [连接官方选手端](official-client-connection.md)。操控测试步骤见 [上机前检查](development-handoff.md)。

## 9. 更新代码、生成 exe 和安装包

### 更新已有项目

先关闭正在运行的客户端和开发命令。在项目根目录：

```powershell
git status
git remote -v
```

确认 `origin` 是 `afterrain2006/BNGUClient`。如果 `git status` 显示本地改动，先备份或提交自己的修改，不要继续更新来覆盖它。如果没有本地改动，再执行：

```powershell
git pull --ff-only origin main
npm.cmd ci
npm.cmd run check
npm.cmd run tauri -- dev
```

如果 Git 提示不能快进或存在冲突，停下来处理，不要使用 `git reset --hard`。更新源码不会改变已经编译好的旧 exe；要么重新用开发命令启动，要么重新构建。

### 生成能独立打开的程序

Windows 默认包含原生 GPU 硬解。先按[原生视频说明](native-video.md)将共享版 FFmpeg SDK 放到 `src-tauri/vendor/ffmpeg/` 或设置 `BNGU_FFMPEG_SDK`，再在项目根目录执行以下命令。

```powershell
npm.cmd run check
npm.cmd run build:desktop
```

成功后可从项目根目录启动完整的 Windows 便携版。

```powershell
& .\build-lite\native-video\BNGUClient.exe
```

只需兼容显示时使用 `npm.cmd run build:desktop:compat`，输出在 `src-tauri/target/release/BNGUClient.exe`。调试兼容版使用 `npm.cmd run tauri -- build --debug --no-bundle`，输出在 `src-tauri/target/debug/BNGUClient.exe`。

这些构建会把网页内容放进程序，不需要再启动 Vite；但不等于只复制 exe 就能发给任何人。程序仍需要正确的运行环境和资源文件。

兼容版 Windows 安装包使用 `npm.cmd run build:installer`，输出目录为 `src-tauri/target/release/bundle/nsis/`。分发 GPU 版请选择上述便携目录。生成安装包不代表已在干净电脑测试通过。`npm.cmd run build` 只输出 `dist` 网页文件，不产生 exe。

## 10. Linux 用户

下面按有图形桌面的 Ubuntu/Debian 系说明；在 Linux 终端执行，不要在 Windows PowerShell 执行。其他发行版看 [Tauri 官方系统依赖说明](https://v2.tauri.app/start/prerequisites/#linux)。

先装 Git、Node.js 22.x、npm 和 stable Rust。Node/Rust 从第 2 节的官方入口按 Linux 指引安装；再装桌面编译依赖：

```bash
sudo apt-get update
sudo apt-get install -y git build-essential pkg-config \
  libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev \
  libjavascriptcoregtk-4.1-dev librsvg2-dev patchelf
```

进入你要保存代码的文件夹，再执行：

```bash
git clone https://github.com/afterrain2006/BNGUClient.git
cd BNGUClient
npm ci
npm run check
npm run tauri -- dev
```

第二个终端进入同一个 `BNGUClient` 文件夹，运行 `npm ci --prefix tools/rm2026-mock-server` 和 `npm run dev --prefix tools/rm2026-mock-server`。界面参数按第 5 节填写。

构建用 `npm run build:desktop`，输出为 `src-tauri/target/release/BNGUClient`。Linux 安装包可用 `npm run tauri -- build --bundles deb,appimage`，输出在同级 `bundle` 文件夹下。

不要把 Windows 的 `node_modules` 或 `target` 复制给 Linux。只有命令行、没有桌面的 SSH/容器不能用来证明客户端窗口和视频可用；不同 Linux 驱动组合仍需实际测试。
