<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/logo-lockup-dark.svg">
    <img src=".github/logo-lockup-light.svg" height="44" alt="Very Happy">
  </picture>
</p>

<div align="center">
  <a href="https://veryhappy.dev/welcome">
    <img src=".github/readme-hero.svg" width="100%" alt="Very Happy — Your personal workbench for every machine and coding agent. Work anywhere with zero desktop client and local-to-anywhere Web Plugins.">
  </a>
</div>

<p align="center">
  <strong>Your personal workbench for every machine &amp; coding agent.</strong><br/>
  <sub>Extreme personal leverage · True work-anywhere Web/PWA (no desktop client) · Small core, infinite local-to-anywhere plugins</sub>
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-171715?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web and installable PWA — No desktop client" src="https://img.shields.io/badge/surface-Web_%2F_PWA_%C2%B7_No_Client-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="Agents: Claude, Codex, Antigravity, Gemini, pi, dsh" src="https://img.shields.io/badge/agents-Claude_%C2%B7_Codex_%C2%B7_Antigravity_%C2%B7_Gemini_%C2%B7_pi_%C2%B7_dsh-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web Plugins v1 with 1-click official plugins" src="https://img.shields.io/badge/plugins-vh--plugin%2Fv1_%C2%B7_1--Click-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="Cloud or self-hosted Docker" src="https://img.shields.io/badge/deploy-Cloud_%2F_Docker-20201e?style=flat-square&labelColor=151515&color=2a2a27">
</p>

<p align="center">
  <a href="https://veryhappy.dev/welcome"><strong>Explore live workspace</strong></a>
  &nbsp;·&nbsp;
  <a href="#the-plugin-moat-small-core-infinite-personal-tools">Plugin platform</a>
  &nbsp;·&nbsp;
  <a href="#one-command-to-your-first-machine">Connect a machine</a>
  &nbsp;·&nbsp;
  <a href="docs/deployment.md">Self-host with Docker</a>
  &nbsp;·&nbsp;
  <a href="https://veryhappy.dev/docs/quickstart">Documentation</a>
</p>

---

**Very Happy** is an open-source Web/PWA workbench built to push **individual engineering leverage and work-anywhere freedom to the extreme**. There is **no heavy desktop client** to install, sync, or lock you to one OS: pair your MacBook, Linux dev boxes, and GPU servers once, then run **Claude Code, Codex, Antigravity (`agy`), Gemini CLI, pi, DeepSeek Harness (`dsh`), OpenClaw, and durable `tmux` terminals** from any desktop browser, tablet, or mobile PWA.

**Small, calm core. Infinite power through plugins.** Instead of bloating the workspace into a heavy enterprise suite, Very Happy keeps its core razor-focused on personal velocity—Workbench Tabs, parallel Agent Teams in isolated Git worktrees, a workspace-wide Main agent with a *Waiting on you* Briefing inbox, cross-machine Personal Global Context + Project memory, live sandboxed Artifacts, and cross-machine CLI `terminal attach`—while specialized workflows ship as **permission-gated local Web Plugins** that project tools running on your own computer straight into your browser and phone with **zero VPN or port forwarding**. When you do want to work with others, an optional **Dual-Space Org layer** stays cleanly isolated from your private Personal Space.

> [!TIP]
> **Make the Web or installable PWA your daily workspace—no native client required.** Install the lightweight CLI once per machine to start its background daemon, then work from any screen with instant updates. Start in 60 seconds on [Very Happy Cloud](https://veryhappy.dev/welcome), or run the exact same MIT open-source stack on your own Docker host.

## Built on four pillars

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>01 · Extreme Work Anywhere (Zero Desktop Client)</h3>
      Live in a desktop-grade multi-tab <strong>Web / PWA workbench</strong> across laptop, tablet, and phone—no Electron tether or App Store lag. Drop into durable <code>tmux</code> Web terminals (with 8 MB drag/paste handoff) or jump straight from any paired computer's local TTY via <code>very-happy terminal attach MACHINE/TERMINAL</code>.
    </td>
    <td width="50%" valign="top">
      <h3>02 · Push Personal Leverage to the Extreme</h3>
      Unify <strong>Claude Code, Codex, Antigravity (<code>agy</code>), and native pi RPC</strong> alongside Gemini CLI, DeepSeek Harness, and OpenClaw—with structured diffs, live Steer, mid-turn forking, and one-click Web CLI install. Orchestrate up to 32 parallel <strong>Agent Team</strong> worktrees, delegate to your <strong>Main agent &amp; Waiting on you inbox</strong>, and keep <strong>Personal Global Context + Project memory</strong> auto-injected across every machine.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>03 · The Plugin Moat (Local Power, Anywhere)</h3>
      Keep the core lean while great tools ship as <strong>Web Plugins (<code>vh-plugin/v1</code>)</strong>. Install four SHA-256-verified, daemon-supervised official plugins in one click from <strong>Settings → Plugins</strong>—exposing sidebar badges, origin-isolated <code>*.p.&lt;host&gt;</code> full-page panels (zero VPN/HTTPS), mobile <em>Needs my decision</em> cards, and session widgets—or have your agent build a custom plugin in minutes.
    </td>
    <td width="50%" valign="top">
      <h3>04 · Artifacts, Automations &amp; Lightweight Team Space</h3>
      Publish interactive HTML/SVG/Markdown <strong>Artifacts v2</strong> in an isolated sandbox with 20-version history and revocable <code>/a/</code> links, run zero-LLM precheck <strong>Automations</strong>, and optionally unlock a strictly isolated <strong>Org Space</strong> (progressive <code>Basic → +Chat → +Issues</code>) to share sessions, ask a teammate's skill-tagged Bot, or open a lightweight Human×Agent room only when needed.
    </td>
  </tr>
</table>

## Inside the workspace

<a href="https://veryhappy.dev/welcome">
  <img src="docs/screenshots/lead-workspace.png" width="100%" alt="Very Happy workspace: project-tree sidebar, folded lead conversation, and structured tool cards using sanitized data">
</a>
<p align="center"><sub>ONE BROWSER WORKBENCH · MULTI-MACHINE PROJECT TREE · STRUCTURED MULTI-AGENT CONVERSATION · FOLDED LEAD VIEW</sub></p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/teams-overview.png" width="100%" alt="Very Happy Teams coordinating parallel teammates across isolated Git worktrees">
      <p align="center"><sub><strong>VERY HAPPY TEAMS</strong> · PARALLEL WORKTREES &amp; REVIEW</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/main-agent-briefing.png" width="100%" alt="Main agent full-screen coordinator beside the Waiting on you Briefing board">
      <p align="center"><sub><strong>MAIN AGENT &amp; BRIEFING</strong> · DECISIONS WITHOUT TAB PATROL</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/projects-context.png" width="100%" alt="Very Happy Project page with shared instructions, decision log, and multi-machine sessions">
      <p align="center"><sub><strong>PROJECTS &amp; GLOBAL CONTEXT</strong> · SHARED MEMORY ACROSS MACHINES</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/workspace.png" width="100%" alt="Durable browser terminal beside live remote file browser and code preview">
      <p align="center"><sub><strong>DURABLE TMUX TTY</strong> · REMOTE FILES &amp; CROSS-MACHINE CLI ATTACH</sub></p>
    </td>
  </tr>
</table>

<p align="center">
  More views: <a href="docs/screenshots/workbench-chat.png">Linked issue &amp; test summary</a> · <a href="docs/screenshots/workbench-issues.png">Mobile issue board</a> · <a href="docs/screenshots/workbench-automation.png">Automation precheck setup</a>
</p>

## The plugin moat: small core, infinite personal tools

Most agent consoles either hard-code a dozen heavy vertical panels (PR clients, dashboards, release tools) or leave you trapped in raw text logs. Very Happy takes the **Obsidian / Raycast architecture**: keep the core calm and personal-first, and ship specialized superpowers as **local Web Plugins (`vh-plugin/v1`)**.

```text
local plugin on 127.0.0.1 ──▶ machine daemon ──▶ server ──▶ desktop browser & mobile PWA
                                                              ├─ Sidebar count badge
                                                              ├─ Isolated full-page panel (*.p.<host>, zero VPN / zero HTTPS)
                                                              ├─ Mobile "Needs my decision" cards (HMAC-signed callbacks)
                                                              └─ Live session header status widget
```

- **Local machine power, reachable from your phone anywhere**: Because panels reverse-proxy through `server → daemon → 127.0.0.1`, a plugin can read your local `gh` CLI, `nvidia-smi`, K8s context, or private scripts and render a full-screen mobile UI outside your network—with **no VPN, no public port, and no TLS certificate setup**.
- **One-click official plugins (daemon-supervised)**: Open **Settings → Plugins → Official plugins**, pick any connected machine (`CLI 0.2.261+`; `0.2.262+` for upgraded live-metrics panels), inspect source & permissions, and click **Install and enable**. The daemon verifies SHA-256 digests and supervises start/stop/upgrades automatically.
- **Strict human-only permission gate**: Every plugin starts with zero trust. Only the signed-in owner can approve `sidebar`, `panel`, `decisions`, or `session.widget` (and sensitive `sessions.list` / `sessions.read` are never pre-checked). Plugins never receive your account token, machine key, or DOM access to Very Happy.
- **Have your coding agent build bespoke plugins in minutes**: Point Claude Code, Codex, Antigravity, Gemini CLI, or pi at [`skills/very-happy-plugins/SKILL.md`](skills/very-happy-plugins/SKILL.md) alongside the [Plugin UI Design Guide](docs/plugin-ui.md) and [API v1 contract](docs/plugin-api-v1.md) to turn any personal script or workflow into a mobile-ready panel + approval card.

| Official plugin (1-click in Settings) | Port | What it adds to your workbench |
|---|---|---|
| [**GitHub PR Watch**](examples/plugins/github-pr-watch/) | `4311` | Tracks open PRs & CI checks via local `gh`, puts a status chip on session headers, and pushes failing-check decision cards to your phone. |
| [**GPU & Job Monitor**](examples/plugins/gpu-job-monitor/) | `4312` | Live `nvidia-smi` or host CPU/RAM panel with SVG utilization sparklines, searchable process list, and VRAM/heat/PID-exit alerts. |
| [**Deploy Approval Gate**](examples/plugins/deploy-approval-gate/) | `4313` | Human-in-the-loop gate for release scripts and CI pipelines—blocks until you tap Approve or Reject on mobile or web (HMAC-verified). |
| [**Hello Board**](examples/plugins/hello-board/) | `4310` | Minimal zero-dependency reference covering all four extension points plus HMAC signature verification test vectors. |

Explore the [Featured Plugins Gallery](examples/plugins/README.md) or read the [Web Plugins guide](docs/plugins.md).

## Structured chat when fast. Universal TTY when needed.

The terminal is the compatibility layer. It forwards a real `tmux`-backed TTY (`TERM=xterm-256color` via xterm.js) and works with ordinary text TUIs (`vim`, `lazygit`, `htop`, `ssh`, database REPLs)—not only coding agents. Common text TUIs are the compatibility target; terminal-specific graphics extensions such as sixel or Kitty graphics are not guaranteed. Without `tmux`, Web terminals fall back to a non-persistent direct shell; optional Claude terminal-to-chat mirroring uses `tmux` 3.2+.

- **Immersive browser mode + cross-machine CLI attach**: Switch any Web terminal to distraction-free immersive mode—or connect from another paired computer's local terminal using ephemeral per-attach keys (`CLI 0.2.273+`):
  ```bash
  very-happy terminal list
  very-happy terminal attach MACHINE/TERMINAL   # Ctrl+] detaches and leaves the shell running
  ```
- **8 MB clipboard & drag-and-drop file handoff**: Paste a screenshot or drag a file straight onto any browser terminal: your chosen Cloud or self-hosted server acts as the trusted relay for a bounded transfer (up to **8 MB**), stages the file atomically under `~/.happy/uploads/terminal/` on the target machine, and inserts a shell-quoted path at the cursor. It never presses Enter for you.

<a href="https://veryhappy.dev/welcome#workspace">
  <img src="docs/screenshots/file-handoff.png" width="100%" alt="Browser terminal 8 MB clipboard and drag-and-drop file handoff">
</a>

## Why choose Very Happy?

| The friction | What carries it for you |
|---|---|
| “My agents and terminals are scattered across several machines.” | One browser/PWA workbench with Desktop Workbench Tabs, cross-machine Personal Global Context, Main agent, and a single *Waiting on you* inbox unites every computer. |
| “This goal has several independent pieces of work.” | A Team lead delegates up to 32 parallel tasks to Claude Code, Codex, Antigravity (`agy`), and pi in isolated Git worktrees, folding internal noise into one clean review view. |
| “Structured chat is pleasant, but sometimes I need the actual tool.” | Keep structured diffs, Artifacts, and live Steer—then drop into a durable `tmux` TTY in the browser or attach directly from another computer's CLI (`very-happy terminal attach`). |
| “I left my desk—or need a custom local dashboard on my phone.” | A zero-client Web/PWA keeps every session, terminal, and local **Web Plugin** panel (`*.p.<host>`) plus mobile approval cards within reach—no VPN or desktop tether required. |
| “Remote control must fit my operating model.” | Start in 60 seconds on Very Happy Cloud, or self-host the exact same MIT Docker image under your own access policy, storage, plugins, and optional Org collaboration layer. |

### How it differs from vendor remotes, desktop IDEs & heavy team suites

| Dimension | Very Happy | Single-vendor remotes | Desktop Electron worktree IDEs | Heavy AI team suites |
|---|---|---|---|---|
| **Primary surface** | **Web-first & installable PWA** (zero desktop client, instant SW updates on desktop, tablet, and phone) | Secondary web/app view tied to one provider | Heavy local desktop client; mobile is a companion view | Heavy org/IM portal with steep team migration cost |
| **True Work Anywhere** | One personal account spans laptops, Linux boxes & GPU servers; browser + cross-machine CLI `terminal attach` | Cloud sandbox without local VPN/GPU, or single-host tether | Tied to one local machine or manual host switching | Built around company channels rather than your personal machine fleet |
| **Agents & personal memory** | 6+ native agents (Claude, Codex, `agy`, Gemini, pi, `dsh`), Personal Global Context + Project memory, structured mobile approvals | Locked to one vendor subscription | Often defaults to `--dangerously-skip-permissions` or raw PTY text | Cloud bots disconnected from your local repos & worktrees |
| **Extensibility (The Moat)** | **Local-to-anywhere Web Plugins (`vh-plugin/v1`)**: 1-click official plugins, zero-VPN isolated panels, mobile decision cards, AI builder skill | Closed UI | Hard-coded vertical panels (PR views, etc.) bloating core app | Cloud webhooks / SaaS integrations only |
| **Team collaboration** | **Personal Space first**; optional zero-migration Dual-Space Org (`Basic → +Chat → +Issues`) when you want it | Single-session focus | Local single-user | All-or-nothing company rollout |

## One command to your first machine

On macOS or Linux (with Node.js 20.19+, 22.13+, or 24+), connect your machine to Very Happy Cloud in one auditable, `sudo`-free command:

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

The bootstrap downloads the script to a temporary file, verifies Node.js, pins and installs the exact `latest` `very-happy-cli` release without `sudo`, runs `very-happy doctor` without reading secret values, opens the one-time browser pairing approval, and starts the background daemon (`sh ./install.sh --dry-run` previews every step offline).

<details>
<summary><strong>Prefer step-by-step manual CLI setup?</strong></summary>

```bash
npm install --global very-happy-cli
very-happy doctor
very-happy auth login
very-happy daemon start
```

Approve the pairing request you just initiated, then open [veryhappy.dev](https://veryhappy.dev) and start your first session, terminal, or official plugin.

</details>

<details>
<summary><strong>Prefer self-hosting with Docker?</strong></summary>

Run the complete server + Web image on your own HTTPS host, then point your CLI daemon at it:

```bash
# 1. Generate and save a durable master secret (back it up alongside /data)
export HANDY_MASTER_SECRET="$(openssl rand -hex 32)"

# 2. Start the prebuilt server + Web UI on loopback (put behind your HTTPS reverse proxy)
docker run -d --name very-happy-server --restart unless-stopped \
  -p 127.0.0.1:3005:3005 \
  -e HANDY_MASTER_SECRET="$HANDY_MASTER_SECRET" \
  -e SIGNUP_MODE=invite \
  -e SIGNUP_INVITE_CODES='<bootstrap-code>' \
  -e SIGNUP_MAX_ACCOUNTS=10 \
  -v very-happy-data:/data \
  ghcr.io/mereithhh/very-happy-server:latest
curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:3005/health

# 3. After creating your first operator account, recreate the container with the SAME
#    HANDY_MASTER_SECRET, SIGNUP_MODE=closed, and without SIGNUP_INVITE_CODES.

# 4. Pair a machine against your self-hosted relay
export HAPPY_HOME_DIR="$HOME/.very-happy-selfhosted"
export HAPPY_SERVER_URL=https://vh.example.com
export HAPPY_WEBAPP_URL=https://vh.example.com
very-happy auth login && very-happy daemon start
```

Use a separate `HAPPY_HOME_DIR` per relay. See the complete [Self-hosting guide](docs/deployment.md) and [Configuration reference](docs/configuration.md).

</details>

## Supported agents & runtimes

Click **Install / Update** on any connected machine page in the Web UI to install Claude Code, Codex, Gemini CLI, or pi into user-level npm (never `sudo`), or bring your existing local installs. Pick any machine, runner, and account for your Main agent in **Settings → Main agent** (or run `very-happy main-agent start codex`).

| Agent / Surface | Status | Capabilities |
|---|---|---|
| **Claude Code** | First-class · Bundled SDK | Structured sessions, tool/diff cards, live permissions, in-place credential switch, sub-agents, `/btw` side chat, mid-turn fork, history import, optional `tmux` 3.2+ terminal mirror, Teams & Main agent |
| **Codex** | First-class · App-server | Native runner, `--profile` & `--worktree`, Standard/Extended context picker, live Steer, edit/retry with attachments, `/btw` side chat, mid-turn fork, custom API accounts, Teams & Main agent |
| **Antigravity (`agy`)** | First-class · Native ACP | Per-session ACP (`agy acp`), local Google login or custom `agy-api` key/base URL, live Steer, native point-in-time message fork (`CLI 0.2.272+`), live permission switching, tool/diff cards, Teams & Main agent |
| **Gemini CLI** | First-class · ACP | Streaming `--acp` daemon sessions, session ID recovery, default model picker, and custom `gemini-api` accounts |
| **pi** | First-class · Native RPC | Managed `pi --mode rpc` runner with live Steer, extension question cards, sub-agent cards, model & thinking-level picker, crash/archive recovery, terminal tools & Teams |
| **DeepSeek Harness (`dsh`)** | Shipped · Built-in ACP | Runs `@deepseek-ai/dsh` (Node 24.9+) with per-machine API key/gateway, `--fork-context` (up to 6 turns), ~80% auto-compaction, Teams & Main agent |
| **OpenClaw** | Shipped · Local gateway | Connects to a configured local OpenClaw gateway over its native protocol |
| **Generic ACP (`opencode` / custom)** | Beta · Stdio ACP | Runs `opencode` or any compatible Agent Client Protocol stdio command via `very-happy acp` |
| **Any `xterm-256color` TUI** | Universal · `tmux` TTY | Durable remote shells for `vim`, `lazygit`, `ssh`, REPLs, plus cross-machine `very-happy terminal attach` |

<details>
<summary><strong>Per-agent local setup tips (Antigravity, pi, DeepSeek Harness, Claude mirror)</strong></summary>

- **Claude Code**: Configure `ANTHROPIC_API_KEY` (or Bedrock / Vertex AI / Foundry) in the daemon's startup environment, or add a custom account under **Settings → Models & accounts**. Optional terminal-to-chat mirror for hand-started `claude` inside Web terminals: `very-happy install-terminal-hooks`.
- **Antigravity (`agy`) & Gemini CLI**: Authenticate locally (`agy acp --login` / `gemini`) or configure a custom API key and optional base URL under **Settings → Models & accounts**.
- **pi**: Click **Install pi on this machine** in the Web dialog (or run `npm install -g @earendil-works/pi-coding-agent`). Run `very-happy install-pi-tools` once to enable terminal naming, clipboard, and preview tools in plain `pi` terminals.
- **DeepSeek Harness (`dsh`)**: Install `npm install -g @deepseek-ai/dsh` on Node 24.9+, then add your DeepSeek key under **Settings → Models & accounts** (kept local to that machine). See [runner display & compatibility](specs/2026-12-runner-display.md).

</details>

## Keyboard, touch & mobile PWA

<p>
  <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd> unified command &amp; full-text session search &nbsp;·&nbsp;
  <kbd>⌘ P</kbd> / <kbd>@</kbd> file finder &amp; mentions &nbsp;·&nbsp;
  <kbd>⌘ ⇧ Enter</kbd> flow mode &nbsp;·&nbsp;
  <kbd>⌘ 1–9</kbd> quick switch &nbsp;·&nbsp;
  <kbd>⌘ J</kbd> scratch notes &nbsp;·&nbsp;
  <kbd>⌘ W</kbd> close tab (PWA)
</p>

On macOS, application chords use `Command` so `Ctrl+K/J/N/R` stay untouched inside readline and real terminal TUIs. Install Very Happy as a desktop or mobile **PWA** for standalone app chords, space-scoped Workbench Tabs, Home Screen push notifications, four-sided foldable/phone safe areas, 44px touch menus, and pull-to-reconnect. See the complete [keyboard and touch reference](docs/keyboard-shortcuts.md).

## Automations, CLI & MCP

- **[Automations](docs/automations.md)**: Schedule cron/interval jobs or fire local events (`very-happy auto fire <name>`) to spawn sessions, message sticky threads, or run scripts. Add `--precheck-shell` so exit `0` runs while any non-zero skip folds quietly into `×N` without waking an LLM; failures surface in **Needs my decision**.
- **[CLI, MCP & Webhooks](docs/channels.md)**: Managed Claude Code, Codex, Antigravity, Gemini CLI, and pi sessions receive built-in workspace MCP tools (`artifact_publish/get/list`, `context_list/read/write`, `copy_to_clipboard`, `open_preview`, and project/session tools). Configure outbound HTTPS webhooks, external `todoProvider` scripts, local daemon spawning (`very-happy spawn`), or cross-machine inspection (`very-happy sessions list/read --machine`, `very-happy send --resume`).

## Optional: lightweight team space & self-hosted governance

Very Happy is **personal-first**—you never need an organization to get 100% of its individual power. When you *do* want to collaborate with teammates or deploy inside a lab:

- **Dual-Space Org collaboration (`Basic → +Chat → +Issues`)**: Join an organization in place via `/join/<slug>` without migrating private personal sessions. Your Personal Space stays private and isolated (Org delegated turns strip Personal Global Context automatically, and Org Bot runs group separately in the sidebar). Start by sharing sessions/projects and asking a teammate's skill-tagged Bot, then optionally turn on lightweight Mixed Human×Agent Rooms (`@GitHub`/`@GitLab` private lookup, live work cards, room-to-issue handoff). See the [Organization Collaboration guide](docs/org-collaboration.md).
- **Audited live sharing & handover**: Share redacted read-only `/s/` links, invite real-name co-chatters (`Can send`), or grant time-limited, double-confirmed `Can operate` terminal handover with activity logs and instant revocation ([Sharing guide](docs/session-sharing.md)).
- **Self-hosted controls for AI labs & teams**: Run the MIT Docker stack with **OIDC SSO**, operator-pushed **global model channels** (keys never reach the browser), **request-tagged 👍/👎 RLHF feedback export** (JSONL/CSV + webhooks), and a **non-blocking audit sink**.

## Architecture & security model

<a href="docs/architecture.md">
  <img src="packages/happy-web-v2/public/architecture/session-data-flow.svg" width="100%" alt="Very Happy architecture: central control plane, measured-RTT regional relays, and machine-side daemon adapters">
</a>

- **Central state, regional low-latency relays**: Account state and message durability stay on the control server while latency-sensitive terminal bytes, RPC, plugin proxy traffic, and live session delivery anchor to the lowest measured healthy RTT relay (with transparent control-server fallback).
- **Explicit server-trusted model**: Very Happy uses a **server-trusted architecture**—it is **not end-to-end encrypted**. The server you connect to can recover account secrets and relay commands to your online daemons. Use Very Happy Cloud for fast convenience, or [self-host](docs/deployment.md) when you require full control over the operator, storage, and access policy. Read [Security & privacy](docs/security.md).

## Documentation & community

- **Live docs**: [veryhappy.dev/docs/quickstart](https://veryhappy.dev/docs/quickstart) · [Web Plugins](https://veryhappy.dev/docs/plugins)
- **Guides in this repo**: [Docs index](docs/README.md) · [Getting started](docs/getting-started.md) · [Web plugins](docs/plugins.md) · [Plugin UI guide](docs/plugin-ui.md) · [Projects](docs/projects.md) · [Teams](docs/agent-teams.md) · [Artifacts](docs/artifacts.md) · [Automations](docs/automations.md) · [Sharing & handover](docs/session-sharing.md) · [Lightweight Org space](docs/org-collaboration.md) · [Self-hosting](docs/deployment.md)
- **Contribute**: [Development guide](docs/development.md) · [Contributing](docs/CONTRIBUTING.md) · [Visual design contract](docs/design-language.md) · [Security policy](SECURITY.md)

MIT Licensed · Heavily evolved from [`slopus/happy`](NOTICE) by [Mereithhh (JoJo)](https://github.com/Mereithhh).
