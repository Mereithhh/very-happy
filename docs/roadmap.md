# Very Happy roadmap

## North star

**Work anywhere, while carrying as little operational context in your head as
possible.** Very Happy remembers the sessions, projects, files, artifacts,
decisions, interruptions, and agent handoffs around a piece of work. Desktop,
mobile PWA, CLI, and voice are entrances to the same workspace—not separate
silos.

The common path is calm and structured, while a real `tmux`-backed terminal
stays one click away whenever raw machine control is required.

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
