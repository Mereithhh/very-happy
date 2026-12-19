# 永不自动更新 / 归档（机器级 + 会话级）

> 状态：Final ｜ 日期：2026-12-19 ｜ 关联 backlog：B-1092 ｜ 代码：`packages/happy-cli/src/api/apiMachine.ts`、`daemon/run.ts`、`hibernation/hibernationPolicy.ts`、`hibernation/daemonHibernation.ts`、`update/autoRestartPolicy.ts`、`daemon/autoRestart.ts`、`sessions/sessionOps.ts`、`packages/happy-web-v2/src/app/machineAutoUpdate.ts`、`screens/machine/MachineCliAutoUpdateGroup.tsx`、`screens/machine/MachineManualModeGroup.tsx`、`screens/session/ChatHeader.tsx`、`screens/sessions/Sidebar.tsx`、`app/staleSessionsBatch.ts`

## 问题

1. **机器级**：机器页已有「空闲休眠」「会话自动更新」「自动更新 agent」开关，但「CLI 自动更新（`cliAutoUpdate`）」仅为只读角标、无 Web RPC 与切换控件（必须上机执行 `very-happy settings set cliAutoUpdate off`）；且要让一台敏感机器完全停止自动更新与休眠，需要逐项翻找。
2. **会话级**：现有的「保持唤醒（`keepAwake`）」仅覆盖 Claude/Codex 会话，且只拦截空闲休眠，不拦截 CLI/agent 升级后的自动原地重启，也未向外部归档脚本暴露保护标记。

## 数据模型与协议

### 1. 机器级：`cli-auto-update-set` RPC + `daemonState.cliAutoUpdate`
- 复用本地配置键 `settings.cliAutoUpdate`（`'idle' | 'off'`），与 `very-happy settings set cliAutoUpdate` 同源。
- 新增机器 RPC `cli-auto-update-set`：入参 `{ enabled: boolean }`，返回 `{ cliAutoUpdate: { enabled } }` 或 `{ error }`；按既定防假 ack 规则，Web 将任意 `{ error }` 判为失败。
- daemon 在连接快照与每次变更时发布 `daemonState.cliAutoUpdate = { enabled, rpcAvailable: true, detectedAt }`；Web 按 `rpcAvailable === true && detectedAt >= startedAt` 判能力（旧 daemon 不渲染失效开关）。
- 变更时同步触发 `updateController.tick()`，让 `cliUpdate.autoUpdateEnabled` 与状态立即刷新；通过 `very-happy settings set cliAutoUpdate` 修改时同步发布到 `daemonState.cliAutoUpdate`。
- Web 机器页新增：
  - `MachineCliAutoUpdateGroup`（开启 — 空闲时自动更新 / 关闭 — 永不自动更新）。
  - `MachineManualModeGroup`：汇总本机已声明的自动化开关（CLI 自动更新、会话自动更新、自动更新 agent、空闲休眠），提供一键「全部关闭（永不自动更新与休眠）」动作；逐项开关仍留在同页，随时可核对来源与单独恢复。

### 2. 会话级：`metadata.noAutoUpdateOrArchive`
- 加密会话 metadata 新增布尔字段 `noAutoUpdateOrArchive?: boolean`（Web `MetadataSchema` 用 `z.boolean().optional().catch(undefined)`，无 `.default()`）。关闭时写显式 `false`（不删键），与 `keepAwake` 保持同一 latch 语义，防止旧 Web 写入 metadata 时剥掉保护。
- daemon 在 `PersistedSession.noAutoUpdateOrArchive` 持久化 latch，并在 `/session-hibernate-check` 往返中同步与自愈（`Claude`、`Codex`、`ACP` 全部接入）。
- **执法范围**：
  1. **空闲休眠**：`evaluateWrapperIdle` / `decideDaemonHibernation` 见 `noAutoUpdateOrArchive === true` 拒绝（原因 `'protected'`）。
  2. **自动重启更新**：`decideAutoRestart` 见 `noAutoUpdateOrArchive === true` 拒绝（原因 `'no-auto-update'`，归类 `MANUAL_REASONS`，`state: 'manual'`，不发 stuck 推送）；`createAutoRestart.run` 停进程前再次检查 latch。Web `useRestartBannerMode` 给出明确文案；`staleSessionsBatch`（机器页与跨机「升级旧版会话…」）将受保护会话标为 `skip: 'protected'`，批量重启不触碰；用户在单会话横幅里主动点「重启」仍可执行。
  3. **自动归档（外部归档器 / 脚本）**：`very-happy sessions list --json`、`sessions list --all --json`、`sessions read --json` 与跨机代理 `remoteSessionOps` 在 `SessionSummary` 中透出 `noAutoUpdateOrArchive: true`（仅开启时出现）。外部归档器（如私有 `session-harvest-sweep`）见此字段一律跳过。用户本人手动点「归档」仍照常可用。
- **Web UI 入口**：所有非共享、未归档的自有会话（不限 agent 类型），在会话顶栏 `⋯` 与侧栏行 `⋯`/右键菜单提供勾选开关「永不自动更新/归档」；开启后顶栏状态区展示只读锁定角标，「会话信息」同步列出当前保护状态。

## 兼容矩阵

| 组合 | 结果 |
| --- | --- |
| 新 Web + 新 CLI/daemon | 机器级 CLI 自动更新开关、一键全部关闭与会话级锁定全部生效 |
| 新 Web + 旧 CLI/daemon | 机器页不展示 `cliAutoUpdate` 写开关（旧只读角标仍在）；一键关闭只对旧 daemon 已声明的能力生效；会话级可写 `metadata.noAutoUpdateOrArchive`，Web 批量重启立即跳过，旧 wrapper 升级后生效 |
| 旧 Web + 新 CLI/daemon | daemon 侧 latch 守住已开启的 `noAutoUpdateOrArchive`，旧 Web 改标题/标签不会解除保护 |

## 不做

- 不在 server 侧增新表或迁移（metadata 加密存既有列，机器配置存既有 `settings.json` 与 `daemonState`）。
- 不阻止用户本人手动点「立即更新」「重启会话」或「归档」。
