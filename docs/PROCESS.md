# very-happy 迭代流程（Iteration Process）

> 单人产品 Owner（jojo）+ AI agent 集群的开发模式。本流程不是理想主义 SOP，
> 是 2026-08 大规模迭代（v0.2.20→28，30+ 次发布）中实际有效工作流的固化。
> 修订本文档 = 修订流程本身。

## 0. 角色模型

- **Owner（jojo）**：出需求/实报 bug/拍板取舍/真机验收。
- **主 agent（Claude 会话）**：triage、拆分、派工、review、合并、发布、沉淀。
- **实现 agent（sub-agent × worktree）**：单一职责实现，交付"报告 + 分层 commit"。
- 边界纪律：并行 agent 各占 worktree；同文件冲突由主 agent 合并时解决；
  高冲突热区（SettingsRoutes/WebTerminalScreen）派工时显式声明"别碰"。

## 1. 输入 → Backlog

- 全部输入（实报 bug / 想法 / 评审发现 / 技术债）进 **`docs/backlog.md`**（一项一行，
  类型 `bug`/`ux`/`feat`/`debt`）。真机验证队列 `docs/verify-queue.md` 已于 2026-10-21 停用。
  > 2026-08 修订：原定 GitHub Issues，实证零使用（零 issue 零 label）后改文件化——
  > 状态与代码同 commit、agent 零网络凭据可读写、可 grep；理由详见 backlog.md 头注。
- **单写者纪律**：backlog.md 只由主 agent（或 Owner）写；Owner 在对话里说的需求，
  主 agent 当场记入（不靠记忆）；实现 agent 只读不写。
- 产品内 task board 管"会话/任务运行态"，backlog.md 管"产品迭代项"——两者不混。
- **「这个功能该不该做」先量语料，别拍脑袋**：`node scripts/dev/corpus-stats.mjs`
  （可选 `--samples math` 看命中样本）统计本机真实 transcript 里 agent 输出的 markdown 形态。
  2026-09-04 这一批靠它砍掉了 KaTeX（`$…$` 2,079 处命中**全是** `$PODS`/`${tool}`/`$29,612`
  这类假阳性，装了反而把货币吃成公式）和 GitHub alerts（0 次），也靠它把表格折叠阈值从
  拍脑袋的「p90=17」纠正成实测的「p90=9」。**统计口径写死在脚本里**（只算 assistant 的
  text block、表格按分隔行逐张锚定），因为这两条我各错过一次，方向相反。
- **编号分配（多会话并行）**：`node scripts/dev/check-ids.mjs` 报下一个可用的 B-/V-/changelog key，
  `--claim B-xxx --claim V-xxx --claim <key>` 验号（撞了就非 0 退出）；**每次 rebase 后、开 PR 前都要再验一次**。
  **它只看 origin/main，看不到还开着的 PR**：2026-10-05 #468 与 #469 都验过 B-531 且都 ok，合并顺序决定后者重编号。
  合并前再扫一眼开着的 PR：`gh pr list --json number,title --jq '.[]|"\(.number) \(.title)"' | grep -E 'B-[0-9]+'`。
  下面是这条纪律的来历与手工做法（脚本挂了或要改它时看）：新开 B-/V- 编号前先 `git fetch origin main`，取 **origin/main** 上的最大号 +1，
  不要拿本地分支或记忆里的号；rebase 遇到同号先到者优先，后到者在整个分支上重编号（代码注释、测试名、spec、
  verify-queue、PR 标题都要改）。2026-09-02 一天内 B-279、B-282 各被两个会话撞号，各多花一轮 rebase+CI。
  **changelog key 撞号有一个静默形状**：两条 release 文案在 `releases: {}` 里相邻，冲突块从对象**中间**开始，
  于是「两边都留」的机械解法会把两条**合并进同一个 key**（前一半的字段被后一半覆盖，少的那条无声消失）。
  这一半的防线是 tsc 的 duplicate-key 报错——解完这类冲突必须跑 `tsc --noEmit`，别只看 vitest
  （2026-09-03 实踩：B-315/sep03t 被并行会话同取，重编号时正是这个形状）。**但 tsc 只挡文案文件那一半**：
  release 列表里两条 entry 同时指向 `sep03y` 是合法 TypeScript，git 也能无冲突自动合并，运行时才会
  显示成两条一模一样的更新说明——那一半由 `changelogRelease.test.ts` 的「每条 release 有自己的文案块」挡。
  **重命名自己的 key 时按内容定位，别按 key 名**：同名的那个块正是别人的，按名字替换会改到对方头上
  （2026-09-03 实踩，靠 tsc 的 TS2820 才发现）。
  **claim 通过 ≠ 安全，窗口就是 CI 时长**：号是在你 `--claim` 之后、land 之前被别人拿走的。
  2026-09-03 一个 PR 连着三轮被挤掉（B-321→B-322→B-324，sep03y→sep03z→sep03aa），每轮都是
  「取 next free → 跑 CI 三分钟 → 被抢 → 重来」。所以**撞过一次之后重编号要留余量**，别再取 next free；
  空出几个号比再赔一轮 rebase+CI 便宜得多。
  **重编号是 `sed -g` 最容易伤到别人的地方，两个方向都出过事**：往外——2026-09-03 把 `B-321` 批量换成 `B-322`
  时匹配到了并行会话正在做的 `MachineScreen.tsx`（提交前从 `origin/main` 还原，未污染 main；B-319 备注里
  记着同一个事故的另一次）；往里——**同一天有会话在 `docs/backlog.md` 里批量重编号，把已经合入 main 的
  B-322 行改成了 B-324，和他们自己的 B-324 撞成两行同号**，而代码/spec/changelog 里写的全是 B-322。
  所以：① 重编号前先 `git diff --name-only` 确认匹配集只含自己的文件；② **`docs/backlog.md` 是共享单写者文件，
  只准改自己那一行**——别人的行即使看起来号不对也不要动，去问；③ 改完用 `grep -c '^| B-xxx |'` 确认没有同号两行。

  **长任务要重复做这件事**：号是在开工时取的，而 main 在你写代码、跑门禁、做 review 的这几小时里会一直前进——
  2026-09-03 的 B-309/310/311 连撞两次（第一次 B-304/305、重编到 306 又被占），每次 rebase 后都要重新
  `git show origin/main:docs/backlog.md` 核一遍最大号。**CLI 版本号同理且更贵**：同一天 0.2.109/110/111 被
  三个会话依次取走，changelog 里的 `cliVersion` 每次都要跟着改；已推的 tag 不可动（铁律 6），所以只能往后让。
  发 tag 前用 `check-release.mjs --mode cli --version <目标>` 核对，别照 changelog 里已写好的号想当然。
- **changelog 文本 key 同样会撞，而且撞了不报错**：`changelog.releases.<key>` 用日期序（`sep03a/b/c…`），
  两个会话同日各取下一个字母就会选中同一个。2026-09-03 两个会话同时用了 `sep03f`：squash 合并保留了先合的一方，
  **后合的一方代码全在、release 条目却被静默吞掉**（deploy 的 changelog 门禁这才拦下来）。开条目前照 B-id 的做法
  `git fetch` 看 origin/main 上已用到哪个字母；发现被吞就补一个新 key 重发，不要去改对方的条目。
- **npm 版本号也会被并行会话取走，而且取走之后无法挽回**：CLI 版本由 `v*` tag 决定，不看
  `package.json`。写 changelog 条目时填的 `cliVersion` 是**预测**，在你 review 期间可能有别的会话
  先把那个号发掉。2026-09-03：`sep03i` 写着 `cliVersion: '0.2.106'`，而 v0.2.106 已在 `2357adb7`
  （B-294 那批）打好并发到 npm——那个版本里根本没有这批改动。**发版前一律先跑
  `check-release.mjs --mode cli --version <目标版本>` 核对，别照 changelog 里已写好的 cliVersion
  想当然**；它会告诉你上一个 tag 是谁、这段区间有哪些 user-facing 提交。tag 是不可变外部发布
  （铁律 6），发错只能递增版本号重来。
- **别人的 migration 会挡住你的纯 web 发布**：server/web 是同一个不可变镜像，只要 main 上任何人加了
  migration，`VH_RELEASE_MIGRATIONS_REVIEWED` 门禁就会拦下整次 deploy（在 `before-switch` 阶段失败并
  自动还原 active upstream，生产不受影响）。这个确认是 **commit-bound 的生产写入**，不属于「顺手放行」：
  除非 Owner 明确授权，让加 migration 的那个会话自己发，你的改动随它一起上线。

## 2. 批次制（Release Train）

以**批**为单位迭代，一批 = 2-6 个独立事项：

```
triage（分独立/冲突域）
  → 并行实现（每事项一个 worktree + 分支；大改动先出 spec 定稿，见 specs/README.md）
  → 主 agent 逐个 review + merge（含冲突解决）
  → 集成门禁（见 §3）
  → 发布（见 §4）
  → 验收（自动化 E2E；验不了的写进 PR「未验证」一节）
  → 沉淀（见 §6）
```

- **大改动前置设计**：动协议/状态模型/存储语义的（如推送化、seq 记账），
  先由 Plan agent 出 spec（`specs/`，模板与生命周期见 `specs/README.md`）、
  主 agent 定稿，再派实现。小改直接做。spec shipped 后回标状态，留档不删。
- **每批结束跑一次 high-effort code-review 全量回扫**（对本批 diff）：
  2026-08 实证一次回扫抓出 11 个 CONFIRMED 真问题。发现项当场修或建 issue。

### Product review

- 立项先写一个用户能完成的动作。对照[产品定位](roadmap.md#north-star)选受影响的维度，说明默认路径、何时才展开高级选项。涉及可编辑内容时，标明原始来源、可写范围和恢复方式。
- 每个 PR 按[模板](../.github/pull_request_template.md)写实际结果、相关取舍和验证证据。用 CLI、自定义正文或自动化创建时同样适用。旧 PR 和机器人 PR 缺这段时，由主 agent 在合并评审中补核。纯内部改动一句说明即可。
- Reviewer 沿用户路径复核。切换设备、工具或权限后，若内容丢失、配置被覆盖、权限扩大或界面把未知显示为成功，先修正或缩小承诺。只要求与本次改动相关的证据，不添加无关的测试矩阵。
- 示例：换机后仍能打开项目，目标机缺少手册时列明缺项，源机器保持原样。附有手册和缺手册两种环境下的回归结果。

## 3. 质量门禁（硬性，任何 merge 前）

| 包 | 门禁 |
|---|---|
| happy-web-v2 | `pnpm exec vitest run` 全绿 + `pnpm exec vite build` 成功 + **`pnpm exec tsc --noEmit` 0 错误**（存量债 2026-08-13 清零，CI 硬门） |
| happy-cli | `pnpm build` + unit 全绿（daemon.integration "second daemon" 为已知环境例外）+ `node dist/index.mjs --version` 运行冒烟（build 绿 ≠ 运行不崩，有 CJS 事故先例） |
| happy-server | `tsc --noEmit` + `vitest run` 全绿（**零新 npm 依赖**——bind-mount 约束） |
| 设计 lint（web 新增行） | `node scripts/dev/check-design-lint.mjs --base origin/main` 零发现（CI 以 PR base 跑；规则与豁免见 [design-language §6](design-language.md)「改动行 lint」，脚本单测 `node --test scripts/dev/check-design-lint.test.mjs`） |
| 触屏门禁（web UI 改动，B-798） | `node scripts/dev/device-shots.mjs` 在 phone / duo-folded-inset / duo-open-land / duo-open-port 上零失败：`smallTargets` < 44px 与 `hiddenActions` 0×0 隐藏操作只许是 `scripts/dev/touchGate.mjs` 名单里的（规则见 [design-language §6](design-language.md)「触屏行内操作、命中区与边缘手势」）；改边缘手势再跑 `--gestures` |

通用纪律：
- **事故必附回归测试**：修复不带覆盖该机制的测试不许合并。**源码断言型测试
  （`expect(source).toContain(…)`，本仓大量使用）必须用 `node scripts/dev/mutation-check.mjs` 验一遍**——
  被断言的字符串在同一文件里别处也出现时，删掉你真正想钉住的那一处测试照样全绿（B-300 实例）。
  **源码断言有两类假绿，`mutation-check` 只抓得到第二类**（2026-09-04 一批里三次踩到）：
  ① 断言命中了**同一段里解释这条规则的注释**（`toContain('timer.current = null')` 命中了紧邻的注释）
  ——断言前先剥注释；② 断言太松，被 mangle 后的标识符（`toContain('useCallback')` 被 `useCallbackXX` 满足）
  或**同文件另一处**满足（`toContain('retried.current')` 被下一行的赋值满足）——断言要带定界符，
  并且 `--mutate` 的字面量要让 mangle 落在你真正关心的那个标识符上（它改的是**最后一个**标识符）。
- 纯函数优先：新逻辑尽量抽纯函数模块（`termWriteHold`/`termStreamSync`/`boardTaskOps` 模式），
  这是 AI 并行开发下测试稳定性的支柱。
- 推公开 remote 前 gitleaks（或等价 secret 扫描）；密钥永不进 repo。
- 仓库依赖内的构建/测试/生成工具用 `pnpm exec`，不用裸 `npx`（它曾绕过
  workspace/lockfile 解析到错误版本）。仓库外的一次性只读工具仅允许版本化
  plugin/skill runtime，或 `pnpm dlx <package>@<精确版本>`；禁止 `@latest`、未固定
  版本的临时下载，以及因此改动 package.json/pnpm-lock.yaml。

## 4. 发布工程

- **changelog 门禁**：Server/Web 发布按「线上 release SHA → 目标 SHA」求差、CLI 按「上一个 v* tag →
  本 tag」求差，凡有 feat/fix/perf 提交就必须新增 `CHANGELOG_RELEASES` 条目（CLI 需精确 `cliVersion`），
  `deploy-hwsg.yml` / `publish.yml` 拒发；本地先跑 `scripts/changelog/check-release.mjs`，跳过必须留理由
  （deploy 输入 `changelog_skip_reason` / 附注 tag `[changelog-skip: …]`）。
  **门禁只查「有没有新增一条」，不查每一行都被覆盖**，所以它放行的批次里可能有提交没人写说明——
  通过时它会把本次覆盖的提交逐条打出来，照着看一遍。两个由此而来的规矩：
  - **别替别的会话补条目，除非先确认没有在飞的 changelog PR**。2026-09-04 我为了让门禁「覆盖每一行」
    替 B-327 代写了一条，同时 owning session 自己也在写——同一版本上线了**两条一模一样的更新说明**，
    只能再发一次去删。要补就先 `gh pr list --search changelog`，或者干脆只在 PR 里点名「这行还没人写」。
  - **「条目声称的 `cliVersion` 是否真含它自己的代码」`check-release.mjs` 验不出**（它只验有没有一条
    带该版本）。2026-09-04 `2026-09-04-pi-and-supervisor-surface` 声称 0.2.116，而它的代码晚于
    `v0.2.116`，用户会被告知拿到了并不存在的能力。**现在由 `scripts/release/check-changelog-versions.mjs`
    在每个 PR 上拦**（随条目一起进来的代码必须是它所声称 tag 的祖先；纯 docs 的补写、以及一次引入多个
    版本的历史导入都跳过），不用再手工跑 merge-base。
- **版本**：CLI = semver patch（推 tag 自动发 npm）；同一 tag 先发布六个
  `very-happy-tools-<arch>-<os>` 平台包，再发布带精确 optionalDependency 版本的
  `very-happy-cli` 主包，部分成功后 workflow 可幂等重跑；web = 资源只按内容 hash 命名（B-823 起不再加版本盐，内容未变的 chunk 跨发布沿用缓存；入口名随任何改动变化，供 stale-bundle 检测）；server 随源同步。
- **发布顺序**：默认 server → web → CLI（tag → npm 200 →「等 smoke 绿 → `promote` 移 `latest`」→ relay
  一分钟缓存刷新、CI 等待推荐一致 → 各机空闲时自动升级到同一个 promote 后的 `latest`）。**推荐版本与自动安装版本都不再需要手动 pin**（铁律 6 / B-348 / B-503，`CLI_AUTO_UPDATE_VERSION=latest`）；精确 pin 只用于 hold/回滚；`vh-update` 只用来
  让某一台机器立刻跟上；
  涉及协议字段时按实现报告里的兼容矩阵定顺序，**双向兼容（旧端忽略新字段）是设计要求**不是可选项。
- **部署核对**：push 后 ≥20s 再触发 CI；`gh run view --json headSha` 核对构建 sha = 预期 commit
  （踩过构建到旧 commit、push 静默失败两种事故）。
- **「有没有上线」只能问线上，不能问会话记忆**：多会话并行下，你的 commit 常常已经被**别的会话**的发布
  顺带带上去了（2026-09-03 实例：B-320/B-322 我一直按「已合入、待发」向 Owner 汇报，实际早随
  `de77a41f` 上线，那次发布真正新增的只有 B-334）。判据不用登机器也不用翻 run 列表：
  `node scripts/changelog/check-release.mjs --mode web --live https://veryhappy.dev --sha <目标>`
  头两行就打印 live release 与目标 SHA（顺带把 changelog 门禁验掉）；只判断单个 commit 在不在线上用
  `git merge-base --is-ancestor <commit> <live-sha>`。**在向 Owner 说「这个还没上线」之前先跑一次**。
- **回滚**：CLI = 固定上一版重装 + `daemon start` 交接 + 交回守护；server/Web = operations §Rollback
  （按 `state.env` 的回滚槽切回）或 git revert + 重部署。每批发布信息里写明本批的回滚点。
- **常规蓝绿切换不需要 `vh-update`**（这条曾写成「server 部署后必须 vh-update」，蓝绿落地后已作废，
  与 AGENTS 铁律 5 一致）：候选 slot 会等齐所有 `rpc-registered` 再关旧 slot。只有 CLI/daemon 改动
  影响 handover 时才更新 mac-office。2026-09-03 `b1a2bb41` 那次 `rollout=switch` 未动 daemon，
  发布后 `/health` 与线上资产核对均正常。

### CI 跑在哪（2026-08-25 起：全部 GitHub 托管）

**现状**：所有 workflow 的 `runs-on` 都是托管 `ubuntu-latest` / `macos-15` / `windows-latest`（macOS 固定版本号；macos-14 已于 2026-11-02 退役，B-898 换 macos-15），
仓库没有 self-hosted runner（`gh api repos/…/actions/runners` 为 0，无 `LINUX_RUNNER` 变量）。
仓库自 2026-08-25 公开（`ff1ed6dc` #15）后，标准托管 runner 对公开仓不计费，原先「私有仓
2000 分钟/月、macOS 10×」那套分钟账已不适用。「CI 跑在哪」永远以 `.github/workflows/*.yml` 的
`runs-on` 为准，不要信任何文档里的机器名——2026-08 这里写着 fb-us self-hosted 时，B-369 的排查
先去查了 fb-us 的出口 IP，白绕一圈。

| workflow | 触发 | 跑在哪 |
|---|---|---|
| `quality.yml` | push main / 所有 PR | 托管 Linux |
| `cli-smoke-test.yml` `smoke-linux` | push main / PR（限 `packages/happy-cli/**`）+ 每个 tag | 托管 Linux，node 20 + 24 |
| `cli-smoke-test.yml` `smoke-hosted` | **只有 tag**（或手动勾 `cross_platform`） | 托管 macOS + Windows × node 20/24 |
| `deploy-hwsg.yml` / `deploy-relays.yml` / `publish.yml` | 手动 / tag | 托管 Linux |
| `e2e-smoke.yml`（B-024 浏览器冒烟） | `deploy-hwsg.yml` switch 成功后的 `smoke` job / 手动 | 托管 Linux（无 `VH_SMOKE_*` secrets 时跳过） |

- `gh variable set SKIP_HOSTED_SMOKE --body 1` 仍能临时关掉 tag 的跨平台冒烟（事后
  `gh variable delete`），代价是那几个 tag 的发版信心退回 Linux 级别；公开仓下已无省钱理由，
  只在托管 macOS/Windows 队列异常时用。
- tag 会**并行**触发 `publish.yml` 和跨平台冒烟，**刻意不做 needs 硬依赖**（保留紧急发版通道，
  和 deploy 一个口径）：所以 npm 上出现新版本 ≠ 跨平台冒烟已绿，对外宣布版本前看一眼那条 run。
- 托管 runner 出口 IP 不固定，所以 vh-sg 的 22 端口对全网开放（B-369）；想收紧只能换回
  self-hosted 固定出口或改 SSM。
- **历史**（2026-08-14 → 08-25）：私有仓时期为省分钟把所有 Linux job 迁到 fb-us LXC110
  `ci-runner`（3 个实例，quality 合并成 1 个 job、持久化 pnpm store）。公开后撤回，LXC 还在但
  未注册、闲置。若将来要重新启用：注册 runner（labels `self-hosted, linux, x64`）、
  把 `runs-on` 改回，并给每个 job 保留 `timeout-minutes`（self-hosted 卡死没有天然上限）；
  workflow 里残留的 `HAPPY_HOME_DIR` 指向 job 级 temp、`setup-node` 先于 `pnpm/action-setup`
  等注释就是为它留的。fb-us 本身只有一个公网 IP 且 2026-09 有机房电力维护，不适合再当发布链路。

### CI 不可用时的本地部署应急路径

触发条件是 **GitHub Actions 整体故障或托管队列长时间不给起**（公开仓不再有配额问题）。
`scripts/ci/deploy-hwsg.sh` 要 `SSH_KEY`/`HWSG_*` 环境变量，本地没有；手工发之前必须先核验
SSH alias 指向当前 production origin **vh-sg**（`ssh vh-sg 'hostname; cat /opt/happy/release/state.env'`，
见 operations）；`vh-us` 是已退役的东京老机、`hw-sg` 是 relay，都不是 control origin，禁止用。
应急发布也不再传源码：

```bash
cd ~/code/github/very-happy
SHA=$(git rev-parse HEAD)
TAG="ghcr.io/mereithhh/very-happy-server:$SHA"
docker build --build-arg "VH_VERSION=$SHA" -f Dockerfile.server -t "$TAG" .
docker push "$TAG"
DIGEST=$(docker buildx imagetools inspect "$TAG" --format '{{.Manifest.Digest}}')
ssh vh-sg "bash -s -- ghcr.io/mereithhh/very-happy-server@$DIGEST $SHA" \
  < scripts/ci/deploy-server-remote.sh
docker buildx imagetools create --tag ghcr.io/mereithhh/very-happy-server:latest \
  "ghcr.io/mereithhh/very-happy-server@$DIGEST"
# 核对两条，缺一不可：
curl -s -o /dev/null -w '%{http_code}\n' https://veryhappy.dev/health   # 要 200
M=$(curl -s https://veryhappy.dev/ | grep -oE '/assets/[^"]+\.js' | head -1)
curl -s -o /dev/null -w '%{content_type}\n' "https://veryhappy.dev$M"   # 必须是 javascript
```

- Web 与 server 是同一完整镜像，不允许单独覆盖 host source、migration 或 webapp。
- 改 `.env`（VAPID/邀请码/密钥）要 `docker compose up -d --force-recreate`。
- macOS 的 `tar: Ignoring unknown extended header keyword 'LIBARCHIVE.xattr...'` 是 xattr 噪音，不是错误。
- CLI 发不出去时的本地兜底：`pnpm --filter very-happy-cli build && pnpm --filter very-happy-cli pack` 后
  `npm i -g ./very-happy-cli-*.tgz`（跳过 npm registry，只救本机）。

## 5. 验收

- **自动化能验的当批验掉**（E2E 冒烟：spawn/send/webhook/剪贴板链路都有先例脚本手法）。
- **自动化验不了的**（真机 IME/触屏/视觉观感）：写进该批 PR 描述的「未验证」一节，
  不再登记队列（`docs/verify-queue.md` 2026-10-21 停用：152 条无人清账）；
  用户实报问题照常进 backlog.md 建 bug 项。
- **发布后必须证明本次改动真在线上**（workflow 绿 ≠ 上线）：
  `node scripts/dev/check-shipped.mjs --needle '<只有新代码才有的串>'`，非 0 即没上。
  别手搓 curl——三次手搓三次读出相反结论，坑写在脚本头部。
- 浏览器判断「没生效」前先在原标签页记录实际加载的 entry/CSS URL、目标元素
  computed style 与关键 CSS variable，并和服务器当前 entry 对比；再用普通 reload
  验证版本迁移。只有证据留存后才 hard refresh/unregister 做恢复；强刷后正常不能
  单独作为发布成功证据。

## 6. 沉淀（每批必做）

- repo 内落账：`docs/backlog.md` 本批做完的项标 done 移入「近期完成」；
  本批的 spec 回标 Shipped + commit。
- 稳定开发/发布事实同步仓库内 `docs/development.md`、`docs/operations.md` 与
  `.agents/skills/{dev,release}/SKILL.md`；外部个人 agent-system 只能镜像，不再做唯一事实源。
- 设计 token 事实以 `packages/happy-web-v2/src/styles/tokens.css` 为准；事故机制进入
  spec/backlog/代码注释中最贴近机制的位置，不再要求更新外部 build-state。
- 新坑进"坑"清单——判据：下个 agent 不知道会再踩的，才值得写。

## 7. 健康度（轻量，每月看一眼）

- tsc 存量债趋势（只减不增红线）、测试用例总数、web 初始 bundle 大小、
  发布频率与回滚次数。异常再深挖，不做仪表盘。

## 8. 节奏建议

- 集中批（像 2026-08-12 这种连发日）适合攻坚；平时以**周为默认批周期**，
  紧急 bug 走单事项快速批（一样过全部门禁，只是批小）。
- 每 4-6 批做一次**架构层评审**（对全库，不对 diff），滚动更新技术债判定
  （现在修 / 等触发条件 / 永远不修 三档）。

### GitHub CLI 环境差异

如果 mac-office 上 `gh pr edit` 因 token 缺 `read:org` 失败，可用 `gh api -X PATCH repos/Mereithhh/very-happy/pulls/<n>` 更新标题/正文（多行正文用文件或结构化输入）。
PR 合并仍走 `scripts/land-pr.sh`；它已处理 behind 更新，不必重复手工调用 update-branch。
