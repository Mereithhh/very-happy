# 团队换到另一台电脑

> 状态：Final（实现 B-1006）
> 日期：2026-12-01 ｜ 来源：用户反馈「机器挂了之后没办法把团队让另一台机器直接启动」

## 问题（已核实）

Team 固定在创建时的 `machineId`（[agent-teams](2026-09-agent-teams.md)「同账号、同机器」）。机器挂了之后：

1. 其他机器的 daemon 只轮询 `GET /v1/teams/operations?machineId=<自己>`，SQL 按 `AgentTeam.machineId` 过滤，看不到这个团队。
2. `claim/complete/fail-operation` 校验 `action.machineId === team.machineId`，否则 `machine_mismatch`。
3. 没有任何 action 能改 `machineId`；`revive-lead`/`retry-operation`/`restore` 都在原机器上执行。
4. 已归档团队的 `restore` 要等成员 stop 操作完成（`restore_cleanup_pending`），而 stop 只能由挂掉的机器执行，永远卡住。

## 方案：owner action `move-machine`

`{ type: 'move-machine', machineId, directory? }`，只有登录网页的本人能做（不在 `machineMayAct` 白名单，machine token 被 owner guard 拒绝）。服务端校验目标机器属于本账号（`machine_not_found`）、不是当前机器（`same_machine`）、`directory` 是绝对路径或 `~/`（`directory_not_absolute`）。同一事务：

- `team.machineId` 和 `AgentTeam.machineId` 列一起改（daemon 轮询与 schedule tick 按列选），定时安排的 `machineId` 跟着改；`machineMoves` 记 from/to/at/relaunched（最多 8 条）。
- 旧机器上所有未完成的操作（pending/claimed/unknown/failed）标 `completed` + `manualResolution`（「换机器，没在旧机器完成」）；未完成的清理视为 done。旧 daemon 恢复后也看不到这个团队，晚到的 complete 被 `machine_mismatch` 拒绝。
- 每个成员：释放会话（进 `previousSessionIds`），`generation++` 让旧机器上的 scope 凭据立即 `stale_agent`；清空成员和团队默认账号（账号按机器区分）；有会话历史的标 `machineMovedAt`。
- 有未完成任务（queued/running/submitted）的成员在新机器上重新 spawn：running/queued 任务旧 attempt 置 superseded、新建 attempt；submitted 保留结果等验收，启动后绑定不停（与 restore 相同）。负责人没有自己的任务但还有派出去没收尾的任务时，按「接回负责人」建一个根任务。启动 prompt 前缀 `teamMoveFreshNote`：说明换了电脑、旧对话和未推送改动在旧电脑。
- 仓库路径：团队仓库（负责人的 → `creationLaunch.directory` → 任一成员的；worktree 路径按 spawn 记录回溯到源仓库）映射到 `directory`（缺省同路径）；派到其他仓库的成员保持原路径。结果写到 `bot.repository`，之后的派发/接回都从它创建 worktree。
- 已归档团队：只改机器、不启动；之后「恢复团队」在新机器上启动，因 `machineMovedAt` 不续旧会话，`restoreFallback = 'moved: …'`。

不做：自动检测机器挂了并迁移；把旧对话 transcript 搬到新机器继续（transcript 在旧机器本地）；同步未推送的代码。

## Web

团队页：执行电脑离线时显示「执行电脑离线」卡片和「换到另一台电脑」按钮；⋯ 菜单随时可打开同一对话框。对话框只列本账号其他在线且 `teamLaunchVersion === 1` 的电脑，仓库默认团队仓库路径，可用文件浏览选目录，列出后果（多少成员重启、旧对话留在旧电脑、账号回默认；当前电脑在线时额外警告）。

## 兼容与发布

| | 旧 server | 新 server |
|---|---|---|
| 旧 Web | — | 没入口，行为不变 |
| 新 Web | 发 `move-machine` 得 `invalid action`，显示错误码 | 生效 |
| 旧 daemon（≥ teamLaunchVersion 1） | — | 新机器按普通 spawn 执行；`machineMove` 字段被忽略不影响 |

wire 只加可选字段/新 action。只需发 server/Web 镜像，CLI 不用升级。

## 验证

- `reducer.moveMachine.spec.ts`：修复前 B 认领得 `machine_mismatch`；搬迁后新机器能认领/完成、旧凭据/旧 claim 被拒、仓库映射、接入式负责人、归档后恢复、拒绝条件。
- `store.pglite.integration.spec.ts`：真实库里列与轮询切换、外账号机器拒绝。
- Web `teamMove.test.tsx`。
- 本地 e2e（隔离 server + 两个隔离 daemon，同账号）：A 上启动负责人+成员 → 停 A → move 到 B（另一个 clone）→ B 的 daemon 在 B 的 worktree 里启动两个新会话、任务 running；A 重新上线后团队不变。浏览器（390 coarse / 1280 暗色）走离线卡片 → 对话框 → 提交，目标机器实际启动负责人，无横向溢出、无页面错误。
