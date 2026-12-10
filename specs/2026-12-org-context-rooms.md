# Org Collaboration, 3-Layer Global Context, and Mixed Human×Agent Rooms

> 状态：Final
> 日期：2026-12-11 ｜ 关联 backlog：B-1034 ｜ 出处/前身：`specs/2026-10-spaces-a2a.design.md`、`specs/2026-10-session-sharing.md`

## 背景

Very Happy 现有全部核心对象（`Machine`、`Session`、`Project`、`AgentTeam`、`Automation`）都归属在单个 `Account` 下，跨人协作只能按人头逐个发 `SessionGrant` / `ProjectGrant`。同时，用户在多台机器（如常驻 Linux 开发机 + 笔记本）与多个 Agent Harness（Claude / Codex / Gemini / pi / Agy）之间没有统一的全局 Context 管理机制，换机或换 Harness 即丢失个人和组织规范。

本次建设以 **Organization（组织）** 为协作与信任边界，打通四块互补能力：
1. **Org 底座与个人账号认领**：现有个人号（无论 `@acme.com` 邮箱、Gmail 还是密码账号）通过邀请/认领链接原地加入组织，零中断、不换号、不强制合并密文数据。
2. **三层全局 Context 栈（Org + Personal Global + Room/Project）**：服务端存 Markdown 与版本历史，daemon 跨机器、跨全部 Harness 统一运行时注入，并配按需读写的 MCP 工具。
3. **具名 Org Agent 与多机路由（Host Pool）**：成员可登记组织内可 `@` 的具名 Agent，绑定机器优先级池与权限档位，支持在线机自动回退与离线排队。
4. **组织人×Agent 混合聊天群（`OrgRoom`）**：不强制建 Project，进 Org 即可在群里将人和各自的 Agent 混合拉群协作；群聊与执行过程分离（群内展示状态卡片与结论，点开看脱敏只读 Session）。

## 目标

- 现有单人流程（个人会话、机器、项目、Teams、Automations、点对点分享）**零改动、零性能退化、100% 向后兼容**。
- 支持通过 `/join/:slug` 链接认领并加入 Org（已有域内已验证邮箱一键加入；个人号 OTP 绑定加入；双号冲突安全拦截；服务号管理员直接加入）。
- 支持 Org 成员目录、按 Org 共享会话/项目（以及可选将 `Project` 挂到 `orgId`）。
- 支持 Personal Global Context 与 Org Context 的版本化编辑（CAS）与跨机器、跨 Harness 自动注入（总首轮预算 ≤ 8KB）+ `context_read`/`context_list`/`context_write` MCP 工具。
- 支持 `OrgAgent` 多机路由（首选在线机 / 备选回退 / 离线排队）与 `OrgRoom` 人×Agent 混合群聊（显式 `@handle` 触发、忽略代码块内 `@`、最大链深 3 跳防乒乓、每群每分钟限流、高危审批仅限 Agent Owner）。

## 非目标

- 不做两个不同 `Account` 之间加密会话/机器数据的自动合并（保留原号认领；仅空号可迁邮箱）。
- 不做服务端向各机器本地磁盘双向同步 dotfiles / `~/.claude`（Context 走服务端运行时注入 + MCP，本机配置照常叠加）。
- 不做群端到端加密（`OrgRoomMessage` 与 Teams/Issues 一致走服务端明文；个人私有 `Session` 保持客户端加密不变）。
- 不强造「Default Project」——Org 下允许 0 个 Project，协作优先通过成员目录、共享会话与混合群展开。
- 本轮不做 Authentik SCIM 自动离职同步（数据模型预留 `OrganizationDomain.oidcProvider` 与 `verifiedVia='oidc'`，后续无痛接入已有 `oidcAuthRoutes.ts`）。

## 现状事实（代码已确认）

| 事实 | 位置 |
|---|---|
| 路由统一注册于 `startApi`；新增模块直接挂载于 `api.ts` | `packages/happy-server/sources/app/api/api.ts:159-202` |
| 已有已登录态邮箱 OTP 绑定函数 `linkVerifiedEmailIdentity` | `packages/happy-server/sources/app/auth/emailIdentityLink.ts:52` |
| 已有通用 OIDC 登录与域名校验（尚未在 `vh-sg` 配 `VH_OIDC_*`） | `packages/happy-server/sources/app/api/routes/oidcAuthRoutes.ts:1-120` |
| 已有高频轮询路由降噪配置 `POLL_ROUTE_OPTIONS`（`logLevel: 'warn'`） | `packages/happy-server/sources/app/api/utils/healthRoute.ts:15` |
| 已有 `SessionGrant` / `ProjectGrant` 权限解析 `resolveSessionAccess` 与脱敏元数据缓存 `redactedMetadataFor` | `packages/happy-server/sources/app/session/sessionShares.ts:84-190` |
| 已有跨全部 Harness 的回合前上下文注入器 `createProjectInjector.decorate`（超时降级、404 静默禁用） | `packages/happy-cli/src/projects/injector.ts:71-233` |
| 已有固定前缀 MCP 工具注册入口 `startHappyServer`（含 `project_context`、`issue_*`、`artifact_*`） | `packages/happy-cli/src/claude/utils/startHappyServer.ts:164-190` |
| 已有 daemon 后台 worker 挂载点（`teamWorker` / `automationRunner` / `mainAgentProactive`） | `packages/happy-cli/src/daemon/run.ts:2900-2960` |
| Web V2 路由表位于 `AppRoot.tsx`；样式硬门禁禁止裸色值，全部表面遵循 `--bg-0..3` / `--line` / `--text*` | `packages/happy-web-v2/src/app/AppRoot.tsx:456-554`, `packages/happy-web-v2/src/styles/tokens.css:1-70` |

## 设计

### 1. 数据模型（全增量 Migration，零破坏性变更）

新增表：
- **`Organization`**：`id`, `slug` (unique), `name`, `description?`, `settings` (Json), `createdByAccountId`, `createdAt`, `updatedAt`。
- **`OrganizationMember`**：`id`, `orgId`, `accountId` (`@@unique([orgId, accountId])`), `role` (`owner | admin | member | guest`), `kind` (`human | service`), `status` (`active | suspended | removed`), `verifiedEmail?` (`@@unique([orgId, verifiedEmail])` 防同邮箱认领双号), `verifiedVia` (`email_otp | oidc | invite | admin`), `joinedAt`, `removedAt?`。
- **`OrganizationDomain`**：`id`, `orgId`, `domain` (lowercase unique per org), `claimMode` (`verified_email | otp | oidc`), `oidcProvider?`, `createdAt`。
- **`OrganizationInvite`**：`id`, `orgId`, `code` (unique), `role` (`member | guest`), `email?`, `maxUses?`, `usedCount`, `expiresAt?`, `revokedAt?`, `createdByAccountId`, `createdAt`。
- **`ContextDocument`**：`id`, `scope` (`personal | org`), `scopeId` (`accountId` 或 `orgId`), `slug` (`index` 为默认主文档，支持子文档 slug), `title`, `content` (max 32KB), `version` (CAS int), `updatedByAccountId`, `createdAt`, `updatedAt`，`@@unique([scope, scopeId, slug])`。
- **`ContextDocumentRevision`**：`id`, `documentId`, `version`, `content`, `summary?`, `updatedByAccountId`, `createdAt`，`@@index([documentId, version])`。
- **`OrgAgent`**：`id`, `orgId`, `ownerAccountId`, `handle` (`@@unique([orgId, handle])`, `[a-z0-9][a-z0-9_-]{1,31}`), `displayName`, `description?`, `harness` (`claude | codex | gemini | pi | agy`), `model?`, `directory?`, `machineIds` (Json `string[]` 优先级池), `offlinePolicy` (`fallback | queue`), `permissionTier` (`readonly | owner_gated | autonomous`), `enabled` (bool), `createdAt`, `updatedAt`。
- **`OrgRoom`**：`id`, `orgId`, `slug`, `name`, `description?`, `visibility` (`org | private`), `createdByAccountId`, `archivedAt?`, `createdAt`, `updatedAt`，`@@unique([orgId, slug])`。
- **`OrgRoomParticipant`**：`id`, `roomId`, `kind` (`human | agent`), `accountId?`, `agentId?`, `boundSessionId?`, `boundMachineId?`, `addedByAccountId`, `joinedAt`。
- **`OrgRoomMessage`**：`id`, `roomId`, `seq` (per-room monotonic int), `senderKind` (`human | agent | system`), `senderAccountId?`, `senderAgentId?`, `body` (max 32KB), `mentions` (Json `string[]`), `replyToMessageId?`, `linkedSessionId?`, `chainDepth` (int default 0), `createdAt`，`@@unique([roomId, seq])`。
- **`OrgRoomDispatch`**：`id`, `roomId`, `orgId`, `agentId`, `ownerAccountId`, `triggerMessageId`, `targetMachineId?`, `sessionId?`, `status` (`queued | offline_queued | claimed | running | completed | failed`), `chainDepth` (int), `error?`, `replyMessageId?`, `claimedAt?`, `finishedAt?`, `createdAt`, `updatedAt`。
- **`OrgSessionShare`**：`id`, `orgId`, `sessionId` (`@@unique([orgId, sessionId])`), `sharedByAccountId`, `role` (`viewer | driver`), `revokedAt?`, `createdAt`（一键分享会话给整个 Org，不修改 `SessionGrant` 现有约束）。

对已有表的唯一增量变更：
- `Project` 增加可空字段 `orgId String?` 与 `orgVisibility String?`（默认 `null`，现有个人项目行为 100% 不变）。

### 2. 认领与冲突规则（`/join/:slug`）

1. `GET /v1/orgs/join/:slug`（已登录用户）：返回组织名称、允许域名、当前用户是否已是成员、当前用户是否已持有匹配的已验证邮箱（可直接一键加入）、以及若该邮箱已在同 Org 绑了别的号则提示 `email_already_claimed`。
2. `POST /v1/orgs/join/:slug`：
   - 若携带有效 `inviteCode`：按邀请加入；
   - 否则若用户已有匹配的 `AccountIdentity(provider IN ('email','google'))`：直接创建 `OrganizationMember(verifiedVia='email_otp')`；
   - 否则接受 `{ email, code }`（先用现有 `POST /v1/auth/email/code` 发码）：校验 OTP，若该邮箱已被**零机器、零会话的空号**占用且 `reclaimEmpty=true`，将 `AccountIdentity` 迁至当前主力号并写入 `OrganizationMember`；若被活跃号占用，返回 `409 email_owned_by_active_account` 提示二选一，绝不静默合并密文。
3. 服务号（如 `ai.cto`、`vh-smoke-bot`）：Org 管理员通过 `POST /v1/orgs/:orgId/members/service` 直接以 `kind='service'` 加入。

### 3. 三层全局 Context 与跨 Harness 注入

- **REST**：
  - `GET/PUT /v1/context/personal`（含 `/:slug`、`/revisions`）
  - `GET/PUT /v1/orgs/:orgId/context`（成员可读，`owner|admin` 可 CAS 写）
  - `GET /v1/context/effective`（按当前账号聚合：活跃 Org 的 `index` 文档 ≤4KB/个、总 Org 预算 ≤6KB + Personal `index` ≤4KB + 所有可用子文档索引清单 + `versionHash`；支持可选 `roomId` 附带群上下文）
- **CLI 运行时注入（跨 Claude / Codex / Gemini / pi / Agy）**：
  - `packages/happy-cli/src/context/injector.ts` 挂在 `createProjectInjector.decorate` 内：首轮前拉取 `/v1/context/effective`（1500ms 超时；404 自动永久禁用本进程，零报错），拼成紧凑 `<veryhappy-global-context>` 区块前置注入；后续轮次仅在 `versionHash` 变化时补一条单行变更提示。
  - 同步在 `startHappyServer.ts` 注册 `context_list`、`context_read`、`context_write` 三个 MCP 工具；其中 `context_write` 校验写权限，且在非 Owner/群触发回合中拒绝写个人/组织 Context（防 prompt injection）。

### 4. OrgAgent 多机路由与混合群触发闭环

- **Mention 解析（纯函数 `parseRoomMentions`）**：剥离 fenced code blocks（`` ```...``` ``）与 inline code（`` `...` ``）后再匹配 `@([a-z0-9][a-z0-9_-]{1,31})`，按出现顺序去重。
- **循环与速率熔断**：
  - 人类消息 `chainDepth = 0`；Agent 回复继承 `parentDepth + 1`；当 `nextDepth > 3`（`MAX_ORG_ROOM_CHAIN_DEPTH = 3`）时不再派发新任务并在群内落一条系统提示。
  - 每群每分钟最多派发 20 次（`ORG_ROOM_MAX_DISPATCHES_PER_MINUTE = 20`），超限拒绝派发并落提示。
- **多机选择（纯函数 `selectOrgAgentMachine`）**：
  1. 若该 `(roomId, agentId)` 已有 `boundSessionId` 且其 `boundMachineId` 在线 → 复用原机（保持热会话）；
  2. 否则按 `agent.machineIds` 优先级取第一台在线机器（若列表为空则取 owner 任意在线机器）；
  3. 若 `offlinePolicy === 'queue'`，仅允许首选机 `machineIds[0]`；
  4. 无合适在线机 → 写入 `OrgRoomDispatch(status='offline_queued')`，待机器上线后自动认领执行。
- **Daemon 执行器（`orgRoomWorker`）**：
  - 轻量 WS 唤醒（收到 `org-room-dispatch` 即刻拉取）+ 15s 兜底轮询（`GET /v1/orgs/dispatches/claim?machineId=...`，配 `POLL_ROUTE_OPTIONS` 与单条索引 `EXISTS` 预检，空转几乎零 DB 开销；旧服务端返回 404 时静默关闭）。
  - 按 `permissionTier` 映射权限模式：`readonly → 'plan'`、`owner_gated → 'default'`、`autonomous → 'bypassPermissions'`。高危工具审批天然只路由给 `ownerAccountId`，群内其他人无法代批。
  - 无现存热会话时在 `~/.happy/org-rooms/<roomId>`（或 `agent.directory`）spawn 专属会话并 `POST /v1/orgs/dispatches/:id/bind` 绑定 `sessionId`（同时通过 `OrgRoom` 关联授予群成员脱敏只读查看权，复用 `resolveSessionAccess` + `redactedMetadataFor`）。
  - 投递结构化群信封（含发送人、群名、最近 15 条群消息摘要、指令提示可调用 `org_room_post` 或直接结束回合）；若 Agent 未显式调用 `org_room_post`，daemon 在本轮结束后自动以 `POST /v1/orgs/dispatches/:id/complete`（按 `dispatchId` 幂等）将最终答复回帖进群并附 `linkedSessionId` 卡片。

## 兼容矩阵与发布顺序

| 组合 | 行为 |
|---|---|
| 新 Server + 旧 Web | 旧 Web 不访问 `/v1/orgs/*`、`/v1/context/*`；`Project` 新增可空 `orgId` 不影响旧响应；100% 兼容 |
| 新 Server + 旧 CLI | 旧 CLI 不调 `/v1/context/effective` 与 `/v1/orgs/dispatches/claim`；现有会话/Teams/Automations 100% 兼容 |
| 旧 Server + 新 CLI | 新 CLI 遇 404 自动静默禁用 `globalContextInjector` 与 `orgRoomWorker`，零报错、零重试风暴 |
| 发布顺序 | **Server + Web（含增量 migration）→ CLI（npm 推新 tag 自动滚动升级在线 daemon）** |
| 回滚点 | 代码 revert + 蓝绿切回旧槽；新增表/列全部可空向后兼容，无需破坏性 down migration |

## 风险

1. **Prompt Injection（群内他人诱导你的 Agent 越权）**：通过「默认 `owner_gated`（仅 Owner 能批高危动作）+ `readonly` 档位 + 群回合禁止 `context_write` + 明确信封隔离提示」缓解。
2. **多 Agent 互相 `@` 死循环烧 Token**：通过「仅显式 `@` 触发 + 剥离代码块内 `@` + 硬上限 `chainDepth <= 3` + 每群 20 次/分限流」硬拦截。
3. **新增轮询加重生产 DB 负载**：采用 WS 唤醒优先 + 15s 兜底 + 单条索引 `EXISTS` preflight + `POLL_ROUTE_OPTIONS` 关闭访问日志。
4. **Prompt 体积膨胀**：Org Context（≤6KB）与 Personal Global Context（≤4KB）均在服务端截断并附子文档目录，详细文档按需走 `context_read` MCP 读取。

## 验收标准

- [ ] `@slopus/happy-wire` 新增 Org / Context / OrgAgent / OrgRoom schema 与纯函数构建通过。
- [ ] Prisma migration 在 PGlite 全量集成测试中干净执行，且不破坏任何已有 server 测试。
- [ ] Server 覆盖 PGlite 集成测试：Org 创建/域名配置/一键认领/OTP 认领/空号迁邮箱/活跃号冲突 409/服务号加入、Org 共享会话只读访问、Personal & Org Context CAS 版本历史与 `effective` 合并预算、`OrgAgent` 多机路由（热会话复用 / 优先级回退 / `queue` 离线排队）、`OrgRoom` 发消息/显式 `@` 触发/代码块 `@` 忽略/3 跳深度熔断/幂等回帖与权限隔离。
- [ ] CLI 覆盖单测：`globalContextInjector` 首轮注入、变更摘要、404 静默降级、超时放行；`context_*` 与 `org_room_*` MCP 工具；`orgRoomWorker` 认领/spawn/投递/回帖幂等；`node packages/happy-cli/dist/index.mjs --version` 冒烟通过。
- [ ] Web V2 新增 `/join/:slug`、`/orgs`、`/org/:slug`（成员与 Agent / 混合群聊 / 共享会话与项目 / Org Context 管理）、个人全局 Context 设置页、Share 弹窗同 Org 速选与全组织分享；遵循 Console 设计 token 零裸色值，CI `design lint` / `vitest` / `vite build` / `tsc` 全绿。

## 留真机验证项

- 移动端 `/join/:slug` 认领页、`/org/:slug` 群聊输入框 `@` 补全与状态卡片点击跳转体验。
- 真实多机环境（`dev-sg` + 主力 Mac）下离线回退与群内 `owner_gated` 审批弹窗实测。
