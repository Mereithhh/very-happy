<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/logo-lockup-dark.svg">
    <img src=".github/logo-lockup-light.svg" height="48" alt="Very Happy">
  </picture>
</p>

<div align="center">
  <a href="https://veryhappy.dev/welcome">
    <img src=".github/readme-hero.svg" width="100%" alt="Very Happy——连接你的机器与 coding agent 的统一工作区">
  </a>
</div>

<p align="center">
  <strong>你的 coding agent 中心。连接多台机器，随时随地继续工作。</strong>
</p>

<p align="center">
  <img alt="开源" src="https://img.shields.io/badge/open_source-public-111820?style=flat-square&labelColor=070a0e&color=2d3b42">
  <img alt="Web 与可安装 PWA" src="https://img.shields.io/badge/client-Web_%2F_PWA-34e2c4?style=flat-square&labelColor=070a0e&color=238b7b">
  <img alt="Node 20、22 与 24" src="https://img.shields.io/badge/Node-20_%7C_22_%7C_24-34e2c4?style=flat-square&labelColor=070a0e&color=238b7b">
  <img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-34e2c4?style=flat-square&labelColor=070a0e&color=238b7b">
  <img alt="Cloud 或自托管部署" src="https://img.shields.io/badge/deploy-Cloud_%2F_self--hosted-788784?style=flat-square&labelColor=070a0e&color=38464d">
</p>

<p align="center">
  <a href="https://veryhappy.dev/welcome"><strong>体验在线工作区</strong></a>
  &nbsp;·&nbsp;
  <a href="#一条命令连接第一台机器">连接机器</a>
  &nbsp;·&nbsp;
  <a href="docs/README.md">阅读文档</a>
  &nbsp;·&nbsp;
  <a href="docs/deployment.md">自托管</a>
</p>

Very Happy 是一个开源 coding agent 中心，把工作站、笔记本和服务器上的会话汇集到
同一个 Web/PWA 工作区。选择机器和 Agent 开始工作，再从电脑、手机或平板查看对话、
操作终端、浏览文件、跟进进展。工作在你的机器上运行，你在哪里都能接着处理。

支持的 Agent 可使用结构化对话，其他本地工具可通过真实终端操作；不同集成提供各自的能力，
终端可运行某个 Agent 不代表它具备同样的结构化支持。每台机器连接一次、保持 daemon 在线，
就能在同一个工作区处理单个对话，也能组织团队协作。

pi 对话（`very-happy pi`，或网页新建会话弹窗里选 pi）通过 [pi-acp](https://www.npmjs.com/package/pi-acp) 适配器运行 pi，所以机器上两者都要装：`npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.33`。daemon 会在五分钟内识别到；缺任何一个时，`very-happy pi` 和新建会话弹窗都会给出要运行的命令。CLI 0.2.181 起也可以直接在弹窗里点 **在这台机器上安装 pi**（机器页也可以对 Claude Code、Codex、Gemini CLI、pi 点「安装 / 更新」）：daemon 只在你点击后，把固定的包装到与 Very Happy 相同的用户级 npm 目录，不会用 sudo。

DeepSeek Harness 对话（`very-happy dsh`，或网页新建会话弹窗里选 dsh）通过 DeepSeek `dsh` 自带的 ACP 服务端运行：在 `node` 版本 24.9 及以上的机器上运行 `npm install -g @deepseek-ai/dsh`。DeepSeek API key 在 **设置 → 模型与账号** 添加（只留在那台机器上，只以 `DEEPSEEK_API_KEY` 交给 dsh 进程），也可以设置在 daemon 的环境变量里。回复按条显示；恢复 dsh 会话时会恢复 dsh 的上下文，但不回放历史。

pi 对话里，「插话（Steer）」可把排队的消息送进正在运行的回合；pi 扩展弹出的选择题（`select`）显示为可直接作答的问题卡片；pi 的子代理运行（`subagent` 工具）与 Claude 一样显示子代理卡片。agent 崩溃或 wrapper 重启后，pi 会话会接回原来的对话；已归档或离线的 pi 会话也能像 Claude / Codex 一样在网页上恢复（限于 CLI 已记录 pi 会话 id 的会话）。

执行一次 `very-happy install-pi-tools`，之后在 Very Happy 终端中直接运行 `pi`，即可加载终端改名、剪贴板复制和文件预览工具；也可用 `very-happy pi --terminal` 临时加载。对话与终端内的「复制与预览记录」可以重开文件、再次复制之前的内容。[工具用法与历史保留范围](docs/channels.md#native-pi-terminal-tools)。


## 最新更新 · 2026 年 10 月 23 日（位置感）

<a href="https://veryhappy.dev/whats-new">
  <img src="docs/screenshots/whats-new-2026-10-23a-zh.webp" width="100%" alt="10 月 23 日更新：侧栏项目树、面包屑、只看我和负责人、工具卡片显示结果，真实界面加示例数据">
</a>

- **项目、团队、成员一棵树**：侧栏「按项目」变成「项目 › 团队 › 负责人 / 成员」的树，每一级都有「需要你」徽标。会话页头、团队页、项目页都有面包屑，团队可以从菜单「换项目…」。
- **只看我和负责人**：负责人会话默认只看你的消息和负责人的回答，成员和系统消息折叠成一行（负责人写的每段话都留在屏上，包括轮中和还在进行的那一轮；最新一批成员消息直接显示预览），「已答 ↗」一键跳到回答。
- **工具卡片能看到结果**：命令输出、文件内容、搜索结果、MCP 返回都能直接看；失败标红，超过 32 KB 截断并注明（需要 CLI 0.2.183）。
- **团队更安静了**：成员空闲不再打断负责人，改为附在下一条团队消息里；空闲满 30 分钟仍未提交才提醒。
- 另外：「按标签」「最近」只列会话、每行带团队或项目 chip；关联其他项目的团队前先确认；推送预览不再打断弹窗和输入；`auto report` 超长字段先截断再发；Mac 上 CLI 自动升级后仍由 launchd 托管（CLI 0.2.183）。

[查看完整更新（含动图）→](https://veryhappy.dev/whats-new) · [全部更新记录](https://veryhappy.dev/changelog)

## 项目：让并行的会话共享背景

**项目**把同一件事的会话放在一起——跨机器、跨仓库、跨 Agent——并给它们同样的起点：你写一次的说明，
agent 可以直接追加的决定 / 发现 / 交接记录，以及谁在做什么的一览。侧栏默认按项目分组（不属于任何项目的
会话按目录归在「未归属」，一键把目录设为项目）。Claude Code、Codex、Gemini、pi 会话的首条消息前会带上
项目说明，有变化时下一轮附一行提示——绝不唤醒空闲会话；无法注入的 harness 会标「未注入」。从项目页、
项目组的 ＋、`very-happy spawn --project <id>` 新建会话，或让派生、fork 出的会话继承父会话的项目。
新建团队默认带一个同名项目，负责人和成员共享项目的说明与记录；在项目页或团队设置里可以关联、更换团队的项目。
Web 终端也能放进项目（行 ⋯ →「移到项目…」，或在项目里「新建终端」），出现在项目页、侧栏项目分组和 ⌘K 的项目筛选里；不会往终端里输入任何内容。
项目的说明、记录和留言存放在服务器上。

## Teams：从一个目标，到并行推进

**Very Happy Teams** 让 Claude Code、Codex 和 pi 围绕一个目标协作：负责人拆分任务，
成员并行推进，再把成果汇总回来供你验收。它沿用已有的对话和机器控制能力，
增加集中展示分工与成果的团队视图。

> “看看这个项目，找出值得改进的地方，组建团队并行推进，最后给我可验收的成果。”

1. **说清目标。** 打开「团队 → 新建团队」，输入你想完成的目标。消息下方显示最近使用的电脑和 Git 项目，可展开修改电脑、项目或 Agent。
2. **让负责人组织工作。** 系统启动负责人并提供官方协作指引；负责人默认只拆解、分派和验收，不亲自写代码；独立任务并行派出，改同一块的工作避开冲突，决定记进团队所属项目，上下文被压缩后也能找回。成员也可继续拆分自己的任务。
3. **并行推进，随时查看。** 从团队概览进入成员对话，查看任务进展、提交的结果与代码变化。
4. **验收成果。** 检查结果，接受或退回修改；回收会保留未合并代码，不把进程退出当成任务完成。

![Very Happy Teams：目标交给负责人，成员并行工作，结果汇总后验收](packages/happy-web-v2/public/architecture/agent-teams.svg)

团队功能需要账号已获启用，并连接兼容且在线的 daemon。
网页创建团队无需手动安装 skill；已有托管对话也可从「更多」中组建团队。
每个团队当前在同一账号的一台执行电脑上运行，可配置默认 Agent、模型和并发工作数。
普通对话和终端照常使用，团队协作按需开启。跨机器自动路由尚未提供。

**[开始使用 Teams](docs/agent-teams.md)** · [了解协作架构](docs/architecture.md) · [连接第一台机器](#一条命令连接第一台机器)

## 自动化：让 Agent 按时或按事件开工

**自动化**把一个触发器和一个动作绑定到你的一台电脑上：触发器可以是带时区的 cron、固定间隔、一次性时刻，或“仅触发器”（由事件触发）；动作可以是在某个目录新建 Agent 会话、把 prompt 发进已有会话，或运行一个脚本。可以在网页（侧边栏「自动化」）、终端（`very-happy auto create`）或托管会话里（`automation_*` MCP 工具）创建。每次运行都有记录，任务看板顶部的「需要我决策」区汇总失败、超时或在等你输入的运行——打开会话、确认、再跑一次或取消。

```bash
very-happy auto create --name daily-inventory --cron '0 9 * * 1-5' --tz Asia/Singapore \
  --spawn-dir ~/work --prompt-file prompts/inventory.md
very-happy auto fire on-mention --payload-json '{"conversationId":"c9","text":"hi"}' --dedupe-key msg-123
```

自动化按服务器门控（`VH_AUTOMATIONS_ENABLED=true`），只在你指定的那台机器上运行，不会自动跨机器路由。

**[自动化指南](docs/automations.md)** · [CLI 与 MCP 契约](docs/channels.md#automations-scheduled-and-triggered-runs-feature-gated)

> [!TIP]
> **把 Web/PWA 当作日常工作区。** CLI 只需安装一次，用来配对机器并启动后台 daemon。
> 之后仅在诊断、自动化、恢复或明确需要本地启动时回到 CLI，而不是被迫维护第二套界面。
> daemon 仍然是必需的：Web-first 是交互选择，并不代表纯浏览器架构。

> [!NOTE]
> **选择适合你的部署方式。** Very Happy Cloud 提供最快的多设备接入；自托管则让你掌控
> 运营方、访问策略、存储与备份。敏感环境请先阅读[隐私与安全模型](docs/security.md)。

## 你的日常工作区

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>结构化交互</h3>
      无需一直盯着终端界面，也能查看消息、工具调用、Diff、权限、用量与恢复状态。目前
      Claude Code 的结构化集成最深入。
    </td>
    <td width="33%" valign="top">
      <h3>通用 TTY</h3>
      在 tmux 托管的 TTY 中运行普通的 xterm-256color 文本程序。重新连接同一进程、保留并
      搜索回滚记录、浏览文件，并使用针对触屏优化的终端控制；编码 Agent 并非必需。
    </td>
    <td width="33%" valign="top">
      <h3>Web-first</h3>
      默认使用响应式 Web/PWA：在桌面开始工作，用手机查看进展，回来时无需重新拼凑上下文。
      可选的 Claude 专属镜像还能在手动启动的 TUI 与结构化对话之间切换。
    </td>
  </tr>
</table>

终端是兼容层。它转发真实 TTY，并不关心另一端是什么品牌、甚至是什么类别的程序。某个工具能在
终端运行，并不意味着它会自动暴露 Claude 风格的结构化事件。持久终端需要 `tmux`；可选的
Claude 镜像需要 tmux 3.2 或更新版本。没有 tmux 时，Web 终端会退回到不持久的直接 Shell。

浏览器终端声明 `TERM=xterm-256color` 并通过 xterm.js 渲染。普通文本 TUI 是兼容目标；
sixel/Kitty 图形及其他终端专属扩展不保证可用。

<a href="https://veryhappy.dev/welcome">
  <img src="docs/screenshots/workspace.png" width="100%" alt="使用脱敏数据展示的 Very Happy 生产界面：会话侧栏、真实运行终端与文件预览">
</a>

<p align="center"><sub>真实产品 UI 契约 · 脱敏数据 · 侧栏 + 终端 + 文件预览</sub></p>

### 从剪贴板直达目标机器

将截图粘贴或把文件直接拖入 Very Happy 浏览器终端。daemon 会在所选机器的
`~/.happy/uploads/terminal/` 下接收文件，随后在光标处插入按该 daemon 默认 Shell
正确引用的路径。你选择的 Cloud 或自托管服务器是这次受限传输所信任的中继；系统不会替你
按下回车。Windows 原生路径插入需要使用当前版本 daemon，以便 Web 客户端区分 cmd 与
PowerShell。

```text
手机 / 电脑剪贴板  ── 所选部署 ──> 目标机器
拖入的文件或截图                   ~/.happy/uploads/terminal/…
                                             │
                                             ╰─> 在光标处插入 Shell 安全引用的路径
```

<a href="https://veryhappy.dev/welcome#proofs">
  <img src="docs/screenshots/file-handoff.png" width="100%" alt="使用真实终端 UI 契约和脱敏本地演示数据展示的 Very Happy 文件交接">
</a>

<p align="center"><sub>粘贴或拖放 · 有边界的机器 RPC · 原子写入目标文件 · 不自动执行</sub></p>

终端文件交接上限为 8 MB，采用有界分块传输，并显示进度或错误。旧 daemon 仍使用此前的小文件
路径；如需传输较大文件，请升级 CLI 并重启 daemon。文件会经所选部署中转到目标机器，请按
环境要求选择 Cloud 或自托管。

## 为什么选择 Very Happy？

| 现实阻力 | Very Happy 如何替你承担 |
|---|---|
| “这个目标里有好几块可以并行的工作。” | 负责人可以把任务委派给 Claude Code、Codex 和 pi 成员，进展与提交的结果集中在一个团队视图里。 |
| “我的 Agent 和终端散落在好几台机器上。” | 一个账号侧栏与任务看板聚合所有会话和注意力状态，默认按项目分组，也可按标签或不分组（不属于任何项目的会话按目录归在「未归属」）；新任务由你指定机器与 Agent。 |
| “结构化对话很好用，但有时我必须操作真实工具。” | 保留 SDK 驱动的 Claude，同时在需要时进入持久、未经改造的 Agent TTY/TUI。 |
| “离开桌面后，工作状态就看不清了。” | 响应式 Web/PWA 让对话、终端、文件、任务、通知与决策始终可达。 |
| “远程控制必须符合我的运维方式。” | 用 Very Happy Cloud 快速开始，或在自己掌控的环境部署同一套开源栈。 |

理念很直接：高层操作更快时就停留在高层，必须接触真实机器时就下潜，并让界面尽可能承担
运行上下文。普通文本 TUI 继续兼容，命令面板保留键盘速度，有边界的文件交接把本地文件送到
指定机器，同时不会自动运行命令。

## 一条命令连接第一台机器

在 macOS 或 Linux 上，Cloud 托管路径可以用一条命令安装 CLI、执行诊断、打开一次性的浏览器
授权流程并启动分离运行的 daemon：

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

在涉及信任的地方，引导脚本刻意保持朴素。它会：

1. 检查是否存在受支持的 Node.js 运行时；
2. 只解析一次 npm `latest` 标签，验证后安装该精确版本的 `very-happy-cli`；
3. 运行 `very-happy doctor`，且不会有意读取提供商凭据的值（分享前仍应检查全部诊断输出）；
4. 打开正常的短时 Web 授权流程；
5. 运行 `very-happy daemon start`，让机器真正上线。

命令会先把完整脚本下载到随机临时文件，执行后删除。它不会调用 `sudo`、安装 tmux、写入
提供商凭据、启用 Claude hooks，或隐藏“可信中继”警告。线上脚本可能随 Web 发布变化；如需
可审计路径，请下载[纳入版本控制的脚本](packages/happy-web-v2/public/install.sh)，比对后再运行
本地文件。离线、无写入的预览方式是：

```bash
sh ./install.sh --dry-run
```

连接终端型 Agent 不需要 Claude 凭据。若要使用结构化 Claude，请在 daemon 的启动环境中配置
受支持的提供商凭据。如果引导脚本启动 daemon 后才添加凭据，请重新加载环境：

```bash
very-happy daemon stop && very-happy daemon start
```

<details>
<summary><strong>更喜欢完全手动安装？</strong></summary>

```bash
npm install --global very-happy-cli
very-happy doctor
very-happy auth login
very-happy daemon start
```

只批准由你刚刚发起的机器请求。随后打开 [veryhappy.dev](https://veryhappy.dev)，选择已连接
机器并创建第一个会话。

</details>

### 机器要求

| 要求 | 状态 | 原因 |
|---|---:|---|
| Node.js 20.x 中的 20.19+、22.x 中的 22.13+，或 24+，并带 npm | 必需 | 运行 CLI 与 daemon |
| Agent 提供商/运行时 | 取决于 Agent | 结构化 Claude 使用内置 Agent SDK 与提供商凭据；原生终端及其他适配器需要本地命令或网关 |
| `tmux` | 推荐 | 浏览器断开后保持真实 Web 终端继续运行 |
| `tmux` 3.2+ | 可选 Claude 镜像需要 | 提供“终端 → 结构化交接”所需的创建时环境标记 |

第一次使用结构化 Claude 时，请为运行 daemon 的同一操作系统用户与启动环境配置
`ANTHROPIC_API_KEY`，或受支持的 Bedrock、Vertex AI、Foundry 环境。`very-happy doctor`
只报告凭据来源类别。详见[配置说明](docs/configuration.md#claude-credentials-for-structured-sessions)。

默认情况下，提供商凭据留在本机。`very-happy connect` 是单独的显式流程：它会把你选择的
OpenAI、Anthropic 或 Gemini OAuth 凭据保存到所选部署，以供从 Web 启动的集成使用；目前主要
用于 Gemini 路径。

### 自托管的首次连接

先部署中继并启用 HTTPS，然后在启动 daemon 的环境中保留以下三个端点变量：

```bash
export HAPPY_HOME_DIR="$HOME/.very-happy-relay.example.com"
export HAPPY_SERVER_URL=https://relay.example.com
export HAPPY_WEBAPP_URL=https://relay.example.com

npm install --global very-happy-cli
very-happy doctor
very-happy auth login
very-happy daemon start
```

每个中继使用独立的 `HAPPY_HOME_DIR`。Token 与机器 ID 属于签发它们的中继。受支持的公开
自托管路径是仓库中固定版本的 Docker 构建，而不是上游维护的 `happy-server-self-host` npm
包。详见[自托管](docs/deployment.md)。

> **自托管升级注意（2026-10-26，breaking）：** `TRUST_PROXY` 不再接受跳数（例如
> `TRUST_PROXY=1`），配置成数字时服务端会拒绝启动。请改为反向代理连到服务端时的 IP/CIDR，
> 例如 `TRUST_PROXY=172.18.0.1`。详见[升级说明](docs/upgrading.md#2026-10-26-trust_proxy-no-longer-accepts-a-hop-count-b-820)。
> 内置网页端现在强制执行内容安全策略（CSP），反向代理注入的脚本失效时可设 `CSP_MODE=report-only`；
> 另请给 Docker 容器加日志大小上限（[升级说明](docs/upgrading.md#2026-10-26-content-security-policy-enforced-log-size-limits-b-825-b-827)）。

## 像思考一样快

<p>
  <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd>
  &nbsp; 命令面板 &nbsp;·&nbsp;
  <kbd>⌘ 1–9</kbd> / <kbd>Ctrl 1–9</kbd>
  &nbsp; 切换可见工作 &nbsp;·&nbsp;
  <kbd>⌘ J</kbd> / <kbd>Ctrl J</kbd>
  &nbsp; 笔记
</p>

命令面板是唯一的搜索入口：`Command/Ctrl+K`、`Command/Ctrl+Shift+F` 和侧栏“搜索”打开的都是它。
它搜操作、项目、团队、对话、终端，以及每台在线机器上的对话内容，点命中片段直接打开到那条消息。
空格分隔的每个词都要命中（可以落在不同字段）；标题命中排最前，其次是项目、团队、负责人、成员和分享者，
再是标签，最后是机器和目录，同档按最近活跃；不是靠标题找到的结果，第二行会写明命中原因。已保存 Prompt
使用 `Command/Ctrl+.`。

Very Happy 保留终端肌肉记忆：在 macOS 上，`Ctrl+K/J/N/R` 仍交给 readline 与真实 TUI。
浏览器保留的新建/关闭快捷键只有在平台把它们交给已安装 PWA 时才有效；普通标签页使用明确的
`Alt+N` 与 `Alt+W` 作为后备。详见[键盘与触控参考](docs/keyboard-shortcuts.md)。

## Agent 支持

| 适配器 | 状态 | 体验 |
|---|---|---|
| Claude Code | 已交付 · 集成最深入 | 内置 Agent SDK 结构化会话；原生 Claude TUI；可选 Claude 专属终端镜像 |
| Codex | 已交付 | 独立 Codex 会话路径与原生终端访问 |
| Gemini | Beta · 已实现 | Agent Client Protocol 后端与预设 |
| OpenCode | Beta · 已实现 | 基于本地 stdio 的 ACP 兼容预设 |
| 自定义 ACP 命令 | Beta · 已实现 | 面向兼容 Agent Client Protocol stdio 端点的通用运行器 |
| OpenClaw | 已交付 | 使用自己的本地网关适配器，而非 ACP |
| pi | 已交付 · 经 pi-acp | 基于外部 pi-acp 适配器的 ACP runner：结构化对话、插话进正在运行的回合、问题卡片、子代理卡片、由 Very Happy pi 扩展执行的权限模式、崩溃或重启后接回对话；也支持 Teams 与原生终端工具 |
| DeepSeek Harness（dsh） | Beta · 已实现 | 使用 dsh 自带的 ACP 服务端（`dsh --profile acp`）：结构化对话、工具卡片、停止、恢复（恢复 dsh 上下文，不回放）、模型与推理强度选择、DeepSeek API key 账号、上下文占用（CLI 0.2.227+）；模型支持时可发图片，停止期间的消息恢复后送达，可用于自动化和项目账号（CLI 0.2.228+）。回复按条显示，不逐字流式；不支持计划模式、斜杠命令和其他文件附件；`/compact` 由 Very Happy 直接答复（dsh 在约 80% 时自动压缩）；不支持编辑、删除、重试和分叉（dsh 不能截断或分叉自己的历史）。需要 Node.js 24.9+ |
| 提供商感知路由 | 路线图 | 跨提供商子任务协作，并非已交付功能 |

Agent Client Protocol 与同样缩写为 ACP 的旧 Agent Communication Protocol 并不相同。
某个 Agent 能在终端中运行，不代表它拥有与 Claude 对等的结构化体验。

## 今天已经交付的能力

- 结构化 Claude 对话：工具调用、Diff、权限、用量、附件与恢复。
- 真实 tmux 浏览器终端：重连、回滚记录、搜索、移动端输入、归档会话、文件访问与自动恢复。
- 在不分组的侧栏列表，点行尾 ⋯ 或在触屏上长按，可在同一优先级内调整顺序，也可在行菜单中「复制标题」。
- [项目](docs/projects.md)：侧栏按项目分组，项目里的会话开局就带共享说明和已做的决定，项目页一览各会话状态；`very-happy spawn --project`。
- [产物](docs/artifacts.md)：agent 把 HTML、Markdown、SVG 或图片文件发布成账号里的页面（`artifact_publish` 或 `very-happy artifact publish`）；从聊天卡片、会话「产物」tab 或 `/artifacts` 在任何设备打开，保留最近 20 个版本，可建能撤销的公开链接；页面在沙箱里渲染，不能联网（CLI 0.2.235）。
- 一个搜索入口（`Command/Ctrl+K`，`Command/Ctrl+Shift+F` 同一面板）：一处搜命令、标题、项目、标签和每台在线机器上的对话历史，点命中片段直接打开到那条消息。
- 消息框里的 `@` 文件引用，以及可编辑草稿：Agent 写给你去发的文案可以就地修改、复制，下一条消息会把最终版本交回给 Agent；草稿上的「发送」等同回复「发」，真正的发送仍由 Agent 按自己的规则执行。
- 会话菜单里的 **收尾** 和 **交接给…**（输入框里也可以用 `/wrapup`）：agent 按你的收尾模板（设置 → 快捷指令）作答，汇报板出卡片，列出摘要、文件、提交和待确认项，在卡片上直接归档；交接会把带产物路径的摘要送到你任何一台机器上的另一个会话，确认送达后才归档源会话。脚本和 agent 用 `very-happy sessions wrapup|handoff`，或 `session_wrapup` / `session_handoff` 工具（[说明](docs/channels.md#sessions-wrapup--handoff--收尾-and-交接-b-915)）。
- 就地批注：选中消息里的文字，点「引用」旁边的「批注」，就在原处写批注；原文留编号标记，输入框上方只显示「N 条批注」，下一条消息把原文摘录和批注一起带给 Agent。草稿只存在本浏览器，发送后清空。
- 分叉 Claude / Codex 会话：页头 ⋯ 里的 **分叉会话** 带着完整对话开新会话；自己消息下的 **从这里分叉** 只保留这条之前的内容，并把这条消息填进新输入框，改完再发。Agent 还在工作时也能分叉：正在进行的这一轮不带进新会话，它的消息预填进输入框。分叉出的会话可一键回到原会话。
- 机器文件浏览器：预览文本、Markdown、图片、PDF 与 Excel/CSV 工作表；可下载原文件（最大 50 MiB）、复制文本或路径，并把 Agent 输出里可点击的预览固定到工作区。工作表预览在浏览器 worker 中本地运行（10 MiB；每个文件最多 50 个工作表，每个工作表最多 500 行、100 列）。
- 剪贴板及拖放文件交接：8 MB 上限、有界分块、上传反馈、插入引用后的路径且不自动执行。
- 任务看板、todo provider 命令、笔记、通知、Web Push 与 HTTPS 账户 webhook（接收端临时故障会自动重试，送达情况见 **设置 → 诊断**）。
- 按机器和 agent 自定义模型与 provider：在 **设置 → 模型与账号 → 本机配置** 或模型选择器底部的 **自定义…** 里，把 base URL、API key（或环境变量引用）和模型写进那台机器上 Claude Code / Codex / Gemini / pi 自己的配置文件；pi 模型可顺手写上下文窗口（如 `glm-5.3 200k`），上下文指示据此计算，不再按 pi 默认的 128k 误报；写入前预览脱敏 diff，自动备份、可回滚（[说明](docs/configuration.md#custom-models-and-providers-b-688)）。临时用一次的话，Claude / Codex 模型选择器里的 **输入模型名…** 只对当前会话生效，并记住最近输入的 3 个。
- 机器网页面板：在机器本地 settings.json 声明 noVNC、浏览器 dashboard 等页面，在会话工作区和机器页直接打开；Agent 可用 `request_human` 叫人介入，推送直达面板（[配置说明](docs/configuration.md#machine-web-panels-and-needs-you-b-510)）。
- [网页插件](docs/plugins.md)（逐步开放中）：你电脑上的程序可以在网页里加侧栏角标、整页面板、决策卡和会话挂件，每一项权限都由你在网页上批准（[API](docs/plugin-api-v1.md)、[示例](examples/plugins/hello-board/)）。
- Claude 驱动的协调器：文本输入、会话感知、在所选机器上调度；配置兼容语音服务后可使用语音输入。
- 免密码邮箱验证码与 Google 登录、可选密码兼容、可配置注册/容量控制、托管公共中继与生产级自托管。
- 移动端友好、可主动安装的 PWA，无需应用商店。

可选的 Claude 终端镜像是显式且可撤销的：

```bash
very-happy install-terminal-hooks
# 之后只移除 Very Happy 写入的条目：
very-happy install-terminal-hooks --remove
```

它会修改 `~/.claude/settings.json`（或 `$CLAUDE_CONFIG_DIR/settings.json`），但不会删除其他
hooks。普通 SDK 驱动的 Claude 会话不需要它。

### MCP 交接：让本地成果出现在你面前

Very Happy 会向托管会话注入一个小型 MCP 能力面，让 Agent 不只是在终端多打印一行：它可以
把文字送到浏览器剪贴板、在 Web 预览中打开生成文件、维护有用的会话标题并上报进度。具体工具
会随运行路径而变化：

| 运行路径 | 今天已交付的 MCP 工具 |
|---|---|
| 基础托管 Claude 会话 | `change_title`、`copy_to_clipboard`、`open_preview`、`report_progress`、`request_human`、`request_idle_restart`、`artifact_publish`、`artifact_get`、`artifact_list` |
| 托管 Codex / Gemini / ACP 桥接 | `change_title`、`copy_to_clipboard`、`open_preview`、`report_progress`、`request_idle_restart`、`artifact_publish`、`artifact_get`、`artifact_list` |
| Assistant/meta-agent 变体额外能力 | `sessions_list`、`session_read`、`session_send`、`session_spawn`、`session_kill`、`session_archive`、`terminals_list`、`terminal_read`、`terminal_send`、`memory_update`、`journal_append` |
| 主 agent（不在团队里的 assistant）额外能力 | `teams_list`、`lead_delegate`、`lead_message`、`issue_list`、`issue_create`、`issue_assign`、`issue_comment`、`todo_list`、`todo_add`、`todo_complete`、`project_list`、`project_context`、`project_note`、`session_wrapup`、`session_handoff`、`session_restart`、`owner_board_*`；所有返回都有上限（写 400 / 列表 4K / 正文 8K 字符，超出用 `cursor` 续读） |
| 用户级普通 `claude`（主动启用后） | 仅 `copy_to_clipboard` |

用以下命令启用范围较窄的普通终端桥接：

```bash
claude mcp add --scope user very-happy-clipboard -- very-happy mcp
```

该注册会作用于同一操作系统用户的所有 Claude 会话，而不只限于 Very Happy 终端中的进程，并且
需要本地 daemon。Assistant 专属能力可以读取和修改会话、终端、记忆与日志；应把这一变体及其
Prompt/工具权限视为高权限机器控制面。这不代表通用 MCP 或提供商路由能力。详见精确的
[集成契约](docs/channels.md)。

### 配置集成

| 能力 | 配置入口 |
|---|---|
| 外部 Todo 列表 | 在对应机器的 `~/.happy/settings.json` 添加 `todoProvider`；复制[契约与示例](docs/channels.md#inbound-todo-provider-external-task-lists-in-the-web-ui)。 |
| 账户 Webhook | 打开 **设置 → 通道**，保存一个 HTTPS endpoint，并选择完成/权限事件。接收端临时故障最多重试 3 次；**设置 → 诊断** 显示送达、重试与失败次数。 |
| 派发其他会话 | 在 **设置 → 语音与 Assistant** 选择机器，打开 **主 agent**（`/main-agent`，`/assistant` 会跳到这里），并审查其高权限审批设置。见 [Assistant 配置](docs/channels.md#inbound-web-assistant--meta-agent)。 |
| 脚本 / IM adapter | 在 daemon 所在机器运行 [`very-happy spawn`、`send` 与 `sessions`](docs/channels.md#inbound-daemon-control-via-the-cli)——发起工作、给它发消息，再列出 / 读取 / 停止 / 归档你发起的会话。 |

## 组合进更大的 Agent 系统

Very Happy 是执行界面，不是封闭的自动化平台。协调者、它派发的角色以及围绕它们的策略属于你的适配器；
本项目负责的是底下的执行面。通用 webhook 加上 [CLI 的自动化命令](docs/channels.md)就是这份契约：
`spawn` 发起工作（可带来源标签、权限模式和你选的 Agent），`send` 继续它，`sessions` 让适配器看到并引导
自己发起的工作，而不是盲目派发。这足以连接 Issue Tracker、调度器、聊天系统或你自己的协调者，
核心无需了解其中任何一个。

适配器必须负责发送者授权、固定工作区策略、去重、限流与最小权限执行。传入消息只是输入，
永远不能自行构成授权。

<a href="docs/architecture.md#session-path">
  <img src="packages/happy-web-v2/public/architecture/session-data-flow.svg" width="100%" alt="Very Happy 会话生命周期：定向到机器的命令进入 runner adapter，归一化事件返回持久工作区状态">
</a>

<p align="center"><sub>机器级 RPC · RUNNER 专属归一化 · 多浏览器持久收敛</sub></p>

### 区域 Relay 的行为与边界

账号与数据库服务可以集中部署，延迟敏感的终端字节流、machine/session RPC 和结构化消息交付则走 operator 配置的
区域 relay。daemon 会并行探测所有健康候选，并锚定实测 RTT 最低的节点；浏览器凭短期、
machine-scoped token 跟随同一 assignment。终端标题栏会直接显示当前 relay 与浏览器到 relay
的 RTT。

选择依据是实测网络，不是 GeoIP 猜测；relay 也不需要数据库凭据。discovery 或区域 relay
失败时，新客户端会回退到兼容的 control-server 路径。自托管 operator 自己决定部署哪些
区域；托管 Cloud 实际有哪些 PoP 是运维事实，不等于默认承诺全球 SLA。未来 WebRTC 直连
会复用同一 transport seam，区域 relay 继续作为 fallback。

结构化输入由 session runner 持久化后才交给 Agent 执行；结构化输出拿到中央权威 id/seq 后才经
Relay 推送。因此 control/data server 仍是历史与恢复的事实源，区域面只缩短实时交付；它本身不
等于 Claude token 级流式输出。

control/data server 同步工作区状态，区域实时面转发延迟敏感的 machine/session RPC、结构化交付与终端流量。
继承自 Happy 的加密信封仍然提供纵深防御，但
Very Happy 服务器可以恢复账号密钥。传输/存储加密并不代表中继是零知识系统。请阅读
[架构](docs/architecture.md)与[安全说明](docs/security.md)。

## 方向，而不是营销幻觉

路线图将继续加入更多 Agent 适配器、提供商感知的子任务路由、超出现有项目说明与记录的任务记忆，以及把“决策”
而非“活动噪音”带给用户的 meta-agent。长期视觉概念是一个多 Agent 虚拟办公室——可能采用
像素艺术——让工作、交接与注意力请求在空间上清晰可见。

这些是路线图概念，并非已经交付的功能。已经交付的是背后的理念：**随处工作、保留上下文，并
减少人脑必须记住的运行状态。**详见[路线图](docs/roadmap.md)。

## 运行、理解、改进

- [文档索引](docs/README.md)
- [快速开始](docs/getting-started.md)
- [自托管](docs/deployment.md)
- [配置](docs/configuration.md)
- [升级与回滚](docs/upgrading.md)
- [故障排查](docs/troubleshooting.md)
- [开发指南](docs/development.md)
- [贡献指南](docs/CONTRIBUTING.md)
- [安全策略](SECURITY.md)

生产前端是 `packages/happy-web-v2`。上游 Expo/Tauri `packages/happy-app` 作为未来可能的桌面
客户端实验种子保留；它目前不在 pnpm workspace、生产环境及受支持的 Very Happy 客户端/安全
范围内。

## 来源与许可证

Very Happy 由 [Mereithhh（JoJo）](https://github.com/Mereithhh) 开发。Bug 和建议请
[提 issue](https://github.com/Mereithhh/very-happy/issues/new)。应用内 **设置 → 关于** 可查看
当前 Web 构建版本、源码与反馈入口。

Very Happy 是 [slopus/happy](https://github.com/slopus/happy) 的友好型深度修改分支，并保留
上游版权与 MIT 条款。详见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。Claude Code、Codex、
Gemini、OpenCode、OpenClaw、DeepSeek Harness 及其他具名 Agent 均是各自所有者的产品或项目；Very Happy 与
它们相互独立，不存在关联关系。

### 新手引导与 Agent skills

在工作台打开 **帮助与新手入门**，可以连接另一台电脑、选择对话或终端，并找到团队、自动化、文件与待办能力。教程提供官方团队安装器、**待办 → 我的待办 → 让 AI 使用我的待办**、自动化 skill（`very-happy auto skill`）和外部 provider skill 的入口。网页创建团队会自动准备协作指引；终端安装 skill 不会接管未托管终端，也不会自动获得账号权限。
