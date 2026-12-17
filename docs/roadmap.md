# Very Happy roadmap

## North star

**Work anywhere. Any harness. Same context. Easy to migrate.**

Start with the tools you already use. Pick up the same task on a phone or
laptop, switch agents, and keep the decisions, preferences and skills you
chose to bring. An experienced user can trace each part to its source, edit
it there, and verify what changed. A first-time user can start working before
learning any of those controls.

This is the product direction. See **Available now** for shipped capabilities.
Very Happy uses a server-trusted architecture. Users decide what to share.
Switching tools must never silently grant access to a file, credential or
private conversation.

### Product review

| Promise | What a user should be able to do | What to check in a PR |
| --- | --- | --- |
| Work anywhere | Resume the task from another device and know which machine is working. | Check the handoff or reconnect path, including offline and stale states. |
| Any harness | Choose another supported agent without giving up the workflow. | Use capability checks. Show a useful fallback when a feature is missing. |
| Same context | Carry the same authorized sources and decisions across tools. | Distinguish source, delivery and actual reads. Surface omissions and never imply identical model behavior. |
| Easy to migrate | Try existing work without a reset, and leave with the originals intact. | Show what moves, what stays local, what needs consent and how to undo it. |

**Default to a working first step. Reveal complexity as needed.** For example,
let someone try a preference in a new session before showing file paths. From
that same preference, an expert can inspect the backing file, preview a change
and see which sessions it affects. Keep direct terminal access close at hand.

For each PR, describe the task, the relevant promise and a concrete check.
One good example beats four checkmarks. State any trade-off. For a change
with no user-facing impact, explain why in one line. Use the
[PR template](../.github/pull_request_template.md) and
[review process](PROCESS.md#product-review).

This roadmap uses three explicit horizons:
- **Available now**: shipped in the current release on `main`.
- **Next**: active engineering direction (not a fixed release date).
- **Long-term concept**: product exploration.

## Available now

### Unified multi-machine workspace

- **First-class multi-agent conversations**: structured tool cards, file diffs,
  collapsible thinking traces, live permission switching, prompt queueing/Steer,
  inline transcript annotations, answer 👍/👎 feedback, and crash/offline
  recovery across **Claude Code** (bundled Agent SDK + optional terminal mirror),
  **Codex** (native app-server, Standard/Extended context), **Antigravity
  (`agy`)** (native ACP session/fork, Google login or custom API key), **Gemini
  CLI** (`--acp` streaming & custom accounts), **pi** (managed RPC/ACP runner,
  question & sub-agent cards), **DeepSeek Harness (`dsh`)**, plus **OpenClaw**
  gateway and generic CLI ACP presets (`opencode` / custom stdio).
- **One-click harness installation & isolated worktrees**: install or update
  Claude Code, Codex, Gemini CLI, and pi from the Web (user-level npm, never
  `sudo`), start sessions in isolated Git worktrees, and fork conversations—even
  while a turn is still running.
- **Projects & shared memory**: group sessions, teams, and terminals across
  machines; inject versioned Markdown instructions automatically; maintain an
  append-only decision, finding, and handoff log; and batch move, summarize, or
  wrap up sessions with desktop-style Shift/Cmd multi-select.
- **Durable Web terminals & file handoff**: `tmux` control-mode terminals with
  scrollback persistence, full-text search, quick-open path links, file browser
  with 50 MiB downloads and CSV/Excel previews, and 8 MB clipboard/drag-and-drop
  file handoff (`~/.happy/uploads/terminal/`) without auto-execution.
- **Artifacts v2**: publish interactive HTML apps, Markdown reports, SVGs, and
  images into an opaque-origin CSP sandbox (`/artifact-frame.html`), compare up
  to 20 versions, and issue expiring, revocable `/a/` public links.
- **Responsive Web & mobile PWA**: desktop, tablet, phone, and foldable support
  with unified `⌘K` full-text command search, editable drafts, presence-aware
  push notifications, four-sided safe areas, and touch pull-to-reconnect.

### Coordination, automation, and extensions

- **Very Happy Teams**: delegate a goal through a team lead across up to 32
  parallel tasks in isolated worktrees using Claude Code, Codex, Antigravity
  (`agy`), and pi; read the folded *Just me & the lead* view; restore archived
  teams; or move a team to another machine if its host goes offline.
- **Main agent, Briefing & Issues**: workspace-wide `/main-agent` coordinator
  with hold-to-talk voice input, six *"Hand to Main agent"* entry points, built-in
  Issues + external Todo provider loop, and a *Waiting on you / Needs my
  decision* briefing inbox that folds no-op background checks.
- **Account Automations**: cron, interval, one-shot, and local `very-happy auto
  fire` triggers with zero-LLM prechecks (non-zero skips fold into `×N`) and
  sticky session continuation.
- **Web Plugins v1**: local programs extend Very Happy with sidebar badges,
  origin-isolated panels (`*.p.<host>`), decision cards, and session widgets—each
  explicitly approved per permission by a signed-in human.
- **Live sharing & audited handover**: expiring `/s/` read-only links with
  server-side secret redaction, named `Can send` co-chat, time-bounded audited
  `Can operate` terminal handover, and whole-project or single-terminal sharing.

### Deployment and operation

- **Cloud or self-hosted**: start on Very Happy Cloud or run the pinned
  open-source Docker image under your own access policy, storage, and backups,
  with optional measured-RTT regional relays.
- **Identity & quotas**: passwordless Email OTP, Google, optional OIDC /
  password sign-in, configurable signup modes/caps, per-account resource quotas,
  and compressed message chunk compaction.
- **Explicit trust boundary**: server-trusted architecture (not end-to-end
  encrypted), documented clearly across onboarding, sharing, and self-hosting.

## Next

### My Context

- Start with a reversible trial using existing Codex and Antigravity setups.
  Let users inspect the resolved layers, compare machines, and edit a supported
  source with a preview. Keep private skills, credentials and native configuration
  under their owner's control. See the [My Context design](../specs/2026-12-my-context.md).

### Cross-machine teams and deeper provider routing

- Allow a single Team to span multiple execution machines when repositories or
  specialized hardware (e.g., GPU build box + local laptop) live on different
  hosts, with explicit per-machine resource budgets.
- Optional rule-based model/runner suggestions by task kind while keeping human
  override explicit.

### Richer collaborative spaces and review loops

- Shared team Spaces built on the people directory and project grants for
  multi-owner engineering squads.
- Deeper inline PR/diff review round-trips between human comments, Artifacts,
  and running worktree teammates.

### Optional native desktop shell

- Keep the Web/PWA as the primary daily client while evaluating a lightweight
  desktop wrapper for global OS hotkeys and local notification bridging.

## Long-term concept: the spatial agent office

A spatial or pixel-art multi-agent overview remains an exploratory lens on top
of the same workspace state: seeing active rooms, handoffs, and blocked
decisions at a glance and stepping directly into the conversation that needs
judgment.

## How roadmap items become commitments

A direction becomes a release commitment only after its behavior, trust
boundary, compatibility matrix, and failure modes are specified under `specs/`,
implemented with regression tests, and shipped through the release gates.
