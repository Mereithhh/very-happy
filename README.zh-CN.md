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
    <img src=".github/readme-hero.svg" width="100%" alt="Very Happy — 激发个人极致生产力的开源 Web/PWA 跨机 Agent 工作台，无需桌面客户端，具备本地直通插件系统">
  </a>
</div>

<p align="center">
  <strong>把个人生产力与 Work Anywhere 推到极致的开源浏览器工作台</strong><br/>
  <sub>无需桌面客户端 · 所有机器与 Coding Agent 随处操控 · 小内核 × 本地穿透插件护城河</sub>
</p>

<p align="center">
  <img alt="MIT 开源许可" src="https://img.shields.io/badge/license-MIT-171715?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web 与可安装 PWA · 无桌面客户端" src="https://img.shields.io/badge/surface-Web_%2F_PWA_%C2%B7_%E6%97%A0%E5%AE%A2%E6%88%B7%E7%AB%AF-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="支持 Claude, Codex, Antigravity, Gemini, pi, dsh" src="https://img.shields.io/badge/agents-Claude_%C2%B7_Codex_%C2%B7_Antigravity_%C2%B7_Gemini_%C2%B7_pi_%C2%B7_dsh-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web 插件 v1 · 一键官方插件" src="https://img.shields.io/badge/plugins-vh--plugin%2Fv1_%C2%B7_%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="云端或 Docker 自托管" src="https://img.shields.io/badge/deploy-Cloud_%2F_Docker-20201e?style=flat-square&labelColor=151515&color=2a2a27">
</p>

<p align="center">
  <a href="https://veryhappy.dev/welcome"><strong>体验在线工作台</strong></a>
  &nbsp;·&nbsp;
  <a href="#插件护城河内核克制好用能力以插件生长">插件平台</a>
  &nbsp;·&nbsp;
  <a href="#一条命令连接第一台机器">连接第一台机器</a>
  &nbsp;·&nbsp;
  <a href="docs/deployment.md">Docker 自托管</a>
  &nbsp;·&nbsp;
  <a href="https://veryhappy.dev/docs/quickstart">在线文档</a>
</p>

---

**Very Happy** 是专为**极致个人生产力与真正 Work Anywhere** 打造的开源 Web / PWA 工作台。我们坚持**不做重型桌面客户端**：在你的 MacBook、Linux 开发机与 GPU 服务器上各配对一次轻量守护进程后，打开任意电脑、平板或手机浏览器 / PWA，就能统一驱动 **Claude Code、Codex、Antigravity（`agy`）、Gemini CLI、pi、DeepSeek Harness（`dsh`）、OpenClaw 与持久化 `tmux` 终端**。

**小内核专注潜能挖掘，好用的东西以插件上线。** 我们不把产品做成笨重的企业协作套件，而是让内核极致轻快地服务单兵杠杆——桌面级多标签 Workbench Tabs、隔离 Git worktree 中的并行 Agent Teams、全局主 Agent 与「需要我决策」汇报板、跨机跨 Agent 自动注入的 Personal Global Context 与项目记忆、实时沙箱 Artifacts，以及跨机本地 CLI `terminal attach`；同时把 PR 雷达、GPU 监控、发布审批等垂直能力全部交给 **本地 Web 插件体系（`vh-plugin/v1`）**，免 VPN、免内网穿透直接映射到浏览器与手机端。需要和同伴配合时，按需切换到严格隔离的 **轻量组织空间（Dual-Space）**，绝不打扰个人空间。

> [!TIP]
> **把浏览器或主屏 PWA 当作你的日常主力工作台——零客户端安装负担。** 每台机器装一次轻量 CLI 启动 daemon 后，任何设备打开即用、随改随更。可在 [Very Happy Cloud](https://veryhappy.dev/welcome) 60 秒即刻上手，也能用官方 Docker 镜像自托管完全相同的 MIT 开源栈。

## 四大核心支柱

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>01 · 极致 Work Anywhere（无桌面客户端）</h3>
      在任意桌面浏览器、平板或手机 PWA 中获得 IDE 级多标签 <strong>Workbench Tabs</strong> 体验，告别 Electron 绑定与商店审核延迟。随时切入持久 <code>tmux</code> Web 终端（8 MB 拖放/粘贴传文件），或在任意已配对电脑的本地终端直接 <code>very-happy terminal attach 机器/终端</code> 接入另一台机器。
    </td>
    <td width="50%" valign="top">
      <h3>02 · 把个人潜能激发到极致（一人军团）</h3>
      深度整合 <strong>Claude Code、Codex、Antigravity（<code>agy</code>）与原生 pi RPC</strong>，同时覆盖 Gemini CLI、DeepSeek Harness 与 OpenClaw，统一呈现结构化 Diff、运行中 Steer、指定消息前 Fork 与网页一键安装 CLI。并行调度最多 32 路隔离 worktree 的 <strong>Agent Teams</strong>，交给 <strong>主 Agent 与「等你处理」汇报板</strong>统筹，并用 <strong>Personal Global Context + 项目记忆</strong>让所有机器共享同一颗大脑。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>03 · 插件护城河（本地跑逻辑，随处能操控）</h3>
      内核保持轻快，好用的垂直工具全部以 <strong>Web 插件（<code>vh-plugin/v1</code>）</strong>形式上线与生长。在<strong>设置 → 插件</strong>一键安装 4 个 SHA-256 校验、Daemon 自动托管的官方插件，原生接入侧栏角标、免 VPN 的独立子域面板（<code>*.p.&lt;host&gt;</code>）、手机端决策卡与会话挂件——更可让 Agent 几分钟现场帮你造插件。
    </td>
    <td width="50%" valign="top">
      <h3>04 · 实时产物、零噪音自动化与轻量协同</h3>
      在独立源沙箱实时预览并分享 <strong>Artifacts v2</strong>（20 个历史版本 + 可撤销 <code>/a/</code> 链接），用零成本前置检查运行定时/事件 <strong>Automations</strong>；需要组队时，零迁移开启严格隔离的 <strong>双空间组织模式（<code>Basic → +Chat → +Issues</code>）</strong>，顺手共享会话、按技能 <code>@队友的 Bot</code> 或开启轻量人机群聊。
    </td>
  </tr>
</table>

## 真实工作台一览

<a href="https://veryhappy.dev/welcome">
  <img src="docs/screenshots/lead-workspace.png" width="100%" alt="Very Happy 真实工作台：项目树侧栏、折叠后的负责人对话与结构化工具结果卡（脱敏数据）">
</a>
<p align="center"><sub>一个浏览器工作台 · 多机器项目树侧栏 · 多 AGENT 结构化对话 · 「只看我和负责人」折叠视图</sub></p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/teams-overview.png" width="100%" alt="Very Happy Teams 在隔离 Git worktree 中协调多位并行队友">
      <p align="center"><sub><strong>VERY HAPPY TEAMS</strong> · 多 AGENT 并行分工与验收</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/main-agent-briefing.png" width="100%" alt="全屏主 Agent 协调会话与右侧「需要我决策」汇报板">
      <p align="center"><sub><strong>主 AGENT 与汇报板</strong> · 只在需要拍板时找你</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/projects-context.png" width="100%" alt="项目页：共享项目说明、决策交接日志与跨机器会话">
      <p align="center"><sub><strong>PROJECTS 与全局上下文</strong> · 跨机器共享个人大脑</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/workspace.png" width="100%" alt="持久 tmux 浏览器终端与右侧远程文件源码预览">
      <p align="center"><sub><strong>持久 TMUX 终端</strong> · 远程文件浏览与跨机 CLI 接入</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  更多界面：<a href="docs/screenshots/workbench-chat.png">关联任务与本地测试结果</a> · <a href="docs/screenshots/workbench-issues.png">手机端任务列表</a> · <a href="docs/screenshots/workbench-automation.png">自动化与前置检查配置</a>
</p>

## 插件护城河：内核克制，好用能力以插件生长

市面上的工具要么把一堆垂直面板（重型 PR 客户端、运维监控、发布系统）硬塞进主程序导致越来越重，要么只能吐纯文本日志。Very Happy 选择 **Obsidian / Raycast 式架构**：内核永远克制、只做个人极致生产力，所有好用的工具都以 **本地 Web 插件（`vh-plugin/v1`）** 的形态生长。

```text
跑在 127.0.0.1 的本地插件 ──▶ 机器 daemon ──▶ server ──▶ 桌面浏览器与手机 PWA
                                                            ├─ 侧栏计数角标
                                                            ├─ 独立源全屏面板（*.p.<host>，免 VPN 免 HTTPS）
                                                            ├─ 手机「需要我决策」卡片（HMAC 签名回调）
                                                            └─ 会话顶栏实时状态胶囊
```

- **本机算力与内网工具，出门在外手机直连**：面板请求经 `server → daemon → 127.0.0.1` 反向穿透，插件可以直接读取本机 `gh`、`nvidia-smi`、内网 K8s 或私有脚本，把完整交互页面直接送到你的手机浏览器——**不需要 VPN、不需要公网端口、不需要配 HTTPS 证书**。
- **官方插件一键安装，Daemon 自动托管**：打开 **设置 → 插件 → 官方插件**，选一台在线电脑（`CLI 0.2.261+`；`0.2.262+` 可升级新版实时资源监控面板），核对源码与权限后点 **安装并启用**，Daemon 自动完成 SHA-256 校验与启停托管。
- **零信任边界 + 人工逐项审批**：插件默认零权限，必须由登录的真人逐项批准 `sidebar`、`panel`、`decisions`、`session.widget`（敏感的 `sessions.list` / `sessions.read` 默认不勾选）。插件拿不到账号令牌、机器私钥，也无法向主界面注入脚本。
- **让 Agent 几分钟替你现写专属插件**：把 Claude Code、Codex、Antigravity、Gemini CLI 或 pi 指向 [`skills/very-happy-plugins/SKILL.md`](skills/very-happy-plugins/SKILL.md)，配合 [插件 UI 设计指南](docs/plugin-ui.md) 与 [API v1 规范](docs/plugin-api-v1.md)，就能把你日常脚本瞬间变成电脑和手机随处可用的专属面板与审批卡。

| 官方插件（设置页一键安装） | 端口 | 为你的工作台增加什么能力 |
|---|---|---|
| [**GitHub PR Watch**](examples/plugins/github-pr-watch/) | `4311` | 复用本机 `gh` 登录跟踪 PR 与 CI 状态，在会话页头挂状态胶囊，CI 失败时直接推决策卡到手机。 |
| [**GPU & Job Monitor**](examples/plugins/gpu-job-monitor/) | `4312` | 实时采集 `nvidia-smi` 或宿主机 CPU/内存趋势曲线、可搜索进程列表，以及显存/高温/任务退出告警。 |
| [**Deploy Approval Gate**](examples/plugins/deploy-approval-gate/) | `4313` | 面向发布脚本与 CI 流水线的真人审批门禁：提交后阻塞，直到你在手机或网页点批准/拒绝（HMAC 验签）。 |
| [**Hello Board**](examples/plugins/hello-board/) | `4310` | 零依赖极简参考实现，完整演示全部 4 个扩展点与 HMAC 验签测试向量。 |

查看 [官方精选插件画廊](examples/plugins/README.md) 或阅读 [Web 插件完整指南](docs/plugins.md)。

## 高效时用结构化对话，必要时直达真实终端

终端是兜底兼容层。它通过 xterm.js 转发真实的 `tmux` 持久 TTY（`TERM=xterm-256color`），无论对面是编程 Agent 还是 `vim`、`lazygit`、`htop`、`ssh`、数据库控制台等任意常见文本 TUI 都能直接使用（sixel / Kitty graphics 等终端专属图形扩展不在兼容承诺内；未装 `tmux` 时自动退回非持久直接 shell，可选 Claude 终端双向镜像需 `tmux` 3.2+）。

- **浏览器沉浸模式 + 跨机本地 CLI 接入**：终端工具栏可一键进入沉浸模式；也可以在同账号另一台电脑的本地终端里用临时单次密钥直接接入远程 shell（两端需 `CLI 0.2.273+`）：
  ```bash
  very-happy terminal list
  very-happy terminal attach 机器ID/终端ID   # 按 Ctrl+] 断开并保留远端进程继续运行
  ```
- **8 MB 剪贴板与拖放文件直传**：把截图粘贴进浏览器终端或直接拖入文件：你所选的云端或自托管服务器作为可信中继完成有界传输（单文件上限 **8 MB**），原子落盘至目标机器的 `~/.happy/uploads/terminal/`，并把按目标 shell 安全转义好的路径贴到光标处——**绝不替你按回车执行**。

<a href="https://veryhappy.dev/welcome#workspace">
  <img src="docs/screenshots/file-handoff.png" width="100%" alt="浏览器终端 8 MB 剪贴板与拖放文件直传">
</a>

## 为什么选择 Very Happy？

| 日常痛点 | Very Happy 如何替你承接 |
|---|---|
| “我的几台开发机、服务器上的 Agent 和终端到处散着。” | 一个浏览器/PWA 工作台汇聚多标签 Workbench Tabs、跨机 Personal Global Context、主 Agent 与统一「需要我决策」收件箱。 |
| “一个大目标能拆成好几块独立的活，单线程太慢。” | Team 负责人在隔离 Git worktree 中并行调度最多 32 路 Claude Code、Codex、Antigravity（`agy`）与 pi，折叠内部杂音，只留干净验收视图。 |
| “结构化聊天很清爽，但有时我必须亲手碰真实命令行。” | 平时用工具卡片、Diff、Artifacts 与运行中 Steer；需要底层操作时，在网页或用 `very-happy terminal attach` 从本地终端直连持久 `tmux` TTY。 |
| “一离开电脑桌就断了线，或者想在手机上用自己的本机工具。” | 零客户端 Web/PWA 让所有会话、终端与本地 **Web 插件**独立面板（`*.p.<host>`）及手机决策卡随身可达，免 VPN 免端口映射。 |
| “远程控制工具必须符合我自己的安全与运维边界。” | 想省事 60 秒用 Very Happy Cloud；需要完全掌控运营方、数据存储、插件策略与轻协作边界时，一键 Docker 自托管同一套 MIT 开源栈。 |

### 与单厂商远程、桌面 IDE 和重型团队套件的区别

| 维度 | Very Happy | 单厂商官方远程 | 桌面 Electron Worktree IDE | 重型 AI 团队协作套件 |
|---|---|---|---|---|
| **主力工作界面** | **Web-First 与免商店 PWA**（无桌面客户端，桌面/平板/手机同权秒级更新） | 绑定单一厂商的次级远程入口 | 本地重型桌面客户端为主，手机仅作附属遥控器 | 重型组织 IM 门户，全员迁移阻力大 |
| **真·Work Anywhere** | 一个个人账号汇聚笔记本、Linux 开发机与 GPU 服务器，网页 + 跨机 CLI `terminal attach` | 云沙盒拿不到内网 VPN/GPU，或单宿主机绑死 | 强绑定单台本地机器或需手动切主机 | 围绕公司群聊而非个人多机算力池设计 |
| **多 Agent 与个人大脑** | 6+ 主流 Agent 原生对等，跨机 Personal Global Context + 项目记忆，手机端结构化审批 | 锁死单一厂商订阅 | 常默认 `--dangerously-skip-permissions` 或退化为终端敲字 | 云端 Bot 脱离工程师本机仓库与 worktree |
| **扩展护城河** | **本地直通 Web 插件（`vh-plugin/v1`）**：一键官方插件、免 VPN 独立面板、手机决策卡、AI 造插件 Skill | 封闭界面 | 硬编码垂直面板导致主客户端臃肿 | 仅支持云端 Webhook / SaaS 集成 |
| **团队协作** | **个人空间优先**；需要时零迁移开启轻量 Dual-Space 组织（`Basic → +Chat → +Issues`） | 侧重单会话 | 纯本地单兵 | 往往要求全公司一刀切迁移 |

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

批准刚才由你本人发起的配对请求后，打开 [veryhappy.dev](https://veryhappy.dev) 即可选择这台机器开启对话、终端或一键官方插件。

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

在网页端任意在线机器页面点击 **安装 / 更新**，即可将 Claude Code、Codex、Gemini CLI 或 pi 一键装入用户态 npm 目录（绝不调用 `sudo`），也可直接使用本机已有环境。在 **设置 → 主 Agent** 自由指定机器、执行器与账号（或本机运行 `very-happy main-agent start codex`）。

| Agent / 界面 | 状态 | 核心能力 |
|---|---|---|
| **Claude Code** | 一等公民 · 内置 SDK | 结构化对话、工具/Diff 卡片、实时切权限、原地切换凭据、子代理、`/btw` 侧聊、运行中 Fork、导入本机历史、可选 `tmux` 3.2+ 终端双向镜像、Teams 与主 Agent |
| **Codex** | 一等公民 · App-server | 原生 runner、`--profile` 与 `--worktree`、标准/扩展上下文切换、运行中 Steer、带附件编辑/重试、`/btw` 侧聊、运行中 Fork、自定义 API 账号、Teams 与主 Agent |
| **Antigravity (`agy`)** | 一等公民 · 原生 ACP | 独立进程 ACP（`agy acp`）、本机 Google 登录或自定义 `agy-api` 密钥/网关、运行中 Steer、指定消息前原生 Fork（`CLI 0.2.272+`）、实时切权限、工具/Diff 卡、Teams 与主 Agent |
| **Gemini CLI** | 一等公民 · ACP | 流式 `--acp` 守护会话、`geminiSessionId` 恢复、默认模型选择与自定义 `gemini-api` 账号 |
| **pi** | 一等公民 · 原生 RPC | 托管 `pi --mode rpc` 运行时，支持运行中 Steer、扩展问题卡、子代理卡片、模型与思考档位选择、崩溃/归档恢复、终端工具桥接与 Teams |
| **DeepSeek Harness (`dsh`)** | 已上线 · 内置 ACP | 基于 Node 24.9+ 运行 `@deepseek-ai/dsh`，支持按机器配置 API key/网关、`--fork-context`（带入最多 6 轮上下文）、约 80% 自动压缩、Teams 与主 Agent |
| **OpenClaw** | 已上线 · 本地 Gateway | 通过 OpenClaw 原生协议连接本机已配置的 gateway |
| **通用 ACP（`opencode` / 自定义）** | Beta · Stdio ACP | 通过 `very-happy acp` 接入 `opencode` 或任意兼容 Agent Client Protocol 的 stdio 命令 |
| **任意 `xterm-256color` TUI** | 通用兜底 · `tmux` 终端 | 持久运行 `vim`、`lazygit`、`ssh`、各类 REPL，支持跨机 `very-happy terminal attach` |

<details>
<summary><strong>各 Agent 本机配置要点（Antigravity、pi、DeepSeek Harness、Claude 终端镜像）</strong></summary>

- **Claude Code**：在启动 daemon 的系统用户环境中配置 `ANTHROPIC_API_KEY`（或 Bedrock / Vertex AI / Foundry），或在网页 **设置 → 模型与账号** 中添加自定义网关账号。若需镜像在 Web 终端里手动敲 `claude` 启动的会话，执行一次 `very-happy install-terminal-hooks`。
- **Antigravity (`agy`) 与 Gemini CLI**：可先在本机完成 Google 登录（`agy acp --login` / `gemini`），也可在 **设置 → 模型与账号** 中添加 `agy-api` / `gemini-api` 密钥与自定义 Base URL。
- **pi**：在网页新建会话弹窗点击 **在此机器安装 pi**（或手动 `npm install -g @earendil-works/pi-coding-agent`）。执行一次 `very-happy install-pi-tools` 可让纯终端里的 `pi` 获得自动命名、剪贴板与文件预览能力。
- **DeepSeek Harness (`dsh`)**：在 Node 24.9+ 环境执行 `npm install -g @deepseek-ai/dsh`，随后在 **设置 → 模型与账号** 添加 DeepSeek API Key（仅保存在该机器本地）。详见 [显示与兼容规则](specs/2026-12-runner-display.md)。

</details>

## 键盘流、触控与移动端 PWA

<p>
  <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd> 全局命令与全量对话内容搜索 &nbsp;·&nbsp;
  <kbd>⌘ P</kbd> / <kbd>@</kbd> 文件查找与引用 &nbsp;·&nbsp;
  <kbd>⌘ ⇧ Enter</kbd> 心流模式 &nbsp;·&nbsp;
  <kbd>⌘ 1–9</kbd> 快速切换 &nbsp;·&nbsp;
  <kbd>⌘ J</kbd> 随手笔记 &nbsp;·&nbsp;
  <kbd>⌘ W</kbd> 关闭标签（PWA）
</p>

macOS 上应用级快捷键统一使用 `Command`，把 `Ctrl+K/J/N/R` 完整留给 readline 与终端原生 TUI。推荐将 Very Happy 安装为桌面或手机主屏 **PWA**：解锁独立窗口快捷键、分空间多标签 Workbench Tabs、完成与审批推送通知、折叠屏/手机四边安全区适配、全量 44px 触控菜单与下拉松手重连。详见 [键盘与触控参考手册](docs/keyboard-shortcuts.md)。

## 自动化、CLI 与内置 MCP

- **[Automations 自动化](docs/automations.md)**：按 Cron / 间隔或本机 `very-happy auto fire <name>` 触发新建会话、续接 Sticky 会话或执行脚本。配置 `--precheck-shell` 后，退出码 `0` 才真正触发，任何非零退出均不唤醒大模型并静默折叠为 `×N`；失败或需拍板事项进入「需要我决策」。
- **[CLI、MCP 与 Webhook](docs/channels.md)**：Claude Code、Codex、Antigravity、Gemini CLI 与 pi 受管会话默认注入内置工作区 MCP 工具（`artifact_publish/get/list`、`context_list/read/write`、`copy_to_clipboard`、`open_preview` 以及项目/会话工具）；支持出站 HTTPS Webhook、外部 `todoProvider` 待办脚本、本机 daemon 派生（`very-happy spawn`），以及跨机器 CLI 查读与发信（`very-happy sessions list/read --machine`、`very-happy send --resume`）。

## 可选延伸：轻量团队空间与自托管治理

Very Happy 坚持**个人优先**——不需要加入任何组织就能享用 100% 个人生产力。当你需要与同伴配合或在实验室私有化部署时，可按需开启：

- **双空间轻量组织协作（`Basic → +Chat → +Issues`）**：通过 `/join/<slug>` 原地加入组织，不迁移私有个人会话。个人空间与组织空间严格隔离（Org 委派回合自动剥离个人全局上下文，Org Bot 会话在侧栏单独归组）。从共享会话/项目与按技能 `@队友的 Bot` 起步，需要时再开启轻量人机群聊（内置 `@GitHub`/`@GitLab` 私密查单、实时工作卡片与消息转 Issue）。详见 [组织协作指南](docs/org-collaboration.md)。
- **留痕分享与终端接手**：支持脱敏 `/s/` 只读链接、同服实名共聊（`Can send`），以及带有效期、二次确认与活动日志的 `Can operate` 终端接管（[分享指南](docs/session-sharing.md)）。
- **团队与模型实验室自托管能力**：MIT Docker 镜像内置 **OIDC 单点登录**、管理员统一下发的 **全局模型渠道**（密钥永不进浏览器）、**网关请求打标与 👍/👎 RLHF 反馈导出**（JSONL/CSV + Webhook）以及 **非阻塞审计旁路**。

## 架构与显式安全边界

<a href="docs/architecture.md">
  <img src="packages/happy-web-v2/public/architecture/session-data-flow.svg" width="100%" alt="Very Happy 架构：集中式控制面、实测 RTT 区域 Relay 与机器侧 daemon 适配器">
</a>

- **集中控制面 + 实测最低 RTT 区域中继**：账户与历史消息持久化在中央控制服务器，延迟敏感的终端字节流、机器 RPC、插件代理流量与实时会话推送由 daemon 并行探测并锚定实测健康 RTT 最低的区域 Relay（故障时自动回退控制面）。
- **透明的服务端可信模型**：Very Happy 采用**服务端可信架构（server-trusted），不是端到端加密**。你所连接的服务器能够恢复账户密钥并向在线 daemon 中继指令。追求开箱即用可直接使用 Very Happy Cloud；需要完全掌控运营方、存储与访问策略时，请使用 [Docker 自托管](docs/deployment.md)。详见 [安全与隐私模型](docs/security.md)。

## 文档与参与贡献

- **在线文档**：[veryhappy.dev/docs/quickstart](https://veryhappy.dev/docs/quickstart) · [Web 插件指南](https://veryhappy.dev/docs/plugins)
- **仓库指南**：[文档总览](docs/README.md) · [快速开始](docs/getting-started.md) · [Web 插件](docs/plugins.md) · [插件 UI 设计指南](docs/plugin-ui.md) · [项目](docs/projects.md) · [Teams 团队](docs/agent-teams.md) · [Artifacts 产物](docs/artifacts.md) · [自动化](docs/automations.md) · [分享与接手](docs/session-sharing.md) · [轻量组织空间](docs/org-collaboration.md) · [自托管部署](docs/deployment.md)
- **开发与贡献**：[本地开发](docs/development.md) · [贡献指南](docs/CONTRIBUTING.md) · [视觉设计契约](docs/design-language.md) · [安全策略](SECURITY.md)

MIT 开源许可 · 基于 [`slopus/happy`](NOTICE) 深度重构演进，由 [Mereithhh (JoJo)](https://github.com/Mereithhh) 构建维护。
