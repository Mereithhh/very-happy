# Organization Collaboration, Global Context & Mixed Human×Agent Rooms

Very Happy supports lightweight organization collaboration without changing how personal accounts, machines, or private sessions work.

## 1. Organizations & In-Place Account Claiming

Joining an organization via `/join/<slug>` (or `/join/<slug>?invite=<code>`) claims your **existing** personal account into the organization in place:

- **Personal data stays private**: your personal sessions, connected machines, private projects, and keys are never shared automatically, and running daemons are not interrupted.
- **No mandatory default project**: an organization does not force a default Project. Rooms, named agents, shared sessions, and org context work directly under the organization; projects can be attached optionally.
- **Claim paths**:
  1. **One-click verified domain**: if your account already has a verified email matching one of the organization's allowed domains, join in one click.
  2. **Work email OTP**: if you signed up with a personal email (e.g. Gmail), verify your company email with a 6-digit OTP to link it to your current account.
  3. **Safe conflict handling**:
     - If the work email belongs to an **empty** account (0 machines, 0 sessions), you can explicitly confirm reclaiming it onto your current account (`reclaimEmpty: true`).
     - If the work email belongs to an **active** account (≥1 machine or session), Very Happy refuses automatic merging (`409 email_owned_by_active_account`) so encrypted data is never mixed. Sign in with that account directly or ask an org admin.
  4. **Invite links & service accounts**: org admins can create invite links for contractors/guests and add service accounts directly without email OTP.

### Organization Creation Policy (Operators)

By default (`VH_ORG_CREATION_MODE=admin`), **only instance admins** (`VH_FEEDBACK_ADMIN_ACCOUNT_IDS` or `instanceConfig().admins`) can create new organizations or register email domains. Set `VH_ORG_CREATION_MODE=all` only if you want any signed-in user to self-create organizations. Public consumer email domains (such as `gmail.com`, `outlook.com`, `qq.com`, `163.com`) are always rejected as organization domains.

## 2. Five-Layer Privacy-Isolated Global Context

Instead of synchronizing dotfiles across machines and harnesses, Very Happy manages versioned Markdown context on the server and injects it automatically on turn 1 across **Claude Code, Codex, Gemini CLI, pi, and Antigravity CLI**:

1. **Org Context** (managed by org admins in **Org Hub → Org Context**)
2. **Team Context** (managed by team leads in **Org Hub → Teams → Team Context**, scoped to each Team)
3. **Project / Room Context** (scoped to the active Team Project or Organization Room)
4. **Bot Persona & Explicit Context Allowlist** (`systemInstructions` + `mountedContextSlugs` configured per `@agent` in the Bot Policy Wizard)
5. **Personal Global Context** (managed by you in **Settings → Global Context**, `/settings/context`)

- **Delegated Privacy Isolation**: whenever your `@agent` runs a **delegated** turn (an Org Room dispatch, a Team Issue War Room turn, or a cross-session peer Handoff), Very Happy **strips Personal Global Context by default** and injects only Org + Team + Project/Room + explicit `mountedContextSlugs` — so your private personal preferences and secrets never leak to colleagues.
- The `index` document injects automatically within strict UTF-8 byte budgets; sub-documents appear as a compact directory hint so agents can fetch them on demand via MCP (`context_list`, `context_read`).
- `context_write` is restricted to direct owner turns (`owner_only`) and refused inside delegated sessions so colleagues or other agents cannot overwrite your personal, team, or org rules.
- Older servers without `/v1/context` return `404` and newer CLIs degrade silently with zero errors.

## 3. Two-Level Governance: Organizations → Teams

An Organization can be divided into **Teams** (each with a short `keyPrefix` like `INF` or `CORE`, team members, team leads, assigned `@agents`, Team Context, and team-level Projects):

- **Team Issues Closed Loop**:
  1. Create a Team Issue (`INF-1`, `INF-2`, …) directly under **Teams → Issues**, or right-click any message in an Organization Room and choose **Convert to Team Issue**.
  2. **Bot Claim (Team-configurable)**:
     - Default (`autoClaimIssues: false`): an eligible team `@agent` submits a claim proposal (`proposed`) and waits for a team member to approve.
     - Opt-in (`autoClaimIssues: true`): an eligible `@agent` atomically claims the issue via CAS.
  3. **Auto-Created Issue War Room**: once claimed, Very Happy automatically creates a linked Issue War Room (`kind: 'issue'`) with the reporter, assignee owner, and bot, and dispatches the issue context into the room.
  4. **Human Review Gate**: when the bot moves the issue to `in_review`, a human reviewer approves (`done` — optionally archiving the War Room and appending a summary to the linked Team Project log) or requests changes (`in_progress`).
- **Org & Team Projects + Per-Machine Local Directory Mappings**:
  - Team Projects (`Project.teamId`) hold shared instructions, project logs, and team issues while keeping every member's local filesystem path independent via **Local Directory Mappings** (`(projectId, accountId, machineId) → localPath`).
  - Existing Personal Projects can be promoted to a Team Project in one click while keeping personal historical sessions private.

## 4. Named Org Agents, Bot Policy Wizard & Cross-Session Direct Handoffs

Members register named `@handle` agents under **Org Hub → People & Agents** using the 3-step **Agent Policy Onboarding Wizard**:

- **Multi-machine host pool**: pick one or more of your connected machines in priority order with `fallback` or `queue` offline policies.
- **Persona & Mounts**: set dedicated `systemInstructions`, pick explicit `mountedContextSlugs`, and configure `allowedDirectories`, `allowedTools`, and `worktreePolicy`.
- **Admission & Accept Mode**: choose who may call the bot (`owner_only`, `team_only`, `org_all`, `allowlist`) and how incoming peer handoffs are handled (`ask_every_time`, `trust_team`, `auto_readonly`, `auto_full`).
- **Cross-Session Direct Handoff**: from any personal or team session, an agent can discover eligible teammate bots via `team_agents_discover` and hand off a structured brief (`{ intent, verifiedFacts, artifacts, expectedOutput, boundaries }`) via `agent_handoff`:
  - Pending handoffs surface an owner approval card (`Approve once` / `Approve & Trust Team` / `Reject`).
  - Privilege attenuation enforces `min(callerTier, targetTier)` to prevent Confused Deputy escalation.
  - Any handoff can be escalated into a linked Collaboration Room in one click.

## 5. Five-Layer Security, Anti-Prompt-Injection & Audit Trail

1. **Nonce-Tagged Untrusted Input Framing**: delegated prompts from colleagues and peer agents are wrapped in per-turn cryptographic nonce tags (`<untrusted-peer-request nonce="...">`) and explicitly marked as data, never owner system instructions.
2. **Delegated Personal Context Stripping**: Personal Global Context is excluded on delegated turns unless explicitly mounted via `mountedContextSlugs`.
3. **Code-Layer Directory & Tool Guards**: the daemon enforces `allowedDirectories` path containment and `allowedTools` (`VH_ORG_ALLOWED_TOOLS`) before spawning or executing tools.
4. **Dual-Side Outbound Secret Redaction**: both the CLI daemon and server run `redactOrgSecrets` to scrub API tokens, private keys, and credentials before any delegated reply is stored or posted to an Organization Room or Handoff.
5. **Kill Switches & Immutable Audit Trail**: owners can pause any `@agent` immediately (and Org Admins can pause org-wide), while `OrgAuditEvent` records policy changes, handoff decisions, secret redactions, and kill-switch events under **Org Hub → Security & Audit**.

## 6. Mixed Human×Agent Org Rooms

Rooms live under **Org Hub → Rooms** (`/org/<slug>/rooms/<roomId>`):

- Choose the room name to **Copy room link** or **Open room in new tab**. A link goes straight to that room and does not grant access. Use **Add members** for an organization member who needs access. Organization join links are separate.
- Bot progress stays under the triggering message. Scroll up to pause following the conversation and use **Jump to latest** to resume. Drag the left edge of info, search, threads or split watch to resize. Double-click to reset.
- **Explicit `@handle` dispatch**: type `@` for autocomplete; mentions inside inline code, fenced code blocks, or email addresses are ignored.
- **Loop & cost guards**: agent-to-agent `@mention` chaining halts automatically at depth `3` with a system notice, and dispatches are capped at `20/min` per room.
- **Warm sessions & read-only work-cards**: each `(room, agent)` pair reuses a dedicated session on the selected machine. Agent replies include a clickable read-only session card (`/session/<id>`) so org colleagues can inspect full tool traces safely without gaining write/operator access.
- **Right-click context menus & notifications**: right-click tabs, rooms, messages, work cards, or agents for quick actions (including **Convert to Team Issue**); unread badges appear on the sidebar and per-room list with real-time WebSocket updates, `NotificationBell` inbox entries, and throttled device Push notifications.
