# Very Happy documentation

Very Happy is an open-source Web and PWA workspace for every connected machine
and coding agent you run — Claude Code, Codex, Antigravity (`agy`), Gemini CLI,
pi, DeepSeek Harness (`dsh`), OpenClaw, and real `tmux` terminals. Start single
sessions or parallel Teams, share context across Projects, preview live
Artifacts, and decide on background work from one Briefing inbox.

## Start and use the workspace

- [Getting started](getting-started.md): one-command bootstrap or manual setup,
  sign-in, machine pairing, first session, Main agent briefing, and workspace tour.
- [Projects](projects.md): group sessions, teams, and terminals across machines
  with shared instructions and an append-only decision/handoff log.
- [Very Happy Teams](agent-teams.md): give one goal to a lead, delegate up to 32
  parallel tasks across Claude Code, Codex, Antigravity (`agy`), and pi in
  isolated Git worktrees, read the folded *Just me & the lead* view, or move a
  team if its host goes offline.
- [Artifacts](artifacts.md): preview interactive HTML pages, Markdown reports,
  SVGs, and images in an isolated sandbox, compare up to 20 versions, and create
  revocable `/a/` share links.
- [Session, terminal & project sharing](session-sharing.md): share an expiring
  read-only `/s/` link with server-side secret masking, invite teammates on your
  server to co-chat under their own name, grant a time-limited audited
  **Can operate** terminal handover, or share an entire project.
- [Automations](automations.md): schedule cron jobs or trigger runs via
  `very-happy auto fire`, skip no-op ticks with lightweight prechecks, and act on
  items waiting for your decision.
- [Web plugins](plugins.md): let a local program on your machine add a sidebar
  badge, sandboxed full-page panel, decision cards, and session widgets — each
  approved per permission ([API v1](plugin-api-v1.md),
  [AI builder Skill](../skills/very-happy-plugins/SKILL.md),
  [Featured plugins gallery](../examples/plugins/README.md)).
- [Keyboard and touch](keyboard-shortcuts.md): the unified `⌘K` / `Ctrl+K`
  command and full-text search palette, `@` file mentions, native terminal
  shortcut preservation, PWA chords, and mobile gestures (including pull-to-reconnect).
- [Public Cloud](public-server.md): hosted-instance trust boundary, registration,
  capacity, and service expectations.
- [CLI architecture and operation](cli-architecture.md): daemon lifecycle,
  cross-machine session proxy (`--machine`), and automation commands.
- [Troubleshooting](troubleshooting.md): login, machine pairing, multiple Node
  prefixes, and recovery.

## Deploy and operate your own instance

- [Self-hosting](deployment.md): single-container Docker deployment, TLS reverse
  proxy, backups, and optional regional relays.
- [Configuration](configuration.md): server, web, relay, and CLI environment
  variables, agent credentials, and feature flags.
- [Turning on Web plugins](plugins.md#self-hosting): wildcard panel origin and
  operator controls.
- [Architecture and data flow](architecture.md): control server vs measured-RTT
  regional relays, structured runner normalization, and `tmux` control mode.
- [Security and privacy model](security.md): server-trusted architecture (not
  end-to-end encrypted), remote execution blast radius, and operator duties.
- [Accounts and quotas](accounts-and-quotas.md): Email OTP, Google, OIDC, and
  per-account resource limits.
- [Upgrading and rollback](upgrading.md): compatibility order, blue-green
  cutover, and daemon updates.

## Build and contribute

- [Development](development.md)
- [Contributing](CONTRIBUTING.md)
- [Visual design contract](design-language.md)
- [Product roadmap and north star](roadmap.md)
- [External channels & MCP contracts](channels.md)
- [Wire protocol](protocol.md), [HTTP API](api.md),
  [realtime/RPC](realtime-sync-and-rpc.md), [permissions](permission-resolution.md),
  and [encryption formats](encryption.md)
- [Shared wire schemas](happy-wire.md)

The production frontend is `packages/happy-web-v2`; `packages/happy-app` is an
archived upstream Expo/Tauri seed kept only for historical reference and
excluded from the supported security/build scope. Where older architecture notes
differ from current code, package source and `specs/` win.

## Maintainer internals

`PROCESS.md`, `backlog.md`, `operations.md`, and `../specs/` document the
release train and production runbooks. Files under `docs/plans/` are upstream
archives; all new designs live in `specs/`.
