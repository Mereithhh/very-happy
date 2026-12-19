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
    <img src=".github/readme-hero.svg" width="100%" alt="Very Happy — Work anywhere. Any harness. Same context. Easy to migrate.">
  </a>
</div>

<p align="center">
  <strong>Work anywhere. Any harness. Same context. Easy to migrate.</strong>
</p>

<p align="center">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-171715?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Web and installable PWA" src="https://img.shields.io/badge/surface-Web_%2F_PWA-167d70?style=flat-square&labelColor=151515&color=167d70">
  <img alt="Agents: Claude, Codex, Antigravity, Gemini, pi, dsh" src="https://img.shields.io/badge/agents-Claude_%C2%B7_Codex_%C2%B7_Antigravity_%C2%B7_Gemini_%C2%B7_pi-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Node 20, 22 and 24" src="https://img.shields.io/badge/Node-20_%7C_22_%7C_24-20201e?style=flat-square&labelColor=151515&color=2a2a27">
  <img alt="Cloud or self-hosted Docker" src="https://img.shields.io/badge/deploy-Cloud_%2F_Docker-20201e?style=flat-square&labelColor=151515&color=2a2a27">
</p>

<p align="center">
  <a href="https://veryhappy.dev/welcome"><strong>Explore live workspace</strong></a>
  &nbsp;·&nbsp;
  <a href="#one-command-to-your-first-machine">Connect a machine</a>
  &nbsp;·&nbsp;
  <a href="docs/deployment.md">Self-host with Docker</a>
  &nbsp;·&nbsp;
  <a href="https://veryhappy.dev/docs/quickstart">Documentation</a>
</p>

---

**Very Happy** is an open-source web workspace for coding agents and terminals. Connect one computer, start a session and reply from your phone. Use the Web or installable PWA as your daily workspace. The work runs on the connected machine. Use [Very Happy Cloud](https://veryhappy.dev/welcome) or [self-host](docs/deployment.md).

### Bring the work you already have

- **Keep a conversation.** On the machine page, import a Claude Code chat or a Codex thread. Claude Code copies the conversation and Codex forks it. The original stays available. The two chats can still edit the same files.
- **Switch agents.** Put your test command in the project instructions. After Codex makes a change, start Claude Code in the same project and working directory to review it. They can use the same instructions while keeping separate histories.
- **Set a preference.** In **Settings → Global Context**, try “Start each review with the highest risk and one way to check it.” Edit and save, then ask for a review in a new personal session. Remove the line and save again to undo.

[Follow the walkthrough](https://veryhappy.dev/docs/context) · [Check agent support](https://veryhappy.dev/docs/integrations) · [Product direction](docs/roadmap.md#north-star)

> Import sends history to your [trusted server](https://veryhappy.dev/docs/security). Review sensitive content first. Local skills, credentials and tool permissions stay with their tools. Delegated Bots exclude personal context by default.

## What makes Very Happy different

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>01 · Choose your coding agent</h3>
      Structured conversations for <strong>Claude Code, Codex, Antigravity (<code>agy</code>), Gemini CLI, pi, and DeepSeek Harness</strong>. Available features vary by agent and include tool result cards, file diffs, live Steer, mid-turn forking, isolated Git worktrees, custom API accounts, and one-click Web CLI install.
    </td>
    <td width="50%" valign="top">
      <h3>02 · Parallel Agent Teams</h3>
      Give one goal to a lead. It delegates up to 32 parallel tasks across Claude Code, Codex, Antigravity, and pi in isolated Git worktrees. Read the clean <em>Just me &amp; the lead</em> view, and move a team to another machine if its host goes offline.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>03 · Main Agent &amp; Briefing Inbox</h3>
      Stop patrolling 20 open tabs. Hand off any conversation, file, or multi-selected batch to your <strong>Main agent</strong> (<code>/main-agent</code>), track built-in Issues &amp; Todos, and act only on items waiting in the <strong>Briefing</strong> inbox.
    </td>
    <td width="50%" valign="top">
      <h3>04 · Projects &amp; Shared Memory</h3>
      Group sessions, teams, and terminals across machines around one initiative. Write Markdown instructions once (included in supported new sessions) and let agents record an append-only log of decisions, findings, and handoffs without touching Git.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>05 · Artifacts v2 &amp; Live Handover</h3>
      Preview interactive HTML apps, Markdown reports, SVGs, and diagrams in an opaque-origin sandbox with 20-version history and revocable <code>/a/</code> links. Share chats via redacted <code>/s/</code> links, real-name co-chat, or time-limited audited <strong>Can operate</strong> shell handover.
    </td>
    <td width="50%" valign="top">
      <h3>06 · Durable <code>tmux</code> TTY &amp; Automations</h3>
      Drop into real <code>xterm-256color</code> terminals with 8 MB clipboard/drag file handoff, schedule cron or <code>auto fire</code> Automations with zero-LLM prechecks, and extend the UI with permission-gated local <strong>Web Plugins</strong>.
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <h3>07 · Organizations, Mixed Human×Agent Rooms &amp; 3-Layer Global Context</h3>
      Preview your profile, photo and time zone before saving. In room info, edit the announcement and avatar together, search members and confirm removals by name.
      Choose the room name to copy a link for people with access or to open chat in a new browser tab. Notifications and quotes open the original message. New arrivals stay unread until you return to the bottom.
      Search rooms or filter by unread messages and mentions on the left. Drag the divider to resize, collapse the list to focus, or tap Back on phones to switch rooms.
      Switch spaces in the sidebar. Close or restore tabs independently in each space without stopping running sessions. Turn a room message into an issue by choosing the receiving team. Only approved team Bots can claim its issues.<br/>
      Join via <code>/join/&lt;slug&gt;</code> to share sessions and projects, find a colleague’s Bot by skill, and preview your own Bot’s context. Open a reply notification to read the result and ask a follow-up. Choose a person when sharing privately. Turn on rooms and team tasks in Todos → More features when needed. Use <code>@GitHub</code> or <code>@GitLab</code> to look up a change privately while chatting. Find execution records under <strong>Org Bot sessions</strong> in the sidebar. Update the Bot machine to CLI 0.2.271 for scoped context on read-only and delegated turns. See the <a href="docs/org-collaboration.md">Organization Collaboration guide</a>.
    </td>
  </tr>
</table>

## Inside the workspace

<a href="https://veryhappy.dev/welcome">
  <img src="docs/screenshots/lead-workspace.png" width="100%" alt="Very Happy workspace: project-tree sidebar, folded lead conversation, and structured tool cards using sanitized data">
</a>
<p align="center"><sub>PROJECT-TREE SIDEBAR · STRUCTURED MULTI-AGENT CONVERSATION · FOLDED LEAD VIEW</sub></p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/teams-overview.png" width="100%" alt="Very Happy Teams coordinating parallel teammates across isolated Git worktrees">
      <p align="center"><sub><strong>VERY HAPPY TEAMS</strong> · PARALLEL WORKTREES &amp; REVIEW</sub></p>

Use the conversation heading to change grouping or open archives. Customize pinned shortcuts under More. Click an issue number in a wide chat to view the task alongside file changes. On phones, send a question to the online main agent from Home without including the existing draft.

[Linked issue and local test results](docs/screenshots/workbench-chat.png) · [Mobile issue list](docs/screenshots/workbench-issues.png) · [Automation setup](docs/screenshots/workbench-automation.png)
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/main-agent-briefing.png" width="100%" alt="Main agent full-screen coordinator beside the Needs-you Briefing board">
      <p align="center"><sub><strong>MAIN AGENT &amp; BRIEFING</strong> · DECISIONS WITHOUT TAB PATROL</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/projects-context.png" width="100%" alt="Very Happy Project page with shared instructions, decision log, and multi-machine sessions">
      <p align="center"><sub><strong>PROJECTS</strong> · SHARED INSTRUCTIONS &amp; DECISION LOG</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/workspace.png" width="100%" alt="Durable browser terminal beside live remote file browser and code preview">
      <p align="center"><sub><strong>DURABLE TMUX TTY</strong> · REMOTE FILES &amp; CLAUDE MIRROR</sub></p>
    </td>
  </tr>
</table>

### Structured chat when fast. Universal TTY when needed.

Enable immersive mode in the terminal toolbar (More on mobile). Copy the CLI attach command to another computer signed in to the same account, or run `very-happy terminal list` and then `very-happy terminal attach MACHINE/TERMINAL`. Both ends need CLI 0.2.273+. The views share one shell and its size. Press `Ctrl+]` to detach and leave it running.

The terminal is the compatibility layer. It forwards a real `tmux`-backed TTY (`TERM=xterm-256color` via xterm.js) and works with ordinary text TUIs (`vim`, `lazygit`, `htop`, `ssh`, database REPLs)—not only coding agents. Common text TUIs are the compatibility target; terminal-specific graphics extensions such as sixel or Kitty graphics are not guaranteed. Without `tmux`, Web terminals fall back to a non-persistent direct shell; optional Claude terminal-to-chat mirroring uses `tmux` 3.2+.

Paste a screenshot or drag a file straight onto any browser terminal: your chosen Cloud or self-hosted server acts as the trusted relay for a bounded transfer (up to **8 MB**), stages the file atomically under `~/.happy/uploads/terminal/` on the target machine, and inserts a shell-quoted path at the cursor. It never presses Enter for you.

<a href="https://veryhappy.dev/welcome#workspace">
  <img src="docs/screenshots/file-handoff.png" width="100%" alt="Browser terminal 8 MB clipboard and drag-and-drop file handoff">
</a>

## Why choose Very Happy?

| The friction | What carries it for you |
|---|---|
| “This goal has several independent pieces of work.” | A Team lead delegates parallel tasks to Claude Code, Codex, Antigravity (`agy`), and pi in isolated Git worktrees, bringing diffs and verification back to one review surface. |
| “My agents and terminals are scattered across several machines.” | One project-tree sidebar, Main agent, and task board aggregate every machine's sessions, Shared Projects, and *Waiting on you* decisions in one account. |
| “Structured chat is pleasant, but sometimes I need the actual tool.” | Keep structured tool/diff cards, Artifacts, and live Steer—and drop into a durable, unmodified `tmux` TTY/TUI whenever raw shell control matters. |
| “I left my desk, so the work stopped being legible.” | A responsive Web/PWA workspace keeps conversations, terminals, files, Artifacts, push notifications, and one-tap approvals within reach on your phone. |
| “Remote control must fit my operating model.” | Start immediately on Very Happy Cloud, or deploy the exact same MIT open-source Docker image under your own access policy, storage, and backups. |

### How it differs from vendor remotes and desktop IDEs

| Dimension | Very Happy | Single-vendor remotes | Desktop Electron worktree IDEs | App-Store mobile clients |
|---|---|---|---|---|
| **Primary surface** | Web-first & installable PWA with instant Service Worker updates on desktop, tablet, and phone | Secondary web/app view tied to one provider | Heavy local desktop app; mobile is a companion view | Native mobile app constrained by App Store / OTA lag |
| **True Work Anywhere** | One account aggregates laptops, Linux dev boxes, and GPU servers; close your laptop and servers keep running | Cloud sandbox without local VPN/GPU, or single-host tether | Tied to one local workstation or manual host switching | Per-host QR pairing without cross-machine workspace memory |
| **Agents & approvals** | 6+ native agents (Claude, Codex, `agy`, Gemini, pi, `dsh`), BYO subscriptions, structured mobile approval cards | Locked to one vendor subscription | Often defaults to `--dangerously-skip-permissions` / raw PTY text | Narrower runtime coverage |
| **Terminal durability** | Real `tmux` control-mode TTY (survives daemon upgrades; `tmux attach` locally) + 8 MB file handoff | No remote shell, or tied to host session lifetime | Daemon-owned plain PTYs that terminate on service restart | Basic shell without multi-tab `tmux` control mode |
| **Teams, Artifacts & data** | Cross-agent Teams, Projects memory, Main agent Briefing, sandboxed Artifacts v2, and self-hosted feedback export | Single-session focus | Local worktree tabs & GitHub PR bars; manual tab patrol | No Teams, Projects, Artifacts sandbox, or feedback flywheel |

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

Approve the pairing request you just initiated, then open [veryhappy.dev](https://veryhappy.dev) and start your first session or terminal.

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

Pick a machine, engine and account in **Settings → Main agent**. Claude Code, Codex, Antigravity and DeepSeek Harness support the main conversation, delegation, teams, organization bots, issues and automations. Run `very-happy main-agent start codex` on the host, adding `--new` to replace an idle conversation. Session details show the executable, model, permissions and tools reported by the runner.

Choose an agent and account directly on the machine page. When moving your main conversation, check the destination machine and pick an account there. Existing tasks stay on the original machine. Antigravity and DeepSeek Harness show reported changes and tests, with file names alone when no patch is available. [Display and compatibility](specs/2026-12-runner-display.md)

Codex accepts `--profile` and `--worktree` at local launch. Antigravity supports native forks. DeepSeek supports `very-happy spawn --fork-context <sessionId> --prompt "Check this"` to start a new conversation with up to six completed exchanges in the same working directory. Files are shared. The Web app offers an editable draft. Prioritizing a message in either engine requests an interruption and preserves completed actions. See [compatibility checks](specs/2026-12-first-class-agents.md#复验).

Click **Install / Update** on any connected machine page in the Web UI to install Claude Code, Codex, Gemini CLI, or pi into user-level npm (never `sudo`), or bring your existing local installs:

| Agent / Surface | Status | Capabilities |
|---|---|---|
| **Claude Code** | First-class · Bundled SDK | Structured sessions, tool/diff cards, live permissions, sub-agents, `/btw` side chat, mid-turn fork, history import, optional `tmux` 3.2+ terminal mirror, Teams & Main agent |
| **Codex** | First-class · App-server | Native runner, Standard/Extended context picker, live Steer, edit/retry with attachments, `/btw` side chat, mid-turn fork, custom API accounts, worktrees & Teams |
| **Antigravity (`agy`)** | First-class · Native ACP | Per-session ACP (`agy acp`), local Google login or custom `agy-api` key/base URL, native `session/fork`, live permission switching, tool/diff cards & Agent Teams |
| **Gemini CLI** | First-class · ACP | Streaming `--acp` daemon sessions, session ID recovery, default model picker, and custom `gemini-api` accounts |
| **pi** | First-class · Managed RPC/ACP | Live Steer, extension question cards, sub-agent cards, model & thinking-level picker, crash/archive recovery, terminal tools & Agent Teams |
| **DeepSeek Harness (`dsh`)** | Shipped · Built-in ACP | Runs `@deepseek-ai/dsh` (Node 24.9+) with per-machine API key or custom gateway URL and automatic ~80% context compaction |
| **OpenClaw** | Shipped · Local gateway | Connects to a configured local OpenClaw gateway over its native protocol |
| **Generic ACP (`opencode` / custom)** | Beta · Stdio ACP | Runs `opencode` or any compatible Agent Client Protocol stdio command via `very-happy acp` |
| **Any `xterm-256color` TUI** | Universal · `tmux` TTY | Durable remote shells for `vim`, `lazygit`, `ssh`, REPLs, and arbitrary terminal workflows |

<details>
<summary><strong>Per-agent local setup tips (Antigravity, pi, DeepSeek Harness, Claude mirror)</strong></summary>

- **Claude Code**: Configure `ANTHROPIC_API_KEY` (or Bedrock / Vertex AI / Foundry) in the daemon's startup environment, or add a custom account under **Settings → Models & accounts**. Optional terminal-to-chat mirror for hand-started `claude` inside Web terminals: `very-happy install-terminal-hooks`.
- **Antigravity (`agy`) & Gemini CLI**: Authenticate locally (`agy acp --login` / `gemini`) or configure a custom API key and optional base URL under **Settings → Models & accounts**.
- **pi**: Click **Install pi on this machine** in the Web dialog (or run `npm install -g @earendil-works/pi-coding-agent pi-acp@0.0.33`). Run `very-happy install-pi-tools` once to enable terminal naming, clipboard, and preview tools in plain `pi` terminals.
- **DeepSeek Harness (`dsh`)**: Install `npm install -g @deepseek-ai/dsh` on Node 24.9+, then add your DeepSeek key under **Settings → Models & accounts** (kept local to that machine). Use **Add and test**. If the key comes from a gateway, enter its Messages API root too. New sessions follow Flash automatically. Open **Models** to pin a version.

</details>

## Keyboard, touch & mobile PWA

<p>
  <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd> unified command &amp; full-text session search &nbsp;·&nbsp;
  <kbd>⌘ P</kbd> / <kbd>@</kbd> file finder &amp; mentions &nbsp;·&nbsp;
  <kbd>⌘ ⇧ Enter</kbd> flow mode &nbsp;·&nbsp;
  <kbd>⌘ 1–9</kbd> quick switch &nbsp;·&nbsp;
  <kbd>⌘ J</kbd> scratch notes
</p>

On macOS, application chords use `Command` so `Ctrl+K/J/N/R` stay untouched inside readline and real terminal TUIs. Install Very Happy as a desktop or mobile **PWA** for standalone app chords, Home Screen push notifications, four-sided foldable/phone safe areas, 44px touch menus, and pull-to-reconnect. See the complete [keyboard and touch reference](docs/keyboard-shortcuts.md).

### Use Chrome from a chat

[Install Very Happy Browser](https://chromewebstore.google.com/detail/very-happy-browser/kmplibijeangjbbjcmkmicjejfcofmml) · [Connection and preview guide](https://veryhappy.dev/docs/browser) · [Browser settings](https://veryhappy.dev/settings/browser)

Update the CLI on both computers, start the daemon and open a new personal chat or restart your existing one. Select **⋯ → Browser**, connect to a computer, then match the code and pick tabs in Chrome. **Take over** disconnects the agent and leaves your tabs open.

Choose **⋯ → Web preview** to view pages without an extension. Settings can show the connection bar or preview external chat links by default. Each connection still requires approval. Agents can read `very-happy skill browser` for instructions.

## Automate, extend & integrate

- **[Automations](docs/automations.md)**: Schedule cron/interval jobs or fire local events (`very-happy auto fire <name>`) to spawn sessions, message sticky threads, or run scripts. Add `--precheck-shell` so exit `0` runs while any non-zero skip folds quietly into `×N` without waking an LLM; failures surface in **Needs my decision**.
- **[Web Plugins v1 & AI Builder Skill](docs/plugins.md)**: Register local programs (`very-happy plugin add ./vh-plugin.json`) that add sidebar badges, origin-isolated `*.p.<host>` panels, mobile decision cards, and session widgets—each human-approved per permission ([API v1](docs/plugin-api-v1.md)). Point your coding agent at [`skills/very-happy-plugins/SKILL.md`](skills/very-happy-plugins/SKILL.md) to build custom local plugins in minutes, or run our four zero-dependency official plugins in the [Featured Plugins Gallery](examples/plugins/README.md): [Hello Board](examples/plugins/hello-board/), [GitHub PR Watch](examples/plugins/github-pr-watch/), [GPU & Job Monitor](examples/plugins/gpu-job-monitor/), and [Deploy Approval Gate](examples/plugins/deploy-approval-gate/). In **Settings → Plugins → Official plugins**, choose a machine running CLI 0.2.261 or later, review the permissions and select **Install and enable**. With CLI 0.2.262+, open **Installed → Update plugin** for new panels including live machine metrics and process tracking. Manual registration remains available.
- **[CLI, MCP & Webhooks](docs/channels.md)**: Managed Claude Code, Codex, Antigravity, Gemini CLI, and pi sessions receive built-in workspace MCP tools (`artifact_publish/get/list`, `copy_to_clipboard`, `open_preview`, and project/session tools). Configure outbound HTTPS webhooks, external `todoProvider` scripts, local daemon spawning (`very-happy spawn`), or cross-machine CLI inspection and messaging (`very-happy sessions list/read --machine`, `very-happy send --resume`).

## For teams & AI labs (self-hosted)

Running Very Happy on your own infrastructure unlocks built-in controls for engineering organizations and teams training or evaluating coding models:

- **OIDC SSO & global model channels**: Authenticate via your own OpenID Connect identity provider (`OIDC_*` with PKCE, JWKS verification, and email-domain allowlists) and push read-only `globalModelChannels` to member daemons via hot-reloaded `VH_INSTANCE_CONFIG_FILE`—gateway API keys never reach the browser.
- **Request-tagged RLHF & feedback flywheel**: When targeting your internal model gateway, the CLI injects unforgeable per-turn session and request ID headers so engineers' 👍/👎 turn ratings align cleanly with gateway logs, forward asynchronously via webhooks, and export as JSONL/CSV for admins.
- **Non-blocking audit sink & guarded approvals**: Stream stored messages, login attempts, archive/delete operations, and operator sharing events to your own audit collector without blocking sessions; structured tool approvals stay persisted in the stream, external release gates plug into mobile **Needs you** cards via HMAC-signed callbacks, and `Can operate` handover enforces expiration, audit logs, and server-side permission ceilings.

## Architecture & security model

<a href="docs/architecture.md">
  <img src="packages/happy-web-v2/public/architecture/session-data-flow.svg" width="100%" alt="Very Happy architecture: central control plane, measured-RTT regional relays, and machine-side daemon adapters">
</a>

- **Central state, regional low-latency relays**: Account state and message durability stay on the control server while latency-sensitive terminal bytes, RPC, and live session delivery automatically anchor to the lowest measured healthy RTT relay (with transparent control-server fallback).
- **Explicit server-trusted model**: Very Happy uses a **server-trusted architecture**—it is **not end-to-end encrypted**. The server you connect to can recover account secrets and relay commands to your online daemons. Use Very Happy Cloud for fast convenience, or [self-host](docs/deployment.md) when your organization requires full control over the operator, storage, and access policy. Read [Security & privacy](docs/security.md).

## Documentation & community

- **Live docs**: [veryhappy.dev/docs/quickstart](https://veryhappy.dev/docs/quickstart)
- **Guides in this repo**: [Docs index](docs/README.md) · [Getting started](docs/getting-started.md) · [Projects](docs/projects.md) · [Teams](docs/agent-teams.md) · [Artifacts](docs/artifacts.md) · [Sharing & handover](docs/session-sharing.md) · [Automations](docs/automations.md) · [Web plugins](docs/plugins.md) · [Self-hosting](docs/deployment.md) · [Roadmap](docs/roadmap.md)
- **Contribute**: [Development guide](docs/development.md) · [Contributing](docs/CONTRIBUTING.md) · [Visual design contract](docs/design-language.md) · [Security policy](SECURITY.md)

MIT Licensed · Heavily evolved from [`slopus/happy`](NOTICE) by [Mereithhh (JoJo)](https://github.com/Mereithhh).
