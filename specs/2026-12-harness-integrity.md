# B-1059 执行器、会话与执行结果一致性

Shipped · 2026-12-14 · [Web 和服务端 42d358cef](https://github.com/Mereithhh/very-happy/commit/42d358cefb852140238cf7ff1c297ced62a89ced) · [CLI v0.2.263](https://github.com/Mereithhh/very-happy/tree/v0.2.263/packages/happy-cli)

- 自动化仅向目标机器和执行器下匹配的目录与会话投递。变更启动配置后解除旧复用关系，保留会话进程与历史。旧任务回报不能恢复失效绑定。账号切换须核验并等待重绑，失效或无法确认则停止本轮，禁止补发。
- Web 按执行器过滤权限和模型，区分用户意图与执行器确认。未知 ACP 与 OpenCode 不读写 Claude 或 pi 的默认授权。只有支持会话级模型的 Gemini 可切换，独立账号保留账号路径。Antigravity 拒绝切换不得批准待办。OpenClaw 权限由网关控制，区分正常、取消、停止未确认和执行失败。
- Codex 实时与历史使用一致的工具结果，原生 pi 保留失败和工具标识。主任务和子任务均保留截断，只有可信单命令和完整输出才证明测试通过。
- 离线启动保留监听和队列，恢复时只接入一次，不自动重发具有副作用的操作。

## 兼容与验收

先发布同一镜像内的 Web 与服务端，再发 CLI。新增能力为可选，旧 Web 忽略。新 Web 对无能力的旧会话保守展示，不强制重启。旧守护进程无法保证安全复用时，本轮提示升级。无数据库迁移，不修改既有聊天数据。验证自动化编辑和回报并发、在线与休眠发送、拒绝与超时、原始事件到汇总、离线恢复、窄屏与桌面。回退到前一镜像并暂停 CLI 自动升级，保留存量进程。

- 旧消息保留 permissionMode 枚举。新执行端通过 acp-session-mode-v1 声明支持 acpMode，只接受会话当前公布的值。Gemini 使用 gemini-session-model-v1，API 账号仍从账号入口切换。pi 除了旧会话的 piSessionId 和 pi-rpc-v1，还能靠 pi-session-v1 标识。
- Gemini 与 Antigravity 复用要求守护进程支持 sticky-target-v1。服务端将启动目标摘要附在不透明的 claimId 内，旧回报可以正常完成，无法恢复失效绑定。编辑提示词、改名、调整计划不影响复用。
- OpenClaw 指定 runId 停止。网关未确认时保留本轮，等待终态或允许用户重试停止，避免自动释放队列。网络型执行器在终端首次连接时等待真实 ID 再初始化，daemon 保持有限重试。
