# 赛事和队伍的通信规则

当前包含 `rm2026`（RMUC 2026）与 `rm2027`（RMUC 2027）。每个规则目录负责解释收到的对应赛季数据，也负责把按键、鼠标和赛事指令编码成官方协议要求的格式。客户端从各自的 `index.ts`（或通过 `src/app/competitionRules.ts` 统一规则入口）使用这些功能，不直接访问各个规则内部文件。

真正的消息格式写在 `rm2026/proto/messages.proto` 和 `rm2027/proto/messages.proto`。修改后，在项目根目录运行 `npm.cmd run generate:mqtt-proto`，生成文件会更新到对应的 `generated/mqtt-proto.json`，不要手改生成文件。

规则只使用共用的数据定义和自己的编解码工具，不读取客户端内部代码。更多位置见 [文件导航](../docs/project-map.md)。
