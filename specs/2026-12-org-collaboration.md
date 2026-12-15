# B-1070 · 组织协作与跨账号执行

状态 Shipped · 2026-12-15 · [c93a76e71](https://github.com/Mereithhh/very-happy/commit/c93a76e71f2d28cd4ca21241690e30b56d9531f4) · [CLI v0.2.270](https://github.com/Mereithhh/very-happy/tree/v0.2.270) · [backlog](../docs/backlog.md)

## 发布验证

[主分支检查](https://github.com/Mereithhh/very-happy/actions/runs/49384132980)和[生产切换](https://github.com/Mereithhh/very-happy/actions/runs/49386638623)通过。已验证迁移、浏览器更新、两台执行机间的只读调用及公开 GitHub PR 查询。跨账号执行使用隔离环境，私库读权限、真人跨机交付和真实外部回调仍需独立试用。

## 修复前基线 9fd1a64d4
- teamStore.completeOrgAgentHandoff 只写交接记录和临时事件，worker.finishDispatch 无文本也报成功。升群直接绑定私人会话，orgStore 的群访问规则会扩大可见范围。
- teamStore.decideOrgTeamIssueClaim 先写进行中，ensureIssueWarRoom 提交后尝试 @，roomStore.enqueueMentionDispatchesTx 跳过需审批的 Bot。worker.handleDispatch 缺目录会回退到家目录。
- OrgOnboardingGuide 已有引导，ShareDialog、HandoffDialog、AgentPolicyWizardModal 和 team_agents_discover / agent_handoff 可复用。组织内授权与群内提及独立。

## 约定与验收
1. 默认基础入口提供分享、发现、配置与上下文预览。群聊及团队工作流按账号和组织渐进展示，保留深链及待办，显示偏好不改变访问权限。新 Bot 明示面向组织、需要主人批准，旧策略不变。
2. 交接只接受执行方领取后的回执。可分享摘要含产物链接，空回复按失败，目标私人会话永不自动共享。终态与来源会话加密消息同事务去重，已共享的来源只提醒去待办查看。
3. 提案、认领、执行审批分别处理。预留当前轮次请求或派发 ID，拒绝不派发，领取后才进行中。执行端按账号、机器和项目取映射，缺失或目录不符则停止。任务群交付回填摘要与 GitHub PR，退回按当前版本重派一次，人工通过与项目日志原子写入。已验签的 GitHub 事件仅按显式关联记录进展，不代替人工验收。
4. 用隔离 PGlite 双账号加第三人、模拟机器、CLI 工作器及 Web 测试核对正常、失败、越权、旧版本、重放和界面状态。无生产写入。

## 默认体验与按需学习

- 新成员可以直接分享、找同事的 Bot 帮忙或配置自己的 Bot。基础入口不要求选择协作级别。群聊、团队任务放入「更多功能」，状态按账号和组织保存在本机。收起入口仍保留待处理的审批。
- 项目与会话分别选择、确认。共享项目展示本人未归档、尚未加入组织的项目，可搜索全部条目。范围限全组织或本人已加入的团队。确认前显示项目和接收范围，成功后显示实际范围。团队缺失时拒绝共享，历史缺失的团队项目仅创建者可见，并发提交不能覆盖先前选择。
- 默认只读提问，补充背景和委派任务按需展开。进入协作指南时先给出可直接操作的入口。已开启团队功能时，打开群聊不能降低当前设置。
- 从会话、待办、试问或通知打开同一请求，用 handoffId 定位并跟随状态。完成时向发起人的在线网页发送结果提醒，通知不写入摘要、会话 ID 或原始问题。旧请求按 ID 在组织和收发人范围内单独读取。
- GET handoffs 新增可选 handoffId，事件新增可选组织 slug 与通知标志。旧链接仍打开列表。旧服务端忽略过滤参数时，网页校验 ID，只在返回结果里有精确匹配时展示。无权限和已失效统一提示，网络失败可重试。

## 兼容
先迁移可空字段并发布 server/Web，再升级 CLI。新 Web 兼容旧返回缺字段，旧 Web 可继续读原状态，执行审批需新 Web。个人项目返回可选 organizationProject 标志，旧服务端缺字段时以当前组织项目列表过滤，服务端仍校验归属。旧执行端不领取需要新目录检查的任务。新 CLI 对旧服务端保留已有群消息处理。回退保留新增列，暂停未完成的团队派发，避免旧端误接。


## 隔离验收

从仓库根目录执行，使用本地工具链和临时数据库。跨包用例依赖 CLI 的 tsx、Git 和本机回环端口。测试身份只在本地 Fastify 实例有效，模型用固定回复。

```sh
pnpm -C packages/happy-wire build
pnpm -C packages/happy-server exec prisma generate
VH_TEST_ORG_WORKER=1 pnpm -C packages/happy-server exec vitest run sources/app/orgs/collaboration.pglite.integration.spec.ts
pnpm -C packages/happy-cli exec vitest run src/daemon/orgRooms/worker.test.ts src/context/tools.test.ts
pnpm -C packages/happy-web-v2 exec vitest run src/screens/orgs/OrgTodosPanel.test.tsx src/screens/orgs/ProjectShareForm.test.tsx src/screens/session/HandoffDialog.test.tsx src/sync/orgRoomHelpers.test.ts
```

| 场景 | 原版 | 验收要求 |
| --- | --- | --- |
| 共享第 15 个个人项目 | 仅列出前 10 个，点项目名立即共享 | 先选范围，取消不提交，确认后仅选定团队可见，成员无权打开私人会话 |
| A 发给 B 的 CSV 排查请求 | 原会话 0 条新消息，空回复完成 | 并发回执只写 1 条，A 得到 UTC 摘要和产物，B 会话保密，空回复失败 |
| B 认领，A 批准 | 0 派发却显示进行中 | B 收到审批，机器凭证不能代批，B 批准后 1 次派发，领取才进入执行 |
| 项目目录 | 可回退到其他目录 | 账号、项目、机器三者定位，校验真实 Git 根目录和当前分支，可选固定分支 |
| 交付与验收 | 依赖手动操作 | 测试覆盖 PR、带意见退回、重复批准、日志唯一、GitHub 本地验签和去重 |

[产品操作说明](../docs/org-collaboration.md) · [跨账号回归](../packages/happy-server/sources/app/orgs/collaboration.pglite.integration.spec.ts) · [执行机测试进程](../packages/happy-cli/scripts/org-worker-fixture.mjs)

两人试用需用独立测试仓库、升级后的 CLI 与显式目录映射。真人跨机、真实模型生成的交付质量及公网 GitHub 回调另验。接入 GitHub 仅追加公开事件动态。

## 跨部门协作与代码查询 · B-1070

- 已读、发言和邀请分开。私聊转群仅限参与人，预览后可选带入摘要。团队群中，组长对团队外成员的单独邀请限普通群 7 天，不能据此获得团队、Issue、关联会话、任务操作或仓库权限。旧的参与记录没有独立授权依据，需重新邀请。组织停用、团队移除在所有读取、实时通知和执行路径生效。
- 普通群给需审批 Bot 的明确提问沿用待办审批，只传这一条问题，回复回原群。派发、领取与交付复核当前授权。冻结时撤销未完成的跨人请求，迟到回执不再投递。只读请求按执行引擎施加限制，不支持则拒绝。
- 群聊、Session、交接框内的 GitHub 与 GitLab 查询为个人只读操作，默认不写入消息、Bot 上下文、通知或历史。保留已有同名成员与 Bot，必须明确选择。主动分享和订阅分开，不改变人工验收。
- 仅限团队且未加入团队的旧 Bot 只能由主人发起，普通群不再自动放宽。只读提问仅支持 Claude Code 和 Codex，在申请审批前检查。
- GitLab 简写只解析到部署预设或本人明确保存的 HTTPS 站点。没有预设时首次选择，粘贴链接不新增可信站点。切换站点或账号清除旧凭据和结果。
- 兼容顺序为数据库加可空列，服务端与 Web 同版本更新，再更新 CLI。旧客户端无代码查询入口，不能用未标明类型的平台提及触发同名 Bot。执行端升级到协议 v4 并重启后再参与组织任务。回滚前暂停跨人任务，保留新增列，勿用旧服务端承载真实部门数据。

## 发布前对照

- 参考 [Orca 的会话编排](https://github.com/stablyai/orca/blob/main/skill-guides/orchestration.md) 与 [Mira 的空间权限](https://mira.pro/docs/team)。以调用人和授权范围区分执行会话，群的可见性独立于成员的操作权。平台查询只在本地展示，不默认导入外部工单。
- 群任务和直接交接共同占用同一个 Bot 的并发名额，按创建时间和 ID 分页找能接单的任务。同一执行机相同目录的写任务排队，目录别名和嵌套在本地检查。超时先停进程，写目录锁保留到退出。执行机轮询时可释放 35 分钟无更新的孤立名额。
- 更换执行策略、暂停、删除或移出团队时撤销受影响的请求。恢复授权后需要重新发起。旧提问由服务端和 CLI 共同降为只读，旧私聊转群的自动绑定仅在会话和目标 Bot 精确匹配时解除。执行端版本从 0.2.270 开始支持 v4。

## B-1071 · 试用反馈

- 个人与组织分享入口并列。个人授权沿用原有账号授权弹窗，项目包括已有及后续加入的会话。组织项目只共享项目目标与指令。选择个人不会默认授予全组织访问。
- 非群聊已完成且有共享答复的请求，发起人可编辑上一轮问题与共享答复的摘录，向同一 Bot 只读追问。问题和背景都应用 GitHub、GitLab 私人查询拦截。复用 createHandoff，绑定原 Bot ID、原团队，每轮重新鉴权与审批。不自动传递原始会话、机器、附件、权限或执行轨迹。
- 对应接收人收到审批、需要输入和结果的即时提示。尊重 notify=false，兼容未标记的旧审批事件。前台提示按本机账号和组织关闭，不影响通知中心。离线提示走现有设备订阅。通知不含问题、答复或私人会话 ID。退出或登录过期时清空本机通知条目，保留设备偏好。
- 无新增存储。创建请求时 teamId 省略仍自动匹配团队，显式 null 固定为无团队，不享受后来加入的团队免审。旧客户端无需升级。旧服务端会拒绝 null，不能回退重发。服务端和 Web 同镜像先上线，CLI 无需变更。

## B-1072 · Bot execution sessions and scoped turns (2026-12-15)

- Group tagged Bot sessions in Recent and unassigned ones in Projects. Keep terminals, shares, team history and project assignments in their existing locations. Show pending counts while folded. Menu moves and drops stay within the same section and priority. Use only the working directory basename in fallback titles. Long tool summaries yield to the status and elapsed time on narrow screens.
- Treat read-only room answers as shared even when the owner asks. Request delegated context, reject responses without a matching scoped agent, retain explicit mounts, and skip account project injection. Do not advertise disabled tools. Keep Claude Code’s preset when no application text is appended. Change the binding key so older live wrappers do not receive new room turns.
- No wire or database changes. Ship server/Web together, then CLI 0.2.271. Old Web retains its existing layout. Older workers keep their earlier prompt behavior until upgraded. Existing transcripts are unchanged. Validate both owner and colleague questions, including a Bot with no configured directory.
