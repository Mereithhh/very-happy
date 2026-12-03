# 手动会话名锁（manual title lock）——用户手改的标题不被 agent 自动改名覆盖

> 状态：Final ｜ 日期：2026-12-03 ｜ 关联 backlog：B-1022 ｜ 代码：`packages/happy-cli/src/api/titleLock.ts`、`api/apiSession.ts`（`applyAgentTitle`）、`claude/utils/startHappyServer.ts`（`change_title`）、`packages/happy-web-v2/src/sync/sessionTitle.ts`

## 问题

用户反馈：手动修改的会话名也会被 LLM 改掉；临时插一个任务后 agent 调 `change_title` 把标题改成临时任务，回到主线时标题已对不上。

## 数据模型

`metadata.summary = { text, updatedAt, source? }`。`source === 'user'` 表示用户在 Web 上手动命名（锁定）；缺省 = agent / 自动标题 / 导入标题（不锁）。
- Web `MetadataSchema` 用 `z.string().optional()`，读取只认白名单 `=== 'user'`；未来新值不会让整份 metadata 解析失败。无 `.default()`（铁律 1）。
- CLI `Metadata` 是 TS 类型，解密不过 zod，未知字段原样保留。happy-wire 不定义 summary。

## 写入规则

| 写入方 | 行为 |
| --- | --- |
| Web 重命名（Sidebar / ChatHeader / TaskBoard / 命令面板）非空标题 | 写 `source: 'user'`（锁） |
| Web 清空标题 | 删除 summary → 解锁，自动标题可再生效 |
| Web 只改 tags / 标完成 | summary 原样保留（锁不变） |
| Web 历史导入补标题（`ImportHistoryModal.ensureTitle`） | 不带 source（不是用户输入的） |
| CLI agent 标题（`change_title`、titleGenerator、Claude transcript `summary` 行） | 全部经 `ApiSessionClient.applyAgentTitle`：已锁则不写、记 debug；写入回调内再查一次（version-mismatch rebase 重放时，期间落地的手改仍胜出） |
| CLI 创建时的导入标题（runClaude / runCodex importTitle） | 新会话初始值，不涉及锁 |

`change_title` 被拒时返回 `isError: false` 的文本：`Title not changed: the user set this title by hand ("<title>"); keep it and do not call change_title again …`，避免模型反复重试。Codex/Gemini 的 stdio bridge 透传同一 HTTP MCP，pi 走 tools/list 调同一工具，行为一致。

服务端看不到明文 metadata（客户端加密），无法执法；执法只在 CLI 写入方 + Web 写锁。

## 兼容矩阵

| 组合 | 结果 |
| --- | --- |
| 新 Web + 新 CLI wrapper | 锁生效 |
| 新 Web + 旧 CLI wrapper（含已在跑、未重启的 wrapper） | 旧 wrapper 不认 source，照旧覆盖（覆盖时写 `{text, updatedAt}`，同时去掉锁）。会话在新 CLI 上重启/新建后生效 |
| 旧 Web 标签页 + 新 CLI | 旧 Web 的 zod 会剥掉 `summary.source`，任何一次 metadata 回写（改 tags、标完成、重命名）都会丢锁；之后 agent 可再改名。旧 Web 手动重命名本身也不加锁 |
| 旧 Web + 旧 CLI | 与改前一致 |

发布顺序无硬依赖：先 server/Web（镜像）后 CLI。最低生效版本：包含 B-1022 的 CLI 版本，且会话 wrapper 已用该版本启动。

## 不做

- 不在 server 侧校验（加密）。
- 不给锁设过期或「agent 可强制覆盖」开关；用户想恢复自动标题就清空标题。
- 系统提示词不变：被拒的工具结果本身已告诉模型保留标题。
