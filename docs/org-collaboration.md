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

## 2. Three-Layer Cross-Machine, Cross-Harness Global Context

Instead of synchronizing dotfiles across machines and harnesses, Very Happy manages versioned Markdown context on the server and injects it automatically on turn 1 across **Claude Code, Codex, Gemini CLI, pi, and Antigravity CLI**:

1. **Org Context** (managed by org admins in **Org Hub → Org Context**)
2. **Personal Global Context** (managed by you in **Settings → Global Context**, `/settings/context`)
3. **Room / Project Context** (automatically scoped to the active project or org room)

- The `index` document injects automatically within strict UTF-8 byte budgets; sub-documents (such as `coding-style` or `infra`) appear as a compact directory hint so agents can fetch them on demand via MCP (`context_list`, `context_read`).
- `context_write` is restricted to direct owner turns (`owner_only`) and refused inside Org Room sessions so colleagues or other agents cannot overwrite your personal or org rules.
- Older servers without `/v1/context` return `404` and newer CLIs degrade silently with zero errors.

## 3. Named Org Agents (Multi-Machine Host Pool)

Members can register named `@handle` agents under **Org Hub → People & Agents**:

- **Multi-machine host pool**: pick one or more of your connected machines in priority order.
- **Offline policy**:
  - `fallback`: automatically routes to the highest-priority online machine in the pool.
  - `queue`: pins execution to the primary machine and holds dispatches in `offline_queued` until that machine reconnects.
- **Permission tier**: `readonly` (plan/read-only), `owner_gated` (tool approvals stay strictly with the agent's owner), or `autonomous`.

## 4. Mixed Human×Agent Org Rooms

Rooms live under **Org Hub → Rooms** (`/org/<slug>/rooms/<roomId>`):

- **Explicit `@handle` dispatch**: type `@` for autocomplete; mentions inside inline code, fenced code blocks, or email addresses are ignored.
- **Loop & cost guards**: agent-to-agent `@mention` chaining halts automatically at depth `3` with a system notice, and dispatches are capped at `20/min` per room.
- **Warm sessions & read-only work-cards**: each `(room, agent)` pair reuses a dedicated session on the selected machine. Agent replies include a clickable read-only session card (`/session/<id>`) so org colleagues can inspect full tool traces safely without gaining write/operator access.
- **Notifications**: unread badges appear on the sidebar and per-room list; messages and `@agent` mentions deliver real-time WebSocket updates, in-app `NotificationBell` inbox entries, and throttled device Push notifications.
