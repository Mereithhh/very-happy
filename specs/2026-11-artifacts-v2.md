# 产物（Artifacts v2）：agent 可发布、用户可看可分享的页面

> 状态：Final（Owner 2026-11-29 拍板 D1–D8 全部按推荐；底线「现有 artifact API 一点都不能变」）
> 日期：2026-11-29 ｜ 关联 backlog：B-994（a wire+spec / b server / c CLI / d Web / e docs）｜ 基线：main `ac711b784`
> 前身：先前的草案（在 v1 `Artifact` 表上扩展；本版改为独立的 v2 表和路由）；参考 [open-preview](2026-08-open-preview.md)、[file-preview-actions](2026-09-file-preview-actions.md)、[session-sharing-tiers](2026-10-session-sharing-tiers.md)、[plugins](../docs/plugins.md)
> wire：`packages/happy-wire/src/agentArtifacts.ts`（schema、错误码、socket 事件、MCP 工具、纯函数）、`agentArtifactTestVectors.ts`（加密向量）、`agentArtifactsV1Guard.test.ts`（v1 守卫）

## 已定决策

| # | 决策 | 定案 |
|---|---|---|
| D1 | 类型与大小 | HTML + Markdown + SVG/图片（png/jpeg/gif/webp），原文 ≤ 6 MB（加密 + base64 后在 8 MB 内） |
| D2 | 存储与版本 | **新表** `AgentArtifact` / `AgentArtifactVersion` / `AgentArtifactShareLink`（+ 打开记录表），**新路由** `/v2/artifacts`；每次发布都留一版，保留最近 20 版；`sessionId` 明文列；每产物一把 DEK，用账号内容密钥包裹（同会话） |
| D3 | agent 发布方式 | happy MCP 工具 `artifact_publish / get / list` + CLI `very-happy artifact …`，同一实现 |
| D4 | 在哪看 | 聊天卡片 → 右侧面板（手机全屏）；会话「产物」tab；侧栏全局「产物」列表 |
| D5 | 分享 | 默认私有；人在 Web 上建只读公开链接（`#secret`、撤销、有效期、打开记录），服务器解密下发 |
| D6 | 渲染隔离 | 新 `/artifact-frame.html`：不透明 origin 沙箱 + 收紧的 CSP（脚本/样式只许内联和白名单 CDN，`connect-src 'none'`） |
| D7 | 交互与数据 | 只读：页内 JS 可跑，不持久化、不回传 agent |
| D8 | 配额与清理 | v2 单独计数：账号 1000 个 / 256 MB（历史版本计入）；会话归档不动产物，会话删除时产物保留、`sessionId` 置空 |

## 背景

服务端有上游继承的 `/v1/artifacts` 和加密的 `Artifact` 表，Web 的 sync 会把列表拉进 store，但没有界面，agent 也没有工具能发布。agent 产出的 HTML 报告、看板、小工具，用户只能在文件浏览器里找、用 HTML 预览看：离开那台机器就看不到，也不能分享。

`/v1/artifacts` 被一个旧客户端功能在用（已部署实例里有它写入的行，bodyVersion 可达数百，像自动保存）。Owner 要求 v1 一点都不动，所以本方案不在 v1 上扩展，新起一套 v2。

## 目标

- agent（Claude / Codex / pi / dsh，以及终端里的任何 agent）一次调用把一个 HTML/Markdown/SVG/图片文件发布成产物；对同一产物再次发布得到新版本，保留最近 20 版。
- 用户在会话聊天里看到卡片，点开即看；能在会话和全局列表找回；手机可用。
- 产物存在服务器上，机器离线照样能看；默认只有本人可见，可建只读公开链接并随时撤销。
- 渲染在隔离沙箱里，产物里的脚本碰不到 app 的登录态、存储和 DOM。
- v1 的路由、socket 事件、表、Web 同步和配额**逐字节不变**。

## 非目标

- 不迁移 v1 数据。已有的 v1 行留在 v1，**不出现在新的「产物」页**。
- 不做产物向 agent 回传输入、不做页内持久化（D7）。
- 不做多文件产物、不做 > 6 MB 原文的产物。
- 不做 Web 上的编辑器（用户要改，就在会话里让 agent 改；Web 只给「改标题」「删除」）。
- 不做联系人/团队级分享（只有私有 + 公开链接）。
- 不给 agent 删除产物或建公开链接的工具。
- 不改上游 `happy-app`。

## 不变清单（v1，守卫测试锁定）

下列内容与 `ac711b784` 逐字节一致，由 `packages/happy-wire/src/agentArtifactsV1Guard.test.ts` 用 sha256 锁定（整文件或文件中的 v1 代码块）。改了它，wire 测试就红；只有 Owner 明确同意改 v1 时才允许更新哈希。

| 范围 | 不变的内容 | 守卫对象 |
|---|---|---|
| HTTP 路由 | `GET/POST /v1/artifacts`、`GET/POST/DELETE /v1/artifacts/:id` 的请求、响应、错误码（`version-mismatch`、413/429 `artifact_*_quota_exceeded` 等）、限频 | `happy-server/.../routes/artifactsRoutes.ts`、`app/artifacts/artifactStore.ts`（整文件） |
| socket | 客户端事件 `artifact-read` / `artifact-update`；update 事件 `new-artifact` / `update-artifact` / `delete-artifact` 的形状和构造 | `socket/artifactUpdateHandler.ts`（整文件）；`eventRouter.ts` 的三个 `build*ArtifactUpdate` 和 union 里三个 artifact 成员 |
| 表 | `Artifact` 的列、索引；不加列、不加指向它的外键 | `schema.prisma` 的 `model Artifact` 块；全 schema 只允许 `Account.Artifact Artifact[]` 引用它；原迁移 `20250917052000_add_artefacts` |
| Web 同步 | `sync.ts` 的 `fetchArtifactsList` / `fetchArtifactWithBody` / `createArtifact` / `updateArtifact` 与 `new-artifact`/`update-artifact` 分支；`storage.ts` 的 `artifacts` 四个方法；`apiTypes.ts` 三个 artifact schema；`artifactTypes.ts`、`apiArtifacts.ts`、`encryption/artifactEncryption.ts`（含只返回 `title` 的 `decryptHeader`） | 对应代码块 / 整文件 |
| 配额 | 资源名 `artifact` 与 env `MAX_ARTIFACTS_PER_ACCOUNT` / `MAX_ARTIFACT_BYTES_PER_ACCOUNT` / `MAX_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE`；v2 不占 v1 的额度 | `artifactStore.ts` 整文件 + 显式断言 |

实现约束（各 PR 遵守，守卫测试兜底）：v2 的 update 构造函数放新文件（如 `app/agentArtifacts/agentArtifactEvents.ts`），不改 `eventRouter.ts` 里的 v1 部分（只在 union 末尾追加新成员）；Web 的 v2 store 放新文件（如 `sync/agentArtifacts.ts`），不改 `storage.artifacts`。

## 现状事实（代码已确认，基线 `ac711b784`）

| 事实 | 位置 |
|---|---|
| v1 路由：列表只回 header、最多 200 条；更新乐观锁返回 `version-mismatch` | `happy-server/sources/app/api/routes/artifactsRoutes.ts` |
| v1 上限 header 256 KB、body 8 MB、DEK 4 KB；配额 1000 个 / 256 MB，写入 120/min；超限 `AccountResourceLimitError` → `{resource}_{kind}_quota_exceeded`（bytes 413，count/rate 429） | `app/artifacts/artifactStore.ts:13-68`；`app/api/resourceLimits.ts:7-23` |
| `AccountResource` 是闭合 union，v2 要加 `agent_artifact` | `resourceLimits.ts:4` |
| 会话 DEK：`0x00 ‖ ephPub(32) ‖ nonce(24) ‖ box`；内容 AES-256-GCM `0x00 ‖ nonce(12) ‖ ct ‖ tag(16)`，明文是 `JSON.stringify` | `app/session/sessionCrypto.ts:63-100` |
| 公开链接先例：`SessionShareLink`（tokenHash 唯一、expiresAt/revokedAt、accessCount）+ `SessionShareLinkAccess`（ipHash、bot、10 分钟去重） | `prisma/schema.prisma:495-531`；`routes/sessionShareLinkRoutes.ts` |
| 人专属路由：`humanOnly(route)`，机器 token → 403 `{ error: 'owner_login_required' }` | `app/auth/ownerGuard.ts:48-67` |
| Web 收到不认识的 update `t`：`ApiUpdateContainerSchema` 解析失败，打日志后丢弃；插件 update 在它之前宽松处理 | `happy-web-v2/src/sync/sync.ts:3672-3680` |
| HTML 预览沙箱：`/html-preview.html` 独立 CSP、不透明 origin、postMessage 送内容 | `app/api/securityHeaders.ts:143-151`；`screens/files/HtmlPreviewFrame.tsx` |
| 聊天工具卡片先例：`PreviewToolRow` | `screens/session/PreviewToolRow.tsx` |
| happy MCP 工具注册与 Claude 自动放行；Codex stdio bridge 每个工具手写注册；ACP 同一 bridge；pi 按 `tools/list` 动态注册；终端 `very-happy mcp` 工具面 | `happy-cli/src/claude/utils/startHappyServer.ts`；`codex/happyMcpStdioBridge.ts`；`agent/acp/runAcp.ts`；`commands/mcpToolSurface.ts` |
| 工具 schema 先例：`PROJECT_TOOL_SCHEMAS`（raw zod shape） | `happy-cli/src/projects/tools.ts:16-41` |
| 新工具门禁：主 agent 工具策略盘点、内置 skill 收录工具与命令 | `assistant/mainAgentToolPolicy.ts`；`skill/content.test.ts` |
| CLI 凭据 `access.key` 在 dataKey 模式有内容公钥，可生成并包裹 DEK | `happy-cli/src/api/api.ts:54-91`；`api/encryption.ts` |

## 设计

### 1. 形态与大小（D1）

- `kind`：`html`（可跑 JS）、`markdown`、`svg`、`image`（`image/png|jpeg|gif|webp`，body 存 base64）。CLI/工具按扩展名推断（`inferAgentArtifactKind`），可用 `kind` 覆盖；其余扩展名拒绝并提示「用 open_preview 的下载或附件」。
- 原文 ≤ 6 MB（图片按原始字节计）；加密 bundle ≤ 8 MB；标题 ≤ 200 字。

### 2. 存储、加密与版本（D2）

**表**（纯新增迁移，不碰 `Artifact`）：

```prisma
model AgentArtifact {
    id                String   @id            // 客户端生成的 UUID
    accountId         String
    account           Account  @relation(fields: [accountId], references: [id], onDelete: Cascade)
    sessionId         String?                 // 明文，会话 tab 过滤用；会话删除时置空（SetNull）
    session           Session? @relation(fields: [sessionId], references: [id], onDelete: SetNull)
    kind              String                  // 最新版本的 kind（明文，列表和公开页 MIME 用）
    sizeBytes         Int                     // 最新版本的原文字节数
    latestVersion     Int                     // 乐观锁
    header            Bytes                   // 加密的 { v:1, title, source? }
    headerVersion     Int                     // 改标题的乐观锁
    dataEncryptionKey Bytes                   // 包裹后的 DEK
    seq               Int      @default(0)
    createdAt         DateTime @default(now())
    updatedAt         DateTime @updatedAt
    versions          AgentArtifactVersion[]
    shareLinks        AgentArtifactShareLink[]
    @@index([accountId, updatedAt(sort: Desc)])
    @@index([accountId, sessionId, updatedAt(sort: Desc)])
}

model AgentArtifactVersion {
    artifactId String
    artifact   AgentArtifact @relation(fields: [artifactId], references: [id], onDelete: Cascade)
    version    Int
    kind       String
    sizeBytes  Int
    body       Bytes                         // 加密的 AgentArtifactBody
    sessionId  String?                       // 发布这一版的会话（无外键，只做展示）
    createdAt  DateTime @default(now())
    @@id([artifactId, version])
}

model AgentArtifactShareLink {
    id                 String    @id @default(cuid())
    artifactId         String
    artifact           AgentArtifact @relation(fields: [artifactId], references: [id], onDelete: Cascade)
    createdByAccountId String
    tokenHash          Bytes     @unique     // sha256(secret)
    pinnedVersion      Int?                  // null = 始终最新
    expiresAt          DateTime?
    revokedAt          DateTime?
    accessCount        Int       @default(0)
    lastAccessedAt     DateTime?
    createdAt          DateTime  @default(now())
    updatedAt          DateTime  @updatedAt
    accesses           AgentArtifactShareLinkAccess[]
    @@index([artifactId])
    @@index([createdByAccountId])
}

model AgentArtifactShareLinkAccess {         // 同 SessionShareLinkAccess：10 分钟去重、90 天清理
    id     String   @id @default(cuid())
    linkId String
    link   AgentArtifactShareLink @relation(fields: [linkId], references: [id], onDelete: Cascade)
    at     DateTime @default(now())
    ipHash Bytes
    bot    Boolean  @default(false)
    @@index([linkId, at])
    @@index([at])
}
```

- body 只在 `AgentArtifactVersion` 里；`AgentArtifact` 存最新版本的明文元数据（`kind`、`sizeBytes`、`latestVersion`），列表不用解密 body。
- `sessionId`、`kind`、`sizeBytes` 明文：会话 ID 本来就是服务器可见的元数据；kind/大小服务器在公开页要用。标题仍在加密 header 里。
- 版本：每次发布都写一版（新接口只有新客户端调用，不需要 `snapshot` 开关）；同一事务里按 `agentArtifactVersionsToPrune(versions, keep)` 删最旧的，`keep` 默认 20（env `AGENT_ARTIFACT_VERSIONS_KEPT`，夹在 1..100，见 `resolveAgentArtifactVersionsKept`）。被删的版本号在响应 `prunedVersions` 里返回。
- 固定版本的公开链接指向的版本被裁掉后，该链接返回 410。

**加密**（与会话一致，`docs/encryption.md`「Data encryption key」）：

- 每个产物一把 32 字节随机 DEK；包裹 = `0x00 ‖ ephPub(32) ‖ nonce(24) ‖ tweetnacl.box(DEK, nonce, 账号内容公钥, ephSecret)`，共 105 字节。
- header / body 明文 = `JSON.stringify(value)` 的 UTF-8；加密 = AES-256-GCM，bundle `0x00 ‖ nonce(12) ‖ ciphertext ‖ tag(16)`。
- 明文格式：

```jsonc
// header（改标题时合并回写，未知字段保留）
{ "v": 1, "title": "周报看板", "source": { "agent": "claude", "machineId": "…" } }
// body（一版一个）
{ "v": 1, "kind": "html", "encoding": "utf8", "content": "<!doctype html>…" }
{ "v": 1, "kind": "image", "encoding": "base64", "mime": "image/png", "content": "iVBORw0…" }
```

- 三方共用 `AGENT_ARTIFACT_TEST_VECTORS`（DEK、nonce、接收方与临时密钥都是 `agentArtifactTestPattern` 生成的固定字节，不是密钥字面量；另含包裹结果和两个 bundle）：wire 测试用 node:crypto 重算 AES bundle 逐字节一致；server、CLI、Web 各自的测试必须用自己的实现以接收方 pattern 打开 `wrapped`、解开两个 bundle。
- 服务器可信模型（`docs/encryption.md` 开头）：服务器能用账号密钥解开 DEK，公开链接靠它下发明文。

**v1 旧数据**：留在 v1，不迁移、不读取，不出现在新页面。

### 3. agent 怎么发布（D3）

**一个实现，三个入口**：核心放 `happy-cli/src/artifacts/`（`publishArtifact / getArtifact / listArtifacts`）：读文件 → 推断 kind → 首次发布生成 DEK 并 `POST /v2/artifacts`；再次发布先 `GET /v2/artifacts/:id` 取 `latestVersion` 和包裹的 DEK，解包后加密新 body，`POST /v2/artifacts/:id/versions`；409 `agent_artifact_version_mismatch` 时用响应里的 `currentVersion` 重试一次。

**MCP 工具**（schema 见 `AGENT_ARTIFACT_TOOL_SCHEMAS`；注册在 `startHappyServer.ts`，单独文件 `artifacts/tools.ts`，参照 `projects/tools.ts`）：只有 publish/get/list，**没有删除和建链接工具**。`artifact_publish` 的路径检查复用 `checkPreviewPath` / `isCredentialLikePath`（拒 `.env`、私钥等）。

**各 harness**：

| harness | 方式 | 需改 |
|---|---|---|
| Claude（SDK/本地） | happy MCP（http）自动注入；进 `toolNames` 自动放行 | `startHappyServer.ts` |
| Codex | stdio bridge 手写转发三个工具（字段要全，否则参数被剥） | `codex/happyMcpStdioBridge.ts` |
| dsh / gemini（ACP） | 同一 stdio bridge 经 ACP newSession 下发 | 同上 |
| pi（托管） | 托管扩展按 `tools/list` 动态注册 | 无需改，验证出现 |
| 终端里手打的 agent | `very-happy mcp` 工具面加三个工具（需 `HAPPY_SESSION_ID`）；否则用 CLI | `commands/mcpToolSurface.ts`、`commands/mcp.ts` |

会话 wrapper 注册了工具后在 `metadata.capabilities` 里加 `artifact-v2`（`AGENT_ARTIFACT_SESSION_CAPABILITY`）。

**密钥来源**：用 CLI 已有的 `access.key`。dataKey 模式：新建时随机 DEK，用内容公钥包裹；更新时要解开已有 DEK——实现第一项核实「dataKey 凭据能否解开同账号其他机器创建的 DEK」；不能时，退路是 v2 限定 agent 只更新本机创建的产物（本机缓存 DEK，路径 `$HAPPY_HOME_DIR/artifacts/keys.json`，0600），其余情况新建一个产物并在回执里说明。legacy 模式按 `localHappyAgentAuth.ts` 从 secret 派生内容密钥对。不新增服务端明文写入口。

**团队 scope**：团队 worker 允许 publish/get；`list` 强制 `session_only`；没有删除入口（CLI 无 `delete`，server 的删除路由是 humanOnly）。产物写入登录账号，卡片在 worker 会话里。

**内置 skill**：`skill/content.ts` 新增 area `artifacts`（嵌入 CLI 帮助），工具清单加三个工具。要点：交付给人看、要离开本机也能看或要分享的页面用 `artifact_publish`，只是让用户看一眼本机文件用 `open_preview`；迭代同一产物传 `artifact_id`；页面自包含（内联或白名单 CDN，不能 fetch、不能存储，≤ 6 MB，手机宽度可用）；不要写入密钥、内网地址、个人信息；只有用户能建公开链接，agent 不要声称已分享。`agentGuidance.ts` 同步一句。

### 4. 在哪看（D4）

- **聊天卡片** `ArtifactToolRow`（参照 `PreviewToolRow`）：`artifact_publish` 完成后用工具结果里的回执（`AgentArtifactPublishReceiptSchema`）渲染：标题 + `v3 · HTML · 47 KB` + 「打开」「分享」。CLI 经 shell 发布时，输出最后一行是 `artifact: <id> v<n>`（`formatAgentArtifactCliReceipt` / `parseAgentArtifactCliReceipt`），Web 对 Bash 工具结果识别这一行出同样卡片（pi/dsh 必需）。
- **查看面板**：桌面在会话右侧面板（与 FilesPanel 同一槽位）；顶栏：标题、版本下拉（保留的版本）、全屏、分享、复制链接、改标题、删除、来源会话；内容区是沙箱 iframe（§6）。
- **会话「产物」tab**：`GET /v2/artifacts?sessionId=`。
- **全局列表**：侧栏「产物」→ `/artifacts`，按更新时间倒序，显示标题、类型、来源会话、是否已分享、更新时间；标题搜索在客户端解密后本地过滤。
- **手机 390 宽**：点卡片进全屏页 `/artifacts/:id`；顶栏收为标题 + `⋯`；iframe 宽 100%，宿主补 viewport meta；`pointer: coarse` 触控尺寸按 design-language。

### 5. 分享（D5）

- 默认私有：只有账号本人（所有设备）可见。
- 公开链接（人专属：所有 share-link 管理路由用 `humanOnly`，机器/会话 token 一律 403）：
  - URL `/a/<linkId>#<secret>`；secret 32 字节随机，只存 sha256，只在创建时返回一次；公开页读 fragment，以 `x-share-secret` 头请求。
  - 服务器解 DEK、解 body，下发明文；不做密钥遮罩（产物是有意给人看的页面）；面板创建前提示「链接持有者可看到全部内容」。
  - 范围：始终最新（默认）或固定版本；有效期 1/7/30 天/永久，默认 30 天；每产物最多 5 条有效链接。
  - 撤销/过期：每次请求查库；已打开页面每 10 s 请求 `…/status`，404 或 410 时清空 iframe 并提示。链接状态与响应：

    | 情况 | 打开（`GET …/:linkId`） | 轮询（`…/status`） |
    |---|---|---|
    | 有效 | 200 明文 | 200 `{ ok, version }` |
    | 链接未知、secret 错或缺失 | 404 `share_link_not_found` | 404 |
    | 产物已删（链接随产物级联删除） | 404 `share_link_not_found` | 404 |
    | 已撤销 / 已过期 / 固定版本被裁掉 | 410 `share_link_gone` | 410 |
    | 服务器解不开 DEK 或 body | 410 `share_link_gone` | 200（轮询不解密） |
  - 响应头同 `/s/`：noindex、no-referrer、no-store；按 IP 两档限流；匿名打开审计（ipHash + bot，10 分钟去重，90 天保留）。
  - 设置「已分享」页加一组产物链接（`GET /v2/artifact-share-links`）。

### 6. 安全隔离（D6）

- **渲染**：所有类型进同一个沙箱 frame。HTML 原样；Markdown 由宿主先渲染成 HTML（聊天同款引擎，禁原始 HTML）；SVG/图片包成 `<img src="data:…">`（SVG 不内联，防脚本）。
- **origin**：新增 `/artifact-frame.html`（与 `html-preview.html` 同机制：独立 CSP 头，sandbox 无 `allow-same-origin` → 不透明 origin，postMessage 收内容）。不复用 html-preview：那个给本机文件、用户自己看，可以宽；产物会经公开链接给陌生人看，要窄。
- **CSP**：
  `sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' <CDN>; style-src 'unsafe-inline' <CDN> fonts.googleapis.com; font-src data: fonts.gstatic.com <CDN>; img-src data: blob: https:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`
  - CDN 白名单 `cdnjs.cloudflare.com`、`cdn.jsdelivr.net`、`unpkg.com`、`esm.sh`（运营方可用 env 增删）。
  - `connect-src 'none'`、`form-action 'none'`：页面不能 fetch/XHR/WebSocket/提交表单外传；`img-src https:` 仍可做像素信标，接受并在公开页说明。
  - 不给 `allow-top-navigation`、`allow-same-origin`、`allow-popups-to-escape-sandbox`。
- **钓鱼提示**：iframe 外始终有宿主顶栏；公开页顶栏固定写「这是用户分享的内容，不是 Very Happy 官方页面；不要在里面输入密码」，并显示分享者显示名。
- postMessage 宿主只接受 `{type:'vh-artifact-ready'}` / `{type:'vh-artifact-resize', height}`，其余忽略。

### 7. 交互和数据（D7）

页内 JS 可运行，但不提供持久化 API、不提供回传 agent 的通道；`connect-src 'none'` 保证页面自己也找不到服务器。以后再议：独立子域上的「每查看者本地状态」；只对 owner、需显式确认的「把表单结果发回会话」。

### 8. 配额与清理（D8）

- v2 独立资源 `agent_artifact`：1000 个 / 256 MB（历史版本、header、DEK 全计入），写入 120/min；env 见 `AGENT_ARTIFACT_QUOTA`。不读不写 v1 的计数。
- 超限：CLI/工具把 413/429 翻译成可行动提示（「产物空间已满（256 MB），在 /artifacts 删除旧产物」）。
- 会话归档不动产物；会话删除 → `AgentArtifact.sessionId` 由外键 SetNull 置空，产物仍在全局列表。
- 删除产物：级联删除版本、链接和打开记录；链接行已不存在，已打开的公开页下次轮询得到 404 `share_link_not_found`（与未知链接不可区分），页面按失效处理。
- 不做自动过期。

## 接口契约

所有 schema、常量、纯函数在 `@slopus/happy-wire`（`agentArtifacts.ts`）。下文名字即 wire 导出名。二进制字段一律标准 base64（同 v1）。时间字段是毫秒时间戳。

### HTTP 路由

除 `/v2/public/*` 外都要登录（`app.authenticate`）；「人」列标 humanOnly 的路由对机器/会话 token 返回 403 `owner_login_required`。

| 方法 路径 | 人 | 请求 | 200 响应 | 错误 |
|---|---|---|---|---|
| `GET /v2/artifacts` | | query `AgentArtifactListQuerySchema`（`sessionId?`、`limit?` 1..200 默认 50、`cursor?`） | `AgentArtifactListResponseSchema`：`{ items: AgentArtifactSummary[], nextCursor }`，按 `updatedAt desc` | 400 |
| `POST /v2/artifacts` | | `AgentArtifactCreateRequestSchema`：`{ id, sessionId?, dataEncryptionKey, header, kind, sizeBytes, body }` | `AgentArtifactWriteResponseSchema`：`{ artifact, version, created, prunedVersions: [] }`。同账号同 id 重放 → `created:false`，不写 | 400 `invalid`；409 `id_conflict`；413 `too_large` / `bytes_quota`；429 `count_quota` / `rate_quota` |
| `GET /v2/artifacts/:id` | | — | `AgentArtifactSummary` | 404 `not_found` |
| `PATCH /v2/artifacts/:id` | | `AgentArtifactHeaderUpdateRequestSchema`：`{ header, expectedHeaderVersion }`（改标题） | `AgentArtifactSummary`（`headerVersion+1`） | 404；409 `header_version_mismatch` + `currentHeaderVersion`；413/429 |
| `DELETE /v2/artifacts/:id` | ✓ | — | `{ ok: true }`（只在 Web 上删；agent 不能删，D3） | 403；404 |
| `POST /v2/artifacts/:id/versions` | | `AgentArtifactPublishRequestSchema`：`{ expectedVersion, sessionId?, kind, sizeBytes, body, header?, expectedHeaderVersion? }` | `AgentArtifactWriteResponseSchema`（`version.version = expectedVersion+1`，`prunedVersions` 为本次裁掉的版本号） | 404；409 `version_mismatch` + `currentVersion` / `header_version_mismatch`；413/429 |
| `GET /v2/artifacts/:id/versions` | | — | `AgentArtifactVersionListResponseSchema`：保留的版本，新到旧，不含 body | 404 |
| `GET /v2/artifacts/:id/versions/:version` | | — | `AgentArtifactVersionSchema`（含 body） | 404 `not_found` / `version_not_found` |
| `POST /v2/artifacts/:id/share-links` | ✓ | `AgentArtifactShareLinkCreateRequestSchema`：`{ pinnedVersion?: number\|null, expiresInDays?: 1\|7\|30\|null }`（缺省 30 天、始终最新） | `AgentArtifactShareLinkCreateResponseSchema`：`{ link, secret, path }`，`path = agentArtifactSharePath(id, secret)` | 403；404；404 `version_not_found`；409 `share_link_limit` |
| `GET /v2/artifacts/:id/share-links` | ✓ | — | `{ items: AgentArtifactShareLinkView[] }`（含已撤销/已过期） | 403；404 |
| `DELETE /v2/artifacts/:id/share-links/:linkId` | ✓ | — | `{ ok: true }`（撤销，写 `revokedAt`） | 403；404 `share_link_not_found` |
| `GET /v2/artifact-share-links` | ✓ | — | `{ items: AgentArtifactShareLinkView[] }`（账号全部有效链接，设置「已分享」用） | 403 |
| `GET /v2/public/artifact-links/:linkId` | 匿名 | 头 `x-share-secret` | `AgentArtifactPublicViewSchema`：`{ title, kind, version, sizeBytes, encoding, mime, content, sharedBy, updatedAt }` | 404 `share_link_not_found`（未知、secret 错或产物已删，不区分）；410 `share_link_gone`（撤销、过期、固定版本被裁、DEK 或 body 解不开）；429 |
| `GET /v2/public/artifact-links/:linkId/status` | 匿名 | 头 `x-share-secret` | `{ ok: true, version }` | 404（同上，含产物已删）；410（撤销、过期、固定版本被裁） |

错误体 `AgentArtifactErrorBodySchema`：`{ error: <code>, currentVersion?, currentHeaderVersion? }`。

**错误码**（`AGENT_ARTIFACT_ERRORS` / `AGENT_ARTIFACT_ERROR_STATUS`；全部 `agent_artifact_` 前缀，和 v1 不重名）：

| 码 | HTTP | 含义 |
|---|---|---|
| `agent_artifact_invalid` | 400 | 请求体不合法、kind 与 body 不符、解码后超长 |
| `agent_artifact_not_found` | 404 | 本账号没有该产物 |
| `agent_artifact_version_not_found` | 404 | 版本不存在或已被裁掉 |
| `agent_artifact_id_conflict` | 409 | id 属于别的账号 |
| `agent_artifact_version_mismatch` | 409 | `expectedVersion` 过期；带 `currentVersion` |
| `agent_artifact_header_version_mismatch` | 409 | `expectedHeaderVersion` 过期；带 `currentHeaderVersion` |
| `agent_artifact_too_large` | 413 | 单个 body bundle > 8 MB |
| `agent_artifact_bytes_quota_exceeded` | 413 | 账号字节配额（`AccountResourceLimitError('agent_artifact','bytes')`） |
| `agent_artifact_count_quota_exceeded` | 429 | 账号个数配额 |
| `agent_artifact_rate_quota_exceeded` | 429 | 写入限频 |
| `agent_artifact_share_link_limit` | 409 | 已有 5 条有效链接 |
| `agent_artifact_share_link_not_found` | 404 | 链接未知、secret 错，或产物已删（链接随产物级联删除） |
| `agent_artifact_share_link_gone` | 410 | 已撤销、已过期、固定的版本已被裁掉，或服务器解不开 DEK / body |
| `owner_login_required` | 403 | 机器/会话 token 调人专属路由（沿用现有守卫） |

### socket 事件

不新增客户端→服务器的 socket 事件（v2 只走 HTTP 写）。服务器→客户端走现有的持久化 `update` 通道（带账号 update seq），新 body 类型（`AgentArtifactUpdateBodySchema`）：

| `t` | 何时发 | body |
|---|---|---|
| `agent-artifact` | 创建、发布新版本、改标题 | `{ artifact: AgentArtifactSummary, version?: AgentArtifactVersionMeta }`（发布时带 `version`） |
| `agent-artifact-delete` | 删除 | `{ artifactId }` |
| `agent-artifact-share-link` | 建、撤销链接 | `{ link: AgentArtifactShareLinkView }` |

旧 Web 解析 `ApiUpdateSchema` 失败，打日志后丢弃（`sync.ts:3675-3680`），状态不受影响。新 Web 在 `ApiUpdateContainerSchema` 之前用 `parseAgentArtifactUpdate(body)` 宽松处理（同插件 update 的做法），不往 `ApiUpdateSchema` 里加成员（那三条 v1 schema 在守卫里）。

### MCP 工具

`AGENT_ARTIFACT_TOOL_NAMES = ['artifact_publish', 'artifact_get', 'artifact_list']`，入参 `AGENT_ARTIFACT_TOOL_SCHEMAS[name].inputSchema`（raw zod shape）。工具结果：`content` 一段给模型读的短文本 + `structuredContent` 回执。

| 工具 | 入参 | 回执（`structuredContent`） | 给模型的文本 |
|---|---|---|---|
| `artifact_publish` | `path`（相对会话 cwd）、`title?`（缺省用文件名；更新时缺省保留原标题）、`artifact_id?`（给了就出新版本）、`kind?` | `AgentArtifactPublishReceiptSchema`：`{ artifactId, version, title, kind, sizeBytes, url, created, prunedVersions }`，`url = agentArtifactWebPath(id)` | `Published "<title>" v<n> (<kind>, <size>). Artifact id <id>. Only the user can share it.` |
| `artifact_get` | `artifact_id`、`version?` | `AgentArtifactGetReceiptSchema`：`{ artifactId, version, latestVersion, title, kind, sizeBytes, encoding, content, truncated }`；content 截到 64 KB | 标题、版本和内容；截断时提示用 CLI 导出 |
| `artifact_list` | `session_only?`（默认 true；团队 worker 强制 true） | `AgentArtifactListReceiptSchema`：`{ items: [{ artifactId, title, kind, latestVersion, sessionId, updatedAt }] }`，最多 50 条 | 每条一行 |

错误：工具返回 `isError: true` 和一句可行动的话（码 → 文案在 CLI 里统一翻译）。

### CLI 命令

```
very-happy artifact publish <file> [--title <t>] [--id <artifactId>] [--kind html|markdown|svg|image] [--json]
very-happy artifact get <id> [--version <n>] [--out <file>] [--json]
very-happy artifact list [--session | --all] [--json]
very-happy artifact versions <id> [--json]
```

- 在会话内运行时从 `HAPPY_SESSION_ID` 取会话关联；`list` 缺省 `--session`（在会话内）/ `--all`（会话外）。
- `publish` 的最后一行固定 `artifact: <id> v<n>`（`formatAgentArtifactCliReceipt`），`--json` 时输出 publish 回执 JSON（最后一行仍是 receipt 行）。
- `get --out` 写完整内容（图片写原始字节）；不带 `--out` 打印文本，图片拒绝。
- 没有 `delete` 命令：删除只在 Web 上做（`DELETE /v2/artifacts/:id` 是 humanOnly，机器/会话 token 403 `owner_login_required`）。
- 退出码：0 成功；1 参数或文件错误；2 服务器错误（打印错误码）；3 版本冲突重试后仍失败。

## 兼容矩阵与发布顺序

| 组合 | 结果 |
|---|---|
| 新 server + 旧 Web | v1 不变；`agent-artifact*` update 被旧 Web 丢弃；看不到产物页 |
| 新 server + 旧客户端（用 v1 的那个功能） | v1 逐字节不变，行为不变；v2 计数独立，不挤占它的额度 |
| 新 server + 旧 CLI | 没有工具和命令，什么都不变 |
| 旧 server + 新 Web | `/v2/artifacts` 404 → 隐藏「产物」入口和会话 tab（按 404 判断不支持） |
| 旧 server + 新 CLI | 工具调用得到 404 → 回执文案「这个 Very Happy 服务器还不支持产物」，不重试、不回退到 v1 |
| 新 CLI 在旧会话进程 | 会话重启前工具不出现；CLI 命令可用 |

发布顺序：wire（B-994a）→ server + Web 同镜像（B-994b/d，含迁移，需 `VH_RELEASE_MIGRATIONS_REVIEWED`）→ CLI 发版（B-994c，工具与 skill）→ docs/官网/更新说明（B-994e，随 CLI）。CLI 先于 server 上线也安全（见上表）。

回滚：server/Web 切回上一镜像；新表对旧代码不可见，不跑 down migration；回滚期间公开链接 404（安全方向），v1 不受影响。

## 风险

1. **产物成为钓鱼载体**：不透明 origin + 禁顶层导航 + 宿主固定顶栏 + noindex + 可撤销 + 打开审计；以后可迁到独立子域。
2. **agent 把密钥写进产物再被公开**：建链接时明示；skill 写明不要写入；不做遮罩。
3. **CDN 白名单被滥用**：`connect-src 'none'`，恶意包也无法外传。接受。
4. **历史版本撑爆配额**：20 版上限 + 计入字节配额 + 超限可行动提示。
5. **dataKey 凭据解不开其他机器创建的 DEK**：B-994c 第一项核实，退路见 §3。
6. **团队 worker 发布到 Owner 账号**：允许 publish/get，禁 delete，list 限本会话。

## 验收标准

- [ ] Claude、Codex、pi、dsh 四种会话各发布一个 HTML 产物，聊天里出卡片，点开可见；再发布得到 v2，版本下拉可切回 v1；第 21 版写入后 v1 被裁。
- [ ] 手机 390×844 coarse：卡片 → 全屏页，无横向滚动，顶栏可点。
- [ ] 产物页内 `fetch`、`document.cookie`、`localStorage`、`parent.document`、`top.location=` 全部失败（自动化断言）；白名单 CDN 可加载、非白名单被拦。
- [ ] 公开链接：匿名可见；撤销后已打开页 ≤ 10 s 清空；过期 410；错 secret 404；机器 token 建链接 403。
- [ ] v1：守卫测试通过；用 dev 假数据跑 v1 路由的现有测试全绿；v1 行不出现在 `/artifacts`。
- [ ] 配额：v2 超限时 CLI 给可行动提示；v2 写满不影响 v1 写入。
- [ ] server、CLI、Web 各自用 `AGENT_ARTIFACT_TEST_VECTORS` 解开向量。
- [ ] 文档、内置 skill、官网功能页、`CHANGELOG_RELEASES` 同步。

## 留真机验证项

- iOS Safari / Android Chrome 上沙箱 iframe 的滚动、缩放与键盘。
- 钓鱼提示顶栏在聊天软件内置浏览器里的可见性。

## 实施拆分

依赖：B-994a 先合（其余引用 wire）；B-994b/c/d 之后并行；B-994e 随最后一个合。文件边界之外的改动先找 Lead。

| PR | 内容 | 文件边界 | QA | 迁移 | CLI 发版 |
|---|---|---|---|---|---|
| **B-994a** wire + spec（本 PR） | v2 zod schema、错误码、socket update body、MCP 工具 schema 与回执、kind 推断、版本裁剪、CLI 回执行、加密 layout 与向量；v1 守卫测试；本 spec | `packages/happy-wire/src/agentArtifacts*.ts`、`agentArtifactTestVectors.ts`、`index.ts` 导出；`specs/2026-11-artifacts-v2.md` | L1 | 否 | 否 |
| **B-994b** server | 迁移（四张表）；`AccountResource` 加 `agent_artifact`；`/v2/artifacts*` 全部路由（乐观锁、裁剪、配额、限频、幂等创建）；share-link（humanOnly、IP 限流、404/410、打开审计、status 轮询、90 天清理）；公开路由解密下发；`/artifact-frame.html` 独立 CSP；update 事件；向量解密测试；Fastify inject 走真实路由的测试 | 新建 `sources/app/agentArtifacts/**`、`sources/app/api/routes/agentArtifact*Routes.ts`；`prisma/schema.prisma` 只追加新 model 与 `Account`/`Session` 的反向关系；新迁移目录；`resourceLimits.ts` 的 union；`securityHeaders.ts` 追加 frame 规则；`api.ts` 注册路由；`eventRouter.ts` 只在 union 末尾追加类型。**不碰** 不变清单里的任何文件/代码块 | L2 | **是** | 否 |
| **B-994c** CLI | `src/artifacts/` 核心（加解密、乐观锁重试、DEK 来源核实与退路）；MCP 三工具注入四种 harness（happy server、Codex bridge、ACP、终端工具面）+ 主 agent 工具策略/schema 快照；`artifact-v2` capability；`very-happy artifact` 命令与帮助；团队 scope 守卫；内置 skill `artifacts` area 与工具清单、`agentGuidance.ts`；向量解密测试 | 新建 `src/artifacts/**`、`src/commands/artifact.ts`；`startHappyServer.ts`、`codex/happyMcpStdioBridge.ts`、`commands/mcpToolSurface.ts`、`commands/mcp.ts`、`main.ts`（分支 + 帮助）、`assistant/mainAgentToolPolicy.ts`、`skill/content.ts`、`agentGuidance.ts` | L2 | 否 | **是** |
| **B-994d** Web | v2 store 与 API（新文件，`parseAgentArtifactUpdate` 在 `ApiUpdateContainerSchema` 之前接入）；`ArtifactToolRow`（MCP 回执与 shell receipt 两种来源）；右侧面板 / 手机全屏页、版本下拉、改标题、删除；会话「产物」tab；侧栏 + `/artifacts`；分享面板 + 设置「已分享」；公开页 `/a/:linkId`（轮询撤销、钓鱼顶栏）；`public/artifact-frame.html`；沙箱逃逸自动化断言；向量解密测试；真浏览器桌面 + 390 coarse | 新建 `src/sync/agentArtifacts*.ts`、`src/screens/artifacts/**`、`src/screens/public/artifact*`、`public/artifact-frame.html`；`sync.ts` 只在 `handleUpdate` 开头加一行宽松分发；路由表、侧栏、会话面板 tab、设置「已分享」、i18n。**不碰** `storage.artifacts`、`artifactTypes.ts`、`apiArtifacts.ts`、`artifactEncryption.ts` 和 sync 里的 v1 方法 | L2 | 否 | 否 |
| **B-994e** docs + 官网 + 更新说明 | `docs/artifacts.md`（新）、`docs/encryption.md` 补产物 DEK、`docs/api.md` 新路由、README 中英；官网功能页与截图；`CHANGELOG_RELEASES` web/CLI 条目（key 向 Lead 要） | `docs/**`、`README*`、官网目录、`changelogRelease.ts` 与 text keys | L0 | 否 | 随 B-994c |

合计约 36–52 h；b/c/d 三线并行，日历时间约 2–3 天，外加全量 QA（L2）。

## 与先前草案相比的改动

1. D2：不再复用 `Artifact` 表、不加 `ArtifactVersion` / `Artifact.sessionId`；改为四张新表和 `/v2/artifacts`，每次发布都留一版（去掉 `snapshot` 开关）。
2. 兼容（原 §2）：去掉「上游 header 回写丢 `kind`」「无 kind 当 markdown」「`decryptHeader` 改全量」等 v1 兼容设计；v1 旧行不迁移、不展示。
3. D3：工具和 CLI 改调 `/v2`；回执、错误码、退出码写进契约。
4. D5：share-link 表指向 `AgentArtifact`，路由改 `/v2/...`，人专属用 `humanOnly`。
5. D8：配额从「沿用 v1 账号配额」改为独立的 `agent_artifact` 资源，不占 v1 额度。
6. 新增：不变清单 + 守卫测试、接口契约、加密向量、文件边界。
