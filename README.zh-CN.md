<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/logo-lockup-dark.svg">
    <img src=".github/logo-lockup-light.svg" height="44" alt="Very Happy">
  </picture>
</p>

<div align="center">
  <a href="https://veryhappy.dev/welcome">
    <img src=".github/readme-hero.svg" width="100%" alt="Very Happy — 随处工作，自选工具，沿用上下文，轻松迁移">
  </a>
</div>

<p align="center">
  <strong>随处工作，自选工具，沿用上下文，轻松迁移</strong><br>
  <strong>Work anywhere. Any harness. Same context. Easy to migrate.</strong>
</p>

<p align="center">
  <img alt="MIT 开源许可" src="https://img.shields.io/badge/license-MIT-171715?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web 与可安装 PWA" src="https://img.shields.io/badge/surface-Web_%2F_PWA-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="支持 Claude, Codex, Antigravity, Gemini, pi, dsh" src="https://img.shields.io/badge/agents-Claude_%C2%B7_Codex_%C2%B7_Antigravity_%C2%B7_Gemini_%C2%B7_pi-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Node 20, 22 与 24" src="https://img.shields.io/badge/Node-20_%7C_22_%7C_24-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="云端或 Docker 自托管" src="https://img.shields.io/badge/deploy-Cloud_%2F_Docker-20201e?style=flat-square&labelColor=151515&color=2a2a27">
</p>

<p align="center">
  <a href="https://veryhappy.dev/welcome"><strong>体验在线工作台</strong></a>
  &nbsp;·&nbsp;
  <a href="#一条命令连接第一台机器">连接第一台机器</a>
  &nbsp;·&nbsp;
  <a href="docs/deployment.md">Docker 自托管</a>
  &nbsp;·&nbsp;
  <a href="https://veryhappy.dev/docs/quickstart">在线文档</a>
</p>

---

**Very Happy** 是开源的编程 Agent 和终端工作台。连上一台电脑，开个会话，出门后用手机接着聊。日常用浏览器或装到主屏幕的 PWA，任务仍在那台电脑上运行。可选 [Very Happy Cloud](https://veryhappy.dev/welcome) 或 [自行部署](docs/deployment.md)。

### 从手头的工作开始

- **接续已有对话**。在机器详情页导入 Claude Code 或 Codex 对话。前者复制记录，后者从原会话分叉。原件都保留，两边仍可能改到同一批文件。
- **换个 Agent 审代码**。把测试命令写进项目说明。等 Codex 改好代码，在同一项目和工作目录新开 Claude Code 会话审查。两者能沿用同一份说明，各自保留聊天记录。
- **少重复说一句**。在「设置 → 全局上下文」试写「审查代码时，先说最大的风险，再给一个验证方法。」修改后保存，新开个人会话试一次。删掉这句话再保存即可撤销。

[查看操作步骤](https://veryhappy.dev/docs/context) · [查看工具支持情况](https://veryhappy.dev/docs/integrations) · [产品方向](docs/roadmap.md#north-star)

> 导入会把历史对话发送到[所连接的服务器](https://veryhappy.dev/docs/security)，先检查敏感信息。本地技能、凭据和工具权限留在原工具里。委派给 Bot 的任务默认排除个人上下文。

## 核心能力

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>01 · 选择熟悉的编程工具</h3>
      支持 <strong>Claude Code、Codex、Antigravity（<code>agy</code>）、Gemini CLI、pi 与 DeepSeek Harness</strong>。各工具支持的操作有所不同，包括结构化工具结果卡、代码 Diff、运行中插话纠偏（Steer）、运行中随时 Fork 分支、独立 Git worktree 隔离、自定义 API 账号与网页端一键安装 CLI。
    </td>
    <td width="50%" valign="top">
      <h3>02 · Very Happy Teams 多 Agent 团队</h3>
      把一个目标交给负责人（Lead），自动在独立 Git worktree 中拆解最多 32 路并行子任务，跨 Claude Code、Codex、Antigravity 与 pi 协同执行。默认「只看我和负责人」折叠内部流转；执行机离线时支持将整支团队迁移到另一台电脑。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>03 · 主 Agent 总控与「需要我决策」</h3>
      告别在几十个标签页间来回巡视。随时从 6 处入口将对话、文件或多选会话「交给主 agent」（<code>/main-agent</code>），联动内置 Issues 与外部待办；平时静默折叠无事发生的后台巡检，只在需要你拍板或审批时点亮<strong>汇报板</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>04 · Projects 跨机共享记忆</h3>
      把跨机器、跨仓库的对话、团队与终端归入同一项目：一次编写 Markdown 项目说明，支持的会话首轮可沿用；Agent 通过追加式日志沉淀关键决定（decision）与交接（handoff），绝不唤醒空闲会话，也不污染 Git 历史。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>05 · Artifacts v2 与多人接手协作</h3>
      Agent 发布的交互式 HTML 面板、架构图、SVG 与报告直接在独立源 CSP 沙箱中实时渲染，保留 20 个历史版本并支持生成可撤销的 <code>/a/</code> 分享链接；会话、单终端与整项目支持脱敏 <code>/s/</code> 只读链接、实名共聊与限时受审的 <strong>Can operate</strong> 终端接手。
    </td>
    <td width="50%" valign="top">
      <h3>06 · 持久 <code>tmux</code> 终端、自动化与插件</h3>
      随时切入真实 <code>xterm-256color</code> 浏览器终端，支持粘贴/拖放文件直传目标机（8 MB 上限，不自动回车）；内置带零成本前置检查（Precheck）的定时/事件 <strong>Automations</strong>，以及逐权限人工审批的本地 <strong>Web Plugins v1</strong>。
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>07 · 组织协作、人 × Agent 混合群聊与三层全局上下文</h3>
      在个人资料里预览头像、状态和当地时间。点开群聊信息可一起编辑头像和公告、搜索成员，移出前会再次显示姓名。
      点群名可以复制群聊链接给有权限的成员，也可以在浏览器新标签页中单独打开群聊。点通知或引用可回到原消息。浏览历史时新消息保留未读，回到底部再确认。
      左侧按群名、未读或 @我 筛选，右侧对话。拖动边缘调宽度，收起左栏只看当前群。手机点返回切群。
      通过 <code>/join/&lt;slug&gt;</code> 加入组织。直接分享会话或项目、按能力找同事的 Bot 提问，或调试自己的 Bot。点回复提醒可直接查看结果和追问，分享时可指定个人。需要群聊和团队任务时，在「待办 → 更多功能」开启。在侧栏「组织 Bot 会话」查看执行记录。请将 Bot 所在机器升级到 CLI 0.2.271，隔离只读和委派任务的个人上下文。详见 <a href="docs/org-collaboration.md">组织协作指南</a>。
    </td>
  </tr>
</table>

## 真实工作台一览

<a href="https://veryhappy.dev/welcome">
  <img src="docs/screenshots/lead-workspace.png" width="100%" alt="Very Happy 真实工作台：项目树侧栏、折叠后的负责人对话与结构化工具结果卡（脱敏数据）">
</a>
<p align="center"><sub>项目树侧栏 · 多机器多 AGENT 结构化对话 · 「只看我和负责人」视图</sub></p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/teams-overview.png" width="100%" alt="Very Happy Teams 在隔离 Git worktree 中协调多位并行队友">
      <p align="center"><sub><strong>VERY HAPPY TEAMS</strong> · 多 AGENT 并行分工与验收</sub></p>

从会话列表标题切换分组、状态与归档，在「更多」里调整常驻入口。宽屏点击对话上方的 Issue 编号，就能在右侧对照任务和文件改动。手机首页可以直接向在线的主 Agent 提问，原会话的草稿会保留。

[查看关联任务和本地测试结果](docs/screenshots/workbench-chat.png) · [查看手机任务列表](docs/screenshots/workbench-issues.png) · [查看自动化设置](docs/screenshots/workbench-automation.png)
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/main-agent-briefing.png" width="100%" alt="全屏主 Agent 协调会话与右侧「需要我决策」汇报板">
      <p align="center"><sub><strong>主 AGENT 与汇报板</strong> · 只在需要拍板时找你</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/projects-context.png" width="100%" alt="项目页：共享项目说明、决策交接日志与跨机器会话">
      <p align="center"><sub><strong>PROJECTS 项目</strong> · 共享指令与决策日志</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/workspace.png" width="100%" alt="持久 tmux 浏览器终端与右侧远程文件源码预览">
      <p align="center"><sub><strong>持久 TMUX 终端</strong> · 远程文件浏览与 CLAUDE 镜像</sub></p>
    </td>
  </tr>
</table>

### 高效时用结构化对话，必要时直达真实终端

终端工具栏可开启沉浸模式，手机端从「更多」进入。选择「复制命令行接入命令」并在同账号的另一台机器运行，或使用 `very-happy terminal list` 和 `very-happy terminal attach 机器ID/终端ID`。两端均需 CLI 0.2.273+，共用同一个 shell 和窗口尺寸，按 `Ctrl+]` 断开并保留进程。

终端是兜底兼容层。它通过 xterm.js 转发真实的 `tmux` 持久 TTY（`TERM=xterm-256color`），无论对面是编程 Agent 还是 `vim`、`lazygit`、`htop`、`ssh`、数据库控制台等任意常见文本 TUI 都能直接使用（sixel / Kitty graphics 等终端专属图形扩展不在兼容承诺内；未装 `tmux` 时自动退回非持久直接 shell，可选 Claude 终端双向镜像需 `tmux` 3.2+）。

把截图粘贴进浏览器终端或直接拖入文件：你所选的云端或自托管服务器作为可信中继完成有界传输（单文件上限 **8 MB**），原子落盘至目标机器的 `~/.happy/uploads/terminal/`，并把按目标 shell 安全转义好的路径贴到光标处——**绝不替你按回车执行**。

<a href="https://veryhappy.dev/welcome#workspace">
  <img src="docs/screenshots/file-handoff.png" width="100%" alt="浏览器终端 8 MB 剪贴板与拖放文件直传">
</a>

## 为什么选择 Very Happy？

| 日常痛点 | Very Happy 如何替你承接 |
|---|---|
| “一个大目标能拆成好几块独立的活，单线程太慢。” | Team 负责人在隔离 Git worktree 中并行调度 Claude Code、Codex、Antigravity（`agy`）与 pi，把改动 Diff 与验证证据汇回一处供你验收。 |
| “我的几台开发机、服务器上的 Agent 和终端到处散着。” | 一个账号下的项目树侧栏、主 Agent 与任务看板汇总所有机器的会话、共享项目记忆与「需要我决策」收件箱。 |
| “结构化聊天很清爽，但有时我必须亲手碰真实命令行。” | 平时享受工具卡片、Diff、Artifacts 与运行中 Steer，需要底层控制时一键切回持久、原汁原味的 `tmux` 终端。 |
| “一离开电脑桌，正在跑的任务就断了线。” | 响应式 Web 与手机主屏 PWA 让对话、终端、文件、Artifacts 预览、完成推送与一键权限审批随时在手边。 |
| “远程控制工具必须符合我自己的安全与运维边界。” | 想省事直接用 Very Happy Cloud；需要完全掌控运营方、数据存储、访问策略与备份时，一键 Docker 自托管同一套 MIT 开源栈。 |

### 与单厂商远程、桌面 IDE 和原生手机壳的区别

| 维度 | Very Happy | 单厂商官方远程 | 桌面 Electron Worktree IDE | 应用商店手机壳 |
|---|---|---|---|---|
| **主力工作界面** | Web-First 与免商店 PWA，桌面/平板/手机同权，Service Worker 秒级更新 | 绑定单一厂商的次级远程入口 | 本地重型桌面客户端为主，手机仅作附属遥控器 | 原生 App 受应用商店审核与 OTA 延迟影响 |
| **真·Work Anywhere** | 一个账号汇聚笔记本、Linux 开发机与 GPU 服务器，合上笔记本任务照跑 | 云沙盒拿不到内网 VPN/GPU，或单宿主机绑死 | 强绑定单台本地机器或需手动切主机 | 单机扫码配对为主，缺少跨机器工作记忆 |
| **多 Agent 与审批** | 6+ 主流 Agent 原生对等，复用自有订阅，手机端结构化权限与追问卡片 | 锁死单一厂商订阅 | 常默认 `--dangerously-skip-permissions` 裸奔或退化为终端敲字 | 运行时覆盖与细粒度权限能力有限 |
| **终端持久性** | 真实 `tmux` 控制模式（daemon 升级不杀进程，本机可 `tmux attach`）+ 8 MB 文件直传 | 无远程终端，或随宿主会话断开 | 守护进程直管裸 PTY，服务重启即丢进程 | 缺少多标签 `tmux` 控制模式与文件直传 |
| **编排、产物与数据** | 跨厂商 Teams、Projects 记忆、主 Agent 汇报板、Artifacts v2 沙盒与反馈回流 | 侧重单会话交互 | 擅长本地并行 Worktree 与 PR 状态栏，依赖人工巡检标签页 | 无 Teams、Projects、Artifacts 沙盒与回流闭环 |

## 一条命令连接第一台机器

在已安装受支持 Node.js（20.19+、22.13+ 或 24+）的 macOS 或 Linux 机器上，用一条可审计、**不调用 `sudo`** 的引导命令完成 CLI 安装、诊断、浏览器配对与后台 daemon 启动：

```bash
(
  set -eu
  vh_installer=$(mktemp)
  trap 'rm -f "$vh_installer"' \
    EXIT HUP INT TERM
  curl -fsSL \
    https://veryhappy.dev/install.sh \
    -o "$vh_installer"
  sh "$vh_installer"
)
```

脚本会先完整下载到随机临时文件（执行后自动清理），校验 Node.js 版本，锁定并安装 npm `latest` 对应的精确 `very-happy-cli` 版本，运行不读取任何密钥明文的 `very-happy doctor`，拉起一次性网页配对确认，并启动后台 daemon（本地执行 `sh ./install.sh --dry-run` 可完全离线预览每一步命令）。

<details>
<summary><strong>更喜欢分步手动安装？</strong></summary>

```bash
npm install --global very-happy-cli
very-happy doctor
very-happy auth login
very-happy daemon start
```

批准刚才由你本人发起的配对请求后，打开 [veryhappy.dev](https://veryhappy.dev) 即可选择这台机器开启对话或终端。

</details>

<details>
<summary><strong>想要 Docker 自托管？</strong></summary>

在你的 HTTPS 反向代理后启动完整的 Server + Web 镜像，再将机器侧 daemon 指向它即可：

```bash
# 1. 生成并妥善保存持久化主密钥（务必随 /data 一并备份）
export HANDY_MASTER_SECRET="$(openssl rand -hex 32)"

# 2. 在本机回环端口启动预构建 Server + Web UI（外部访问请经由 HTTPS 反向代理）
docker run -d --name very-happy-server --restart unless-stopped \
  -p 127.0.0.1:3005:3005 \
  -e HANDY_MASTER_SECRET="$HANDY_MASTER_SECRET" \
  -e SIGNUP_MODE=invite \
  -e SIGNUP_INVITE_CODES='<bootstrap-code>' \
  -e SIGNUP_MAX_ACCOUNTS=10 \
  -v very-happy-data:/data \
  ghcr.io/mereithhh/very-happy-server:latest
curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:3005/health

# 3. 用邀请码注册完首个管理员账号后，保留相同的 HANDY_MASTER_SECRET 与数据卷，
#    删除 SIGNUP_INVITE_CODES 并以 SIGNUP_MODE=closed 重建容器。

# 4. 将机器配对到你的自托管实例
export HAPPY_HOME_DIR="$HOME/.very-happy-selfhosted"
export HAPPY_SERVER_URL=https://vh.example.com
export HAPPY_WEBAPP_URL=https://vh.example.com
very-happy auth login && very-happy daemon start
```

连接不同中继请分别指定独立的 `HAPPY_HOME_DIR`。完整说明见 [自托管部署指南](docs/deployment.md) 与 [配置参考](docs/configuration.md)。

</details>

## 支持的 Agent 与运行环境

在 **设置 → 主 Agent** 选择机器、执行器和账号。Claude Code、Codex、Antigravity 和 DeepSeek Harness 都支持主对话、派工、团队、组织 Bot、Issue 和自动化。命令行可用 `very-happy main-agent start codex`，替换空闲主对话须加 `--new`。展开会话信息可以核对运行程序、模型、权限与工具。

在机器页可直接选执行器和账号。迁移主对话时，先检查目标机器支持的执行器，再选该机器的账号，旧机器上的任务会保留。Antigravity 和 DeepSeek Harness 的文件变更与测试结果以工具实际回报为准。若只提供路径，网页只列出文件名。[显示与兼容规则](specs/2026-12-runner-display.md)

Codex 的 `--profile` 和 `--worktree` 用于本地启动。Antigravity 使用原生分支。DeepSeek 可以用 `very-happy spawn --fork-context <会话ID> --prompt "继续检查"` 在原目录开新会话，带入最近最多六轮已完成的对话文本，共用文件。网页会先展示可编辑草稿。两者的优先发送会尝试中断当前轮，已完成的操作仍然保留。[兼容性测试与同机比较](specs/2026-12-first-class-agents.md#复验)

在网页端任意在线机器页面点击 **安装 / 更新**，即可将 Claude Code、Codex、Gemini CLI 或 pi 一键装入用户态 npm 目录（绝不调用 `sudo`），也可直接使用本机已有环境：

| Agent / 界面 | 状态 | 核心能力 |
|---|---|---|
| **Claude Code** | 一等公民 · 内置 SDK | 结构化对话、工具/Diff 卡片、实时切权限、子代理、`/btw` 侧聊、运行中 Fork、导入本机历史、可选 `tmux` 3.2+ 终端双向镜像、Teams 与主 Agent |
| **Codex** | 一等公民 · App-server | 原生 runner、标准/扩展上下文切换、运行中 Steer、带附件编辑/重试、`/btw` 侧聊、运行中 Fork、自定义 API 账号、独立 worktree 与 Teams |
| **Antigravity (`agy`)** | 一等公民 · 原生 ACP | 独立进程 ACP（`agy acp`）、本机 Google 登录或按会话自定义 `agy-api` 密钥/网关、原生 `session/fork`、实时切权限、工具/Diff 卡与 Teams 协作 |
| **Gemini CLI** | 一等公民 · ACP | 流式 `--acp` 守护会话、`geminiSessionId` 恢复、默认模型选择与自定义 `gemini-api` 账号 |
| **pi** | 一等公民 · 托管 RPC/ACP | 运行中 Steer、扩展问题卡、子代理卡片、模型与思考档位选择、崩溃/归档恢复、终端工具桥接与 Teams 协作 |
| **DeepSeek Harness (`dsh`)** | 已上线 · 内置 ACP | 基于 Node 24.9+ 运行 `@deepseek-ai/dsh`，支持按机器配置 API key 或自定义网关与约 80% 占用时自动上下文压缩 |
| **OpenClaw** | 已上线 · 本地 Gateway | 通过 OpenClaw 原生协议连接本机已配置的 gateway |
| **通用 ACP（`opencode` / 自定义）** | Beta · Stdio ACP | 通过 `very-happy acp` 接入 `opencode` 或任意兼容 Agent Client Protocol 的 stdio 命令 |
| **任意 `xterm-256color` TUI** | 通用兜底 · `tmux` 终端 | 持久运行 `vim`、`lazygit`、`ssh`、各类 REPL 与常规命令行工具 |

<details>
<summary><strong>各 Agent 本机配置要点（Antigravity、pi、DeepSeek Harness、Claude 终端镜像）</strong></summary>

- **Claude Code**：在启动 daemon 的系统用户环境中配置 `ANTHROPIC_API_KEY`（或 Bedrock / Vertex AI / Foundry），或在网页 **设置 → 模型与账号** 中添加自定义网关账号。若需镜像在 Web 终端里手动敲 `claude` 启动的会话，执行一次 `very-happy install-terminal-hooks`。
- **Antigravity (`agy`) 与 Gemini CLI**：可先在本机完成 Google 登录（`agy acp --login` / `gemini`），也可在 **设置 → 模型与账号** 中添加 `agy-api` / `gemini-api` 密钥与自定义 Base URL。
- **pi**：在网页新建会话弹窗点击 **在此机器安装 pi**（或手动 `npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.33`）。执行一次 `very-happy install-pi-tools` 可让纯终端里的 `pi` 获得自动命名、剪贴板与文件预览能力。
- **DeepSeek Harness (`dsh`)**：在 Node 24.9+ 环境执行 `npm install -g @deepseek-ai/dsh`，随后在 **设置 → 模型与账号** 添加 DeepSeek API Key（仅保存在该机器本地）。使用网关 Key 时再填写对应的 Messages 接口根地址。点击「添加并测试」，新会话会自动跟随最新 Flash。需要固定版本时，展开「模型」填写。

</details>

## 键盘流、触控与移动端 PWA

<p>
  <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd> 全局命令与全量对话内容搜索 &nbsp;·&nbsp;
  <kbd>⌘ P</kbd> / <kbd>@</kbd> 文件查找与引用 &nbsp;·&nbsp;
  <kbd>⌘ ⇧ Enter</kbd> 心流模式 &nbsp;·&nbsp;
  <kbd>⌘ 1–9</kbd> 快速切换 &nbsp;·&nbsp;
  <kbd>⌘ J</kbd> 随手笔记
</p>

macOS 上应用级快捷键统一使用 `Command`，把 `Ctrl+K/J/N/R` 完整留给 readline 与终端原生 TUI。推荐将 Very Happy 安装为桌面或手机主屏 **PWA**：解锁独立窗口快捷键、完成与审批推送通知、折叠屏/手机四边安全区适配、全量 44px 触控菜单与下拉松手重连。详见 [键盘与触控参考手册](docs/keyboard-shortcuts.md)。

### 从会话操作 Chrome

[安装 Very Happy Browser](https://chromewebstore.google.com/detail/very-happy-browser/kmplibijeangjbbjcmkmicjejfcofmml) · [连接与预览指南](https://veryhappy.dev/docs/browser) · [浏览器设置](https://veryhappy.dev/settings/browser)

更新会话和浏览器所在电脑的客户端，新建或重启个人会话。在 **设置 → 浏览器** 开启「按需打开浏览器」，选择电脑，在 Chrome 核对代码并允许站点。之后每个会话需要时会自动打开专用标签页。在 **⋯ → 浏览器** 可分享已有页或接管。

只想看网页时，打开 **⋯ → 网页预览** 即可，无需扩展。在设置中可单独开启对话外链预览。Agent 可运行 `very-happy skill browser` 读取指南。

## 自动化、Web 插件与外部集成

- **[Automations 自动化](docs/automations.md)**：按 Cron / 间隔或本机 `very-happy auto fire <name>` 触发新建会话、续接 Sticky 会话或执行脚本。配置 `--precheck-shell` 后，退出码 `0` 才真正触发，任何非零退出均不唤醒大模型并静默折叠为 `×N`；失败或需拍板事项进入「需要我决策」。
- **[Web Plugins v1 与 AI 造插件 Skill](docs/plugins.md)**：让运行在你电脑上的程序（`very-happy plugin add ./vh-plugin.json`）向工作台注册侧栏徽标、独立子域沙箱面板（`*.p.<host>`）、手机决策卡与会话小组件，每项权限均须人工登录逐条批准（[API v1 规范](docs/plugin-api-v1.md)）。让编程 Agent 加载 [`skills/very-happy-plugins/SKILL.md`](skills/very-happy-plugins/SKILL.md) 几分钟现写专属插件，或直接运行 [官方精选插件画廊](examples/plugins/README.md) 中的 4 个零依赖插件：[Hello Board](examples/plugins/hello-board/)、[GitHub PR Watch](examples/plugins/github-pr-watch/)、[GPU & Job Monitor](examples/plugins/gpu-job-monitor/) 与 [Deploy Approval Gate](examples/plugins/deploy-approval-gate/)。 在**设置 → 插件 → 官方插件**选择运行 CLI 0.2.261 或更新版本的机器，核对权限后点**安装并启用**。使用 CLI 0.2.262 或更高版本时，在**已安装**中点**更新插件**即可使用新版机器资源监控等面板。也可展开手动安装步骤。
- **[CLI、MCP 与 Webhook](docs/channels.md)**：Claude Code、Codex、Antigravity、Gemini CLI 与 pi 受管会话默认注入内置工作区 MCP 工具（`artifact_publish/get/list`、`copy_to_clipboard`、`open_preview` 以及项目/会话工具）；支持配置出站 HTTPS Webhook、外部 `todoProvider` 待办脚本、本机 daemon 派生（`very-happy spawn`），以及跨机器 CLI 查读与发信（`very-happy sessions list/read --machine`、`very-happy send --resume`）。

## 面向研发团队与模型实验室（自托管能力）

自托管部署 Very Happy 时，仓库已内置面向团队治理与自训模型数据闭环的运营能力：

- **企业 OIDC 单点登录与全局模型渠道**：支持对接企业自有 OpenID Connect 身份源（`OIDC_*`，含 PKCE、JWKS 验签与邮箱域名白名单），并通过热加载的 `VH_INSTANCE_CONFIG_FILE` 向成员机器统一下发只读的 `globalModelChannels`——模型网关密钥由 daemon 本地持有，浏览器端永远无法读取。
- **网关请求打标与 RLHF 反馈精准回流**：请求命中企业内部模型网关时，CLI 通过本机代理逐次注入不可伪造的会话 ID 与请求 UUID 请求头，将工程师每轮回答下的 👍/👎 反馈精确对齐网关日志，支持异步 Webhook 转发与管理员导出 JSONL/CSV。
- **非阻塞审计旁路与防提权审批护栏**：内置异步审计发送队列，将消息存储、登录事件、归档/删除与接手协作记录批量推往企业审计接收端；高危工具审批作为一等消息持久化留痕，外部发布审批可通过插件 HMAC 签名回调接入手机端「需要我决策」卡片，`Can operate` 终端接手强制有效期、全量审计与服务端权限上限锁定。

## 架构与显式安全边界

<a href="docs/architecture.md">
  <img src="packages/happy-web-v2/public/architecture/session-data-flow.svg" width="100%" alt="Very Happy 架构：集中式控制面、实测 RTT 区域 Relay 与机器侧 daemon 适配器">
</a>

- **集中控制面 + 实测最低 RTT 区域中继**：账户与历史消息持久化在中央控制服务器，延迟敏感的终端字节流、机器 RPC 与实时会话推送由 daemon 并行探测并锚定实测健康 RTT 最低的区域 Relay（故障时自动回退控制面）。
- **透明的服务端可信模型**：Very Happy 采用**服务端可信架构（server-trusted），不是端到端加密**。你所连接的服务器能够恢复账户密钥并向在线 daemon 中继指令。追求开箱即用可直接使用 Very Happy Cloud；涉及组织敏感资产时，请通过 [自托管部署](docs/deployment.md) 将运营权、存储与访问策略握在自己手中。详见 [安全与隐私模型](docs/security.md)。

## 文档与参与贡献

- **在线文档**：[veryhappy.dev/docs/quickstart](https://veryhappy.dev/docs/quickstart)
- **仓库指南**：[文档总览](docs/README.md) · [快速开始](docs/getting-started.md) · [项目](docs/projects.md) · [Teams 团队](docs/agent-teams.md) · [Artifacts 产物](docs/artifacts.md) · [分享与接手](docs/session-sharing.md) · [自动化](docs/automations.md) · [Web 插件](docs/plugins.md) · [自托管部署](docs/deployment.md) · [产品路线图](docs/roadmap.md)
- **开发与贡献**：[本地开发](docs/development.md) · [贡献指南](docs/CONTRIBUTING.md) · [视觉设计契约](docs/design-language.md) · [安全策略](SECURITY.md)

MIT 开源许可 · 基于 [`slopus/happy`](NOTICE) 深度重构演进，由 [Mereithhh (JoJo)](https://github.com/Mereithhh) 构建维护。
