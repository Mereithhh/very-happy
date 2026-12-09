# SessionMessage 分块压缩存储（Phase 1）

> 状态：Shipped (`38e4588c`, PR #1088/#1089/#1091)
> 日期：2026-12-09 ｜ 关联 backlog：B-1032 ｜ 出处/前身：2026-12-09 生产账号撞 4 GiB `MAX_MESSAGE_BYTES_PER_ACCOUNT` 413 事故

## 背景

2026-12-09 生产环境单账号历史消息字节数（`Account.messageBytes`）触及 `MAX_MESSAGE_BYTES_PER_ACCOUNT=4 GiB`，导致该账号所有写消息请求返回 HTTP 413（`message_bytes_quota_exceeded`）。核查 RDS `vh-pg` 实况：全站 140 个账号、约 1,003 万条 `SessionMessage`，逻辑密文约 21 GB，占整库 27 GB / 28 GB（96%）。

根本原因是沿用了上游端到端加密的单条密文落库形态：
1. 客户端将每条 JSON 事件未经压缩直接 AES-256-GCM 加密，再做 Base64 编码（膨胀 +33%），包成 JSONB `{"t":"encrypted","c":"..."}` 存入 PostgreSQL；
2. 高熵密文使 PostgreSQL TOAST 压缩完全失效，100 条连续消息间大量重复的 JSON 键名、路径、tool schema 与代码片段无法跨消息压缩；
3. 归档会话与活跃超长会话的历史前缀永久占用热表行数、B-tree 索引与 `Account.messageBytes` 配额。

在同一 1,506 条真实生产会话上的实测压缩率：
- 现状（JSONB + Base64 + 未压缩密文）：`2,317,552 B`（100%）
- 单条加密前 deflate + Base64：`1,248,276 B`（53.9%，省 46.1%）
- 单条 deflate + `bytea`：`934,699 B`（40.3%，省 59.7%）
- **100 条分块 deflate-raw + AES-256-GCM `bytea`：`435,021 B`（18.8%，省 81.2%，5.3× 压缩）**，同时行数与索引条目缩减 ~100 倍。

## 目标

1. 引入纯服务端表 `SessionMessageChunk` 与 `Session.compactedUpToSeq`，将不可变历史消息按 100 条分块做 deflate-raw 压缩 + AES-256-GCM 加密后以原始 `bytea` 落盘，并删除对应热表 `SessionMessage` 行。
2. 对 Web V2、所有存量 CLI 版本、会话分享（B-619）、公开分享链接与模型反馈导出 100% 透明兼容，**零协议破坏、无需升级任何客户端**。
3. 热路径（新消息写入、`sync-hello` / `session-subscribe` 最新页、未跨冷区的 `after_seq`/`before_seq` 分页）保持零额外查询。
4. 通过数据库触发器同步维护 `Account.messageCount`（不变）与 `Account.messageBytes`（按压缩后 `octet_length(payload)` 计），压缩完成即自动释放约 80% 单账号存储配额。
5. 提供可干跑、限速、断点续跑的在线压缩运维脚本（`scripts/compact-messages.ts`）与可选环境变量开关的后台定时压缩任务（`VH_MESSAGE_COMPACTION_ENABLED`，默认关闭）。
6. 块表以 `(sessionId, seqFrom..seqTo, payload bytea)` 为单元，为后续 Phase 2/3（冷块迁 S3 对象存储）预留清晰边界。

## 非目标

- 不改动客户端线缆加密格式（`v1` 客户端压缩信封归 Phase 2）。
- 不改动 Fork / Backfill 的复制语义（Copy-on-Write Fork 归 Phase 3）。
- 不引入 S3 / 对象存储依赖或新增 npm 依赖。
- 不改变 `SessionMessage` 写入热路径（`storeSessionMessagesInTx`）的锁顺序、配额校验或 `seq` 分配语义。

## 现状事实（代码已确认）

| 事实 | 位置 |
|---|---|
| `SessionMessage` 在生产代码里 100% append-only：无任何单行 `update`/`delete`，唯一删除为整会话删除 | `packages/happy-server/sources/app/session/sessionDelete.ts:50` |
| 生产库 100% 含消息会话均拥有 `dataEncryptionKey`（服务端可经 `openSessionDataKey` 解开，带 10 分钟缓存） | `packages/happy-server/sources/app/session/sessionShares.ts:138-148` |
| 服务端已有标准 AES-256-GCM `v0` 加解密实现，与 CLI / Web 字节级一致 | `packages/happy-server/sources/app/session/sessionCrypto.ts:81-106` |
| `Account.messageCount` / `messageBytes` 由 PostgreSQL 触发器维护，写入锁顺序为 `Account → Session` | `packages/happy-server/prisma/migrations/20260825001000_install_account_message_counter_trigger/migration.sql:21-55`、`packages/happy-server/sources/app/api/sessionMessageStore.ts:107-120` |
| 全部 `SessionMessage` 读取入口仅 5 处：`v3SessionRoutes`、`sessionRoutes`、`sessionSyncSnapshot`、`shareLinks`、`modelFeedback/sessionTurns` | 各自对应 `packages/happy-server/sources/app/...` |

## 设计

### 1. 数据模型与触发器

- `Session` 表新增非空列：`compactedUpToSeq Int @default(0)`。
  - **核心不变量**：`seq <= compactedUpToSeq` 的消息全部位于 `SessionMessageChunk`（且原 `SessionMessage` 行已删除）；`seq > compactedUpToSeq` 的消息全部位于 `SessionMessage`。冷热区间严格互斥、无重叠。
- 新增表 `SessionMessageChunk`：
  - `id String @id @default(cuid())`
  - `sessionId String`（外键 `Session(id) ON DELETE CASCADE`）
  - `accountId String`（冗余存储所属账号，使触发器无需反查 `Session`，兼容级联删除）
  - `seqFrom Int`、`seqTo Int`、`messageCount Int`
  - `format Int @default(1)`
  - `payload Bytes`（原始 `bytea`，无 Base64 膨胀）
  - `createdAt DateTime @default(now())`
  - 索引：`@@unique([sessionId, seqFrom])`、`@@index([sessionId, seqTo])`、`@@index([accountId])`
- 触发器 `maintain_account_message_chunk_counters`（`AFTER INSERT OR DELETE OR UPDATE OF "payload", "messageCount", "accountId"`）：
  - `INSERT`：`Account.messageCount += NEW.messageCount`，`Account.messageBytes += octet_length(NEW.payload)`；
  - `DELETE`：`Account.messageCount = GREATEST(0, messageCount - OLD.messageCount)`，`Account.messageBytes = GREATEST(0, messageBytes - octet_length(OLD.payload))`；
  - `UPDATE`：先扣旧值再加新值。
- `sessionDelete.ts` 在删除 `Session` 前显式执行 `tx.sessionMessageChunk.deleteMany({ where: { sessionId } })`（与 `sessionMessage.deleteMany` 对称）。

### 2. 分块编解码（纯函数模块 `messageChunkCodec.ts`）

- 二进制格式 `format = 1`：
  - `0x01 || nonce(12B) || AES-256-GCM(deflateRawSync(UTF8(JSON(ChunkMessageRecord[])))) || authTag(16B)`，密钥为会话 DEK。
- 每条 `ChunkMessageRecord` 保真保存：`id`、`seq`、`localId`、`senderAuth`、`createdAt`（ms）、`updatedAt`（ms）、以及解密后的 `body`（若单条历史消息解密失败或为非标准信封，则无损保留 `rawContent`，确保零消息丢失）。
- 读回时：
  - 需要密文的接口（`/v3/.../messages`、`/v1/.../messages`、`sync-hello` / `session-subscribe`）用会话 DEK 通过 `encryptWithDataKey(record.body, dek)` 重封为标准 `v0` `{ t: 'encrypted', c: base64 }`（若有 `rawContent` 则原样返回）；
  - 原本就需要明文的接口（`shareLinks.ts`、`modelFeedback/sessionTurns.ts`）直接读取 `record.body`，省去二次加解密。

### 3. 统一读路径（`sessionMessageRead.ts`）

- **热路径零开销**：
  - `compactedUpToSeq === 0` 时直接走原 `SessionMessage` 查询，不触碰 `SessionMessageChunk`；
  - `/v3` 正向 `after_seq >= compactedUpToSeq` 时不查冷块；
  - `/v3` 反向 `before_seq > compactedUpToSeq` 时先查热表，若热表已满 `limit + 1` 条则不查冷块；仅在翻过热尾边界时按 `seqTo DESC` 查重叠冷块并合并分页；
  - `/v1` 最新 150 条先查热表，不足 150 条且 `compactedUpToSeq > 0` 时从冷块补齐；
  - `sessionSyncSnapshot.ts`（`sync-hello` / `session-subscribe`）在批量 SQL 中带回 `s."compactedUpToSeq"`；热尾足够时完全保持原单语句路径，仅当冷区重叠（如重新打开全量压缩过的归档会话或 `afterSeq < compactedUpToSeq`）时按该批 `head` 上界补齐冷块并按 `seq` 升序合并，不破坏 `head` 快照一致性；
  - `shareLinks.ts` 与 `modelFeedback/sessionTurns.ts` 通过 `readSessionMessagesDecodedBatch` 透明顺序遍历冷块 + 热表。

### 4. 在线压缩器（`sessionMessageCompactor.ts`）与运维脚本

- 参数默认值：
  - `chunkSize = 100`
  - `activeHotTail = 500`（活跃/未归档会话始终保留末尾 500 条热消息，且每次至少满 100 条才打包一块，避免零散小块）
  - `archivedMinAgeMs = 24 * 3600_000`（归档且超过 24 小时无更新的会话允许将热尾压至 0）
- 锁与并发纪律：
  - 解密 + deflate + 重加密全部在**事务外**执行，不持数据库锁；
  - 落盘事务严格遵守全仓锁序 `Account → Session (FOR UPDATE)`，复核 `compactedUpToSeq` 与待删行精确集合后，原子插入 1 条 `SessionMessageChunk` + 删除对应 `SessionMessage` 行 + 推进 `Session.compactedUpToSeq`；
  - 任意时刻中断/并发执行均幂等，无数据丢失或计数漂移。
- 运维脚本：`packages/happy-server/scripts/compact-messages.ts`（默认 `--dry-run`，支持 `--apply`、`--session`、`--account`、`--limit-sessions`、`--limit-chunks`、`--throttle-ms`）。
- 后台定时压缩：`startSessionMessageCompactor()` 挂入 `main.ts`，仅在 `VH_MESSAGE_COMPACTION_ENABLED=true` 时启用，每次限批限速运行并注册 `onShutdown`。

## 兼容矩阵与发布顺序

- **客户端兼容**：100% 向后兼容所有历史 Web V2 与 CLI 版本（API 返回格式、分页语义、`seq`、密文 `v0` 格式均不变）。
- **蓝绿发布顺序**：
  1. 应用本次 migration（仅增列 `compactedUpToSeq DEFAULT 0` + 建新表 `SessionMessageChunk` + 建新表触发器，不锁旧表读写，兼容旧槽 `happy-server`）；
  2. 切换新槽 `happy-server`；
  3. 手动对单个测试会话跑 `compact-messages.ts --session <id> --apply` 验证网页翻页/分享/配额扣减；
  4. 限速批跑存量历史压缩，随后在 `.env` 开启 `VH_MESSAGE_COMPACTION_ENABLED=true` 持续自动压缩。
- **回滚点**：
  - 未执行压缩前：直接切回旧槽即可；
  - 已压缩部分会话后若需回退：提供可逆还原（从 `SessionMessageChunk` 解压回填 `SessionMessage` 并归零 `compactedUpToSeq`），或直接关闭 `VH_MESSAGE_COMPACTION_ENABLED` 停止新增压缩同时保留读路径。

## 风险

1. **大范围删除热行后 PostgreSQL 表膨胀不会立刻缩回操作系统磁盘**：PG `DELETE` 标记死元组供复用，物理文件需 autovacuum / 后续 `pg_repack` 回收，但 `Account.messageBytes` 配额与新写入空间立即释放。缓解：分批限速（默认每块间隔 50ms），让 autovacuum 平稳回收。
2. **老会话重放 `localId` 落入已压缩区间**：活跃会话保留 500 条热尾（远大于正常断线重连重放窗口）；归档会话无活 wrapper。接受该边界。
3. **重加密导致冷块读回时 nonce 与原行不同**：客户端不依赖固定密文字节，只依赖解密后的消息对象与 `id`/`seq`/`localId`。已核对 Web V2 / CLI reducer 均按 `seq`/`id`/`localId` 去重。

## 验收标准

- [x] 纯函数 codec 覆盖正常批量压缩/解压、空/篡改密文拒解、不可解密行 `rawContent` 无损保底。
- [x] PGlite 集成测试覆盖：压缩后 `SessionMessage` 减少、`SessionMessageChunk` 落盘、`Session.compactedUpToSeq` 推进、`Account.messageCount` 精确不变、`Account.messageBytes` 大幅下降。
- [x] PGlite 集成测试覆盖：跨冷热边界的 `/v3` 正向 `after_seq`、反向 `before_seq`、`/v1` 最新页、`sessionSyncSnapshot`（`latest` 与 `increment`）、`shareLinks` 与 `modelFeedback/sessionTurns` 读回结果与压缩前逐条等价。
- [x] PGlite 集成测试覆盖：活跃会话保留 500 条热尾、归档会话压至 0 且删除会话后 `Account.messageCount/messageBytes` 精确归零。
- [x] `packages/happy-server` `tsc --noEmit` 与全量 `vitest run` 全绿；零新增 npm 依赖。

## 留真机验证项

- 上线后对单个真实归档会话运行 `compact-messages.ts --session <id> --apply`，在浏览器向上滚动加载历史消息与打开分享链接确认无异常。
