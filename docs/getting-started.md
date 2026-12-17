# Getting started

**Work anywhere. Any harness. Same context. Easy to migrate.**

Connect one computer first. Already paired? [Continue on your phone, switch agents in a project, set a personal preference or import a conversation](https://veryhappy.dev/docs/context).

This path uses the maintainer-operated Cloud. For your own relay, first follow
[Self-hosting](deployment.md), then substitute your server URL below.

## Recommended way to work

Use the responsive Web UI or installable PWA as your everyday workspace. The
CLI is the machine-side companion: install it once, approve the pairing, start
the daemon, and leave that daemon running. Return to the CLI for diagnostics,
automation, explicit local launches, or recovery—not because the product asks
you to live in a second interface.

Web-first does not mean CLI-free. The connected daemon is what lets the browser
reach processes and files on your machine; the Web/PWA is the recommended
control surface for that capability.

## Fast path: connect in one command

On macOS or Linux, the Cloud bootstrap installs one exact published CLI version,
runs local diagnostics, opens the normal one-time Web approval, and starts
the detached daemon:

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

The bootstrap still needs Node.js because the CLI and daemon run on Node. If
`node` or `npm` is missing, install a supported Node.js release from the
[official download page](https://nodejs.org/en/download)—npm is included—then
run the same command again. The script fails with this guidance rather than
invoking `sudo` or silently changing the system runtime.

Read the [version-controlled script](../packages/happy-web-v2/public/install.sh)
before running remote code. Hosted bytes can change with a Web release, so the
auditable path is to download, compare, and run the local file. Preview its
commands offline without making local changes:

```bash
sh ./install.sh --dry-run
```

The script never invokes `sudo`, installs tmux, writes provider credentials, or
enables optional Claude hooks. You still need to configure the agent path you
intend to use. Continue below for the dependency boundaries, fully manual flow,
and self-hosted endpoint setup. If you add a structured Claude credential after
the bootstrap has started the daemon, restart it so the background process
inherits the new environment:

```bash
very-happy daemon stop && very-happy daemon start
```

## 1. Prepare the machine

Install the required runtime and decide which optional capabilities this machine
needs:

| Dependency | Status | What changes if it is missing |
|---|---|---|
| Node.js 20.19+ within 20.x, 22.13+ within 22.x, or 24+, with npm | Required | The CLI and daemon cannot run |
| Provider credentials and, where applicable, a local agent command | Required for that agent path | Structured Claude uses the bundled Agent SDK; native Claude terminal/mirror, Codex, Gemini, OpenCode, and OpenClaw need their local command or gateway |
| `tmux` | Recommended | Web terminals fall back to a non-durable direct shell. A brief browser reconnect may recover it while the same daemon still holds the PTY, but it is not discoverable for durable/cross-device reattach and ends after daemon restart or idle cleanup |
| `tmux` 3.2+ | Required only for the optional Claude terminal mirror | Durable terminal basics still work on older tmux, but the terminal-to-structured binding is unavailable |

Claude Code is the default and deepest integration. Its structured path ships
inside the CLI through the Agent SDK and needs valid Claude provider credentials,
not a separate `claude` command on `PATH`. The native Claude TUI/mirror does need
that command. Codex is also supported,
while Gemini and custom compatible commands run through the beta ACP backend
when they expose a compatible Agent Client Protocol endpoint over stdio.
OpenClaw uses its own local gateway adapter, not ACP. The optional coordinating
meta-agent currently requires Claude Code, and voice entry requires a configured
compatible voice service. Agent credentials remain in that provider's local
configuration or environment by default. The optional `very-happy connect`
command instead uploads a selected OAuth credential to the trusted relay; it is
not needed for this quick start and is currently used primarily by the Gemini
path. Confirm the agent runs normally as the same OS user and with the same
environment that will run the daemon.

Common tmux installs:

```bash
brew install tmux             # macOS
sudo apt install tmux         # Debian / Ubuntu / WSL
sudo dnf install tmux         # Fedora / RHEL family
tmux -V
```

Native Windows uses the direct-shell fallback; use WSL when you need tmux-backed
terminal persistence. The CLI bundles `ripgrep` and `difftastic` on supported
platforms, so do not install them just for Very Happy.

```bash
npm install -g very-happy-cli
very-happy --version
very-happy doctor
```

`very-happy doctor` shows the actual relay and approval UI, Node version, tmux
capability, visible agent commands, authentication, and daemon status. Before
pairing, “not authenticated” and “daemon not started yet” are expected next
steps. Fix unsupported Node or endpoint errors; yellow optional items describe
the exact degradation.

### Configure Claude for structured sessions

Very Happy bundles the Claude Agent SDK, but it does not bundle Claude usage or
broker a Claude account. For a public/third-party integration, configure one of
Anthropic's supported machine credentials for the **same OS user and startup
environment as the daemon**:

- `ANTHROPIC_API_KEY` from the Claude Console (the simplest first run), or
- Amazon Bedrock, Google Vertex AI, or Microsoft Foundry with its normal cloud
  credentials and `CLAUDE_CODE_USE_BEDROCK=true`,
  `CLAUDE_CODE_USE_VERTEX=true`, or `CLAUDE_CODE_USE_FOUNDRY=true`.

For an interactive first run, avoid placing a key in shell history:

```bash
if [ -n "${ZSH_VERSION:-}" ]; then
  read -rs "ANTHROPIC_API_KEY?Anthropic API key: "
else
  read -rsp "Anthropic API key: " ANTHROPIC_API_KEY
fi
printf '\n'
export ANTHROPIC_API_KEY
very-happy doctor
```

`doctor` reports only the credential **category**, never its value. Existing
Claude `apiKeyHelper` or local Claude credential files are also detected when
available, but OS-keychain credentials cannot be verified by Doctor. Very Happy
does not ask users to sign in to Claude.ai and does not transmit Claude provider
credentials to the relay in this normal flow. The optional `very-happy connect`
flow is separate, uploads the selected credential to the trusted relay, and is
not required for structured Claude.

If a service manager starts the daemon, put the credential in that service's
secret store or a mode-`0600` environment file; exporting it in an unrelated
terminal will not reach an already-running service. After any credential change,
restart and verify what the daemon actually inherited:

```bash
very-happy daemon stop
very-happy daemon start
very-happy daemon status   # shows the non-secret Claude source seen at startup
```

See [Configuration](configuration.md#claude-credentials-for-structured-sessions)
for provider and recovery details.

## 2. Create or sign in to an account

Open [veryhappy.dev](https://veryhappy.dev). Use an email verification code by
default, choose Google, or use username/password when the relay enables it. New
registration can be open, invite-only, closed, or temporarily
full; an existing account can still sign in in every mode.

On a phone or tablet, Very Happy proactively offers a Home Screen install after
the page loads. Android/Chromium can open the browser-owned install dialog from
that panel. On iPhone/iPad or another browser without the install event, follow
the panel's **Share/browser menu → Add to Home Screen / Install app** steps.
Installed Web Apps and prompts dismissed within the last seven days are not
shown again. Installation is optional; the same responsive UI works in a normal
browser tab.

iOS reads the status-bar style only when the app is added to the Home Screen.
If the top of an iPhone/iPad Home Screen install looks blurred (iOS 26 and later,
installs made before 2026-10-21), remove the icon and add it again.

The hosted relay is [server-trusted](security.md). Do not continue with a machine
whose contents or remote-control capability you are unwilling to expose to the
server operator.

## 3. Connect the machine

```bash
very-happy auth login
```

Open the generated HTTPS link and approve only if you initiated it on the machine
in front of you. Pairing links expire; generate a new one instead of forwarding
or reusing an old link.

For a self-hosted relay:

```bash
export HAPPY_HOME_DIR="$HOME/.very-happy-happy.example.com"
export HAPPY_SERVER_URL=https://happy.example.com
export HAPPY_WEBAPP_URL=https://happy.example.com
very-happy auth login
```

PowerShell equivalent for self-hosting:

```powershell
$env:HAPPY_HOME_DIR="$HOME/.very-happy-happy.example.com"
$env:HAPPY_SERVER_URL='https://happy.example.com'
$env:HAPPY_WEBAPP_URL='https://happy.example.com'
very-happy auth login
```

Use a separate `HAPPY_HOME_DIR` for each relay so an existing Cloud or other
self-hosted machine identity is not overwritten. If you intentionally switch an
existing home, use `very-happy auth login --force`. Both endpoint variables must
remain set for `very-happy daemon start` and later CLI
commands: `HAPPY_SERVER_URL` selects API/WebSocket traffic, while
`HAPPY_WEBAPP_URL` is the browser origin opened for machine approval. They may be
different origins in an advanced deployment, but both must belong to the same
relay/account environment. Persist them in `$HAPPY_HOME_DIR/settings.json` only
if you do not want to export them for every daemon start; see
[Configuration](configuration.md).
Changing either endpoint and running `very-happy daemon start` restarts a daemon
that is still connected to the previous relay. `very-happy doctor` shows both
configured and running daemon endpoints.

## 4. Start the machine daemon

```bash
very-happy daemon start
```

This starts a detached background process. The machine appears in Web while its
daemon is connected. Run the command again after a reboot unless your service
manager starts it automatically. Confirm it is online with
`very-happy daemon status`.

## 5. Start the first session

Return to the Web UI, choose **New session**, select the connected machine and a
directory, then choose Claude. This Web-created structured path uses the bundled
Agent SDK and your Claude provider credentials.

Already have conversations on that machine from the `claude` CLI, the Claude
Code desktop app, or claude.ai? Choose **Import a Claude Code conversation…**
from the **+** menu (also in the command palette and on the machine page). The
daemon lists the transcripts under `~/.claude/projects` that Very Happy does not
track yet; clicking one copies the transcript and opens a new chat that
continues from its full history in the same directory. The original file is
left untouched, so the tool that wrote it keeps working. Importing needs the
current CLI on that machine (`daemonState.claudeHistory`); older daemons show an
upgrade hint instead of a list.

You can also choose **New terminal** and run a shell or ordinary
`xterm-256color`-compatible text workflow. That path carries the real TTY stream
and does not depend on a coding-agent protocol: shells, vim, lazygit, ssh, and
database consoles all use the same transport. `tmux` keeps the process durable
when the browser disconnects; without tmux, the direct-shell fallback is not
durable. These generic terminal tools do not automatically gain structured
messages, diffs, or agent controls. xterm.js is the browser renderer; sixel,
Kitty graphics, and other terminal-specific extensions are not guaranteed.

A fresh browser starts new sessions in **Review Changes First** mode. Keep it on
until you are comfortable with the relay and machine boundary; change it under
**Settings → Agents → New sessions** when you intentionally want auto-apply.
Existing devices preserve their saved behavior, so check the toggle when using
an older Very Happy browser profile.

To start a local agent process from a terminal instead, install that command
first:

```bash
cd /path/to/project
very-happy          # local Claude TUI; requires external claude
very-happy codex    # Codex
very-happy gemini   # Gemini through ACP (beta)
very-happy acp opencode
very-happy dsh      # DeepSeek Harness through its ACP server (Node.js 24.9+)
very-happy openclaw # OpenClaw through its local gateway
```

When the machine is online, you can also choose **New session**, select
the machine, project directory, and agent, then start. A generic compatible
command can also run with `very-happy acp -- your-agent --agent-specific-acp-flag`. Use
`very-happy daemon status` and [Troubleshooting](troubleshooting.md) if the
machine stays offline.

### Tour the workspace after the machine connects

Once the first machine appears, an account with no conversation or terminal
opens the compact **Help & getting started** page automatically, including on
mobile. Start both paths once: **New conversation** opens a structured agent
session, while **New terminal** opens a real shell/TUI. Return to Help at any
time from the top-left Very Happy mark or **Settings → Help & getting started**.
The first actions stay visible; detailed workspace capabilities are grouped in
expandable topics. Open **Settings** early to review appearance and language,
agent defaults and review mode, saved prompt shortcuts and terminal behavior,
notifications, connected machines, channels, and clipboard handoffs.

The guide also points to the everyday tools that are easy to miss:

- Press `Command/Ctrl+K` to search actions, chats, terminals, and what was said;
  `Command/Ctrl+.` opens saved prompts, and `Command/Ctrl+J` toggles scratch
  notes. Visible sidebar and header buttons provide the same paths on touch.
- `Command/Ctrl+Shift+F` and the sidebar search button open the same palette:
  it searches every session's title, project, team (lead and members), sharer
  and tags plus the conversations on each online machine, and lists matching
  projects and teams too. Every word must match; title hits rank first and a
  row found another way shows why. A snippet opens the session on the hit.
- The sidebar groups sessions by [project](projects.md). Sessions outside a
  project are grouped by folder, and **Make this folder a project** turns one
  into a project whose sessions share instructions and a decision log.
- Type `@` in the message box to mention a project file (the same list as
  `Command/Ctrl+P`); Claude Code reads the mentioned file itself.
- Text the agent writes for you to send (a reply, an email, release notes)
  appears as an editable **Draft** box. Edit it in place and copy it; the edit
  is saved and syncs across your devices, **Restore original** undoes it, and
  your next message carries the final text and a diff to the agent (a chip above
  the composer shows it; remove the chip to leave it out). Agents get the
  formatting hint from the Web on Claude, Codex and Gemini; pi does not get it
  yet.
- Open **Files** from a conversation or terminal header. Paths emitted by
  structured agent tools are clickable and open the same preview surface.
- Keep temporary prompts and context in the notes dock. Open **Todo** from the
  sidebar or command palette to read the provider configured on a machine and
  group its items by list or priority.
- Open **Automations** from the sidebar to schedule or trigger agent sessions
  and scripts on one machine (cron with time zone, interval, once, or fired by
  `very-happy auto fire`). Runs that fail, expire or wait for you appear under
  **Needs my decision** at the top of the task board. See
  [automations.md](automations.md); the entry only shows when the server has
  the feature enabled.
- After installing the optional Claude terminal hooks, a Claude process started
  inside a Very Happy Web terminal can switch between the native terminal TUI
  and its structured text transcript. This toggle is Claude-specific; a generic
  terminal does not manufacture structured events.
- Paste a clipboard image/file or drag a file onto a Web terminal to upload it
  to the selected machine and insert its safely quoted path. The Web client does
  not press Enter or execute the path.
- Ask a managed agent to copy a result for you: its `copy_to_clipboard` handoff
  sends text to the browser. **Settings → Channels** controls automatic copy,
  and clipboard history keeps received items available for manual copy. The
  standalone MCP bridge for plain Claude exposes only this clipboard tool.

### Optional: configure integrations

**Todo provider.** Add a machine-local command to `~/.happy/settings.json`,
then open **Todo** and select that machine:

```jsonc
{
  "todoProvider": {
    "command": "/absolute/path/to/your-provider",
    "args": ["--source", "work"],
    "timeoutMs": 20000
  }
}
```

The command is deliberately not editable from Web because it executes local
code. Copy the zero-dependency example at
`packages/happy-cli/examples/todo-provider-jsonfile.mjs`, and see
[Channels: Todo provider](channels.md#inbound-todo-provider-external-task-lists-in-the-web-ui)
for the `list / complete / create` contract.

**Account webhook.** Open **Settings → Channels**, enter one HTTPS endpoint,
choose completion and/or permission events, then save. An account has one
webhook configuration; saving replaces it. Private, loopback, link-local, and
redirect targets are rejected. Delivery is best-effort, so do not build a
workflow that depends on guaranteed notification delivery.

**Dispatch through the main agent.** Click **Main agent** in the sidebar,
choose **Open main agent** in `Command+K`, or use the entry on your phone's
session list to open the full-page conversation. On desktop, the workspace
sidebar keeps your expanded or collapsed setting. The briefing shows
**Waiting on you** and the main agent's latest reports and decisions. If it
cannot fit beside the conversation, select **Waiting** in the header to open
it as a drawer. Click outside it or press **Esc** to dismiss it. The waiting
count in the session list opens the briefing directly. You can pick an
option, reply, mark an item handled,
or open its source session from there. On a wide screen, `Command+Shift+E`
from another session opens a temporary side panel. The first time, pick a
machine that can run Claude and stays online, then **Enable**; review the
skip-approval setting in **Settings → Voice**. Ask it to spawn work in an absolute path, for
example `Dispatch a Claude session in /srv/project to fix the login tests`.
This is a high-privilege machine-control surface: it can read, send, spawn,
stop, and archive sessions. Your account has one main agent; it currently dispatches Claude on its
machine; automatic cross-provider/cross-machine routing is not implied. See
[Channels: Web Assistant](channels.md#inbound-web-assistant--meta-agent).

**Hand something to the main agent from where you are.** A Briefing-board card
(**Hand to main agent**), a failed automation run (**Ask main agent why**), an
issue (**Let main agent plan it**), a team page (**Ask main agent about this
team**), the bar shown after a notification tap (**Ask main agent what this
is**) and a file preview each open the main agent with a default question and a
`References:` list of the ids it is about (`session:…`, `board:…`, `run:…`,
`issue:…`, `team:…`, `file:…`). Nothing is sent until you press send; the text
goes below any unsent draft. Without a main agent yet, it waits on the enable
page. A file on another machine than the main agent's is flagged in the
question, because the main agent cannot read it there.

Other ways in (none of them sends anything until you press send): on a phone
the session list opens with an **Ask the main agent…** bar and a line showing
how many Briefing items wait on you; a session's **⋯** menu has **Ask main
agent**; the empty pane on desktop has **Tell the main agent what you want
done**; a new session's draft page has **Let the main agent arrange it**, which
hands over your draft. In **Settings → Main agent**, **Open the main agent when
the app starts** (off by default) makes a phone or installed app start there.

The main agent conversation shows the latest 30 turns, with a date divider
between days. Use **View earlier** to read older turns. Click the one-line system
notices to expand them. Approval cards appear where you can answer them, and
a failed step without an agent reply gets a one-line explanation. For tool
details, use **⋯ → View the full conversation in the session**. From the dock,
**Open full screen** takes you to the main agent page.

### Hand a local file to the terminal

While a Web terminal is focused, paste a clipboard image/file or drag a file
onto the terminal. Very Happy transfers at most 8 MB in bounded chunks through
the trusted relay to the selected daemon, stages the completed file under
`~/.happy/uploads/terminal/`, and pastes an absolute path quoted for the
daemon's default shell at the cursor.
It does not press Enter or execute a command. The upload UI reports progress and
failure; files are exposed at the final path only after all chunks arrive.

An older daemon keeps the legacy small-file behavior, but larger handoffs ask
you to update the CLI and restart the daemon. The relay is part of the trust
boundary and can access relayed content, so use this only with a relay operator
you trust.

On native Windows, install the current daemon before using automatic path
insertion: the daemon tells the Web client whether the terminal defaults to cmd
or PowerShell. An older Windows daemon cannot provide that fact, so the upload
may complete but the Web client refuses to paste an ambiguously quoted path.
WSL follows the POSIX path.

### Optional: mirror hand-started Claude terminals

Very Happy supports two Claude paths. SDK-backed conversations are structured
by default. When `tmux` is installed, the terminal path keeps the real Claude
Code TUI running inside a durable session and relays that terminal stream to the
browser. Without `tmux`, Web terminals use a non-persistent direct-shell
fallback. If you have `tmux` 3.2 or newer and want a hand-started `claude`
process inside a Very Happy Web terminal to also gain the
terminal-to-structured toggle, install the optional hooks explicitly:

```bash
very-happy install-terminal-hooks
# rollback
very-happy install-terminal-hooks --remove
```

The command merges Very Happy's SessionStart/SessionEnd entries into
`~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`) without
removing foreign hooks. The binding exists only for Claude started inside a
Very Happy terminal while the daemon is running. This structured mirror is a
Claude-specific capability; other agent terminals keep their native TUI but do
not automatically gain the same structured view.

### Optional: MCP handoffs into Web

Base managed Claude sessions can use MCP tools to change the session title, copy
text to the browser clipboard, open a file preview, and report progress. The
managed Codex, Gemini, and ACP bridge exposes title, clipboard, and preview
handoffs. Tool availability varies by runner.

The optional assistant/meta-agent Claude variant additionally receives
`sessions_list`, `session_read`, `session_send`, `session_spawn`,
`session_kill`, `session_archive`, `terminals_list`, `terminal_read`,
`terminal_send`, `memory_update`, and `journal_append`. These can read or mutate
local work; treat the assistant and its prompt/tool permissions as a
high-privilege machine control surface.

A plain `claude` can opt into the narrower clipboard-only bridge:

```bash
claude mcp add --scope user very-happy-clipboard -- very-happy mcp
```

Because the command uses `--scope user`, that tool becomes available to every
Claude session for the same OS user, not only a process inside a Very Happy Web
terminal. The standalone `very-happy mcp` command currently adds only
`copy_to_clipboard`; it does not add preview, progress, spawning, or provider
routing, and it needs the local daemon. See
[Channels and integrations](channels.md) for the exact contracts.

## 6. Learn the fast paths

Press `Command+K` on macOS or `Ctrl+K` on Windows/Linux to search actions,
chats, terminals, and what was said in every conversation. `Command+Shift+F` /
`Ctrl+Shift+F` and, on a phone, the sidebar search button open the same palette. Very Happy keeps macOS `Ctrl` chords available to readline and the real
TUI, and documents where installed-PWA shortcuts differ from browser tabs.

See [Keyboard and touch navigation](keyboard-shortcuts.md) for session switching,
saved prompts, notes, back navigation, and the browser-safe new/close fallbacks.

## Next

- [CLI and daemon](cli-architecture.md)
- [Keyboard and touch navigation](keyboard-shortcuts.md)
- [Public Cloud](public-server.md)
- [Configuration](configuration.md)
- [Security and privacy](security.md)
