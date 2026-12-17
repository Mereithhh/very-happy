# 会话里的 Chrome 控制

> 状态：Final · 2026-12-18 · B-1086

## 背景与目标

本人在手机或桌面会话选一台在线机器。在那台电脑的 Chrome 中批准标签页，受管 Agent 可以读取、打开网页、点击、填表、截图。聊天和扩展都能断开，不关闭原网页。复用现有账号、设备、浏览器登录态和 Playwright。无无人值守授权、组织代办、任意脚本或整机桌面控制。

## 现状事实（代码已确认）

| 事实 | 位置（基线 cf541ae33） |
|---|---|
| 预览是沙箱 iframe | packages/happy-web-v2/src/screens/workspace/BrowserPreview.tsx:24 |
| 受管会话按请求创建 MCP 服务，工具名列表另用于 Claude 免审 | packages/happy-cli/src/claude/utils/startHappyServer.ts:595,646 和 claude/runClaude.ts:1518 |
| 账号内有机器 RPC，接收端可注册 JSON 处理器 | packages/happy-cli/src/api/userSocket.ts:43 和 api/rpc/RpcHandlerManager.ts:71 |
| 服务器按登录账号路由，Web 共享用户走白名单 | packages/happy-server/sources/app/api/socket/rpcHandler.ts:453 和 packages/happy-web-v2/src/sync/apiSocket.ts:292 |

## 设计

1. Web 仅对支持 browser-control-v1 的本人普通会话展示「浏览器」。会话加密 RPC browser-control 负责 connect、status、release。选机来自当前账号在线列表。Chrome 端单独人工授权。UI 只收设备、状态、动作和页数，不复制标签文字或授权凭据。
2. 每个 wrapper 只在内存保留一份目标与随机租约。只允许该会话的 MCP 使用固定的页面工具，不能指定机器、会话或租约，不增加默认免审项。Codex 在本人明确选择「本次会话都批准」后，只对当前已连接的浏览器记住该决定。仅限本会话 happy 服务的 browser 工具，接管、过期、重连均失效。限制作用域、请求体、返回值和时间。服务端沿用可信中继的同账号 RPC，browser-lease 在目标 daemon 上校验随机凭证，不开放给共享操作白名单。
3. daemon 异步启动一次授权，立即返回等待态。每份租约只绑定本机随机端口和一次性路径，校验扩展 Origin，走 Playwright 协议 v3。保留上游标签页所有权与分组机制，使用独立扩展 ID 和自有界面，无令牌自动批准。按设备限制并发和超时。接管优先于正在执行的操作，断开即丢弃迟到响应。关闭 wrapper、daemon 或超时也释放。
4. 工具结果可能含账号页面和截图，按会话数据处理，可信中继可见。浏览器侧提示仅在可信会话中授权。无 Cookie 导出、文件上传下载工具或原始调试协议入口。授权粒度为标签页，跨站导航和由它打开的标签页或弹窗沿用授权。拖入分组的无关页没有授权。共享参与者发来消息时立即撤销控制，先前的对话内容仍可能对参与者可见。

## 兼容矩阵与发布顺序

旧 Web 不调用新接口。新 Web 遇到旧会话隐藏入口，旧目标 daemon 返回不可用，不降级到调试端口。Server 不变，无迁移。按 Web、CLI（含 daemon 与新建会话）、本地加载扩展的顺序验证。回退时先接管，再停用扩展并回退 CLI、Web。没有持久租约。

## 验收

- 在隔离 Chromium 实测官方版选页和改版，验证授权前拒绝、页面读取交互、截图、接管后失效和未选页隔离。
- 覆盖不同租约、错误参数、超时、设备离线及过期回包，跑 MCP 与 RPC 集成测试。
- 中英文界面、明暗和窄屏检查，旧会话和共享访问没有入口。
