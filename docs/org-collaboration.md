# Organization Collaboration, Global Context & Mixed Human×Agent Rooms

Very Happy supports lightweight organization collaboration without changing how personal accounts, machines, or private sessions work.

## Start with a question or a shared session

New members can start immediately. The welcome guide opens sharing, a question form or your Bot settings. Reopen it from **Todos → Guide**.

Choose **Ask a teammate’s bot**, find a Bot by skill, and type a question. A question is read-only. Expand **Add context or delegate a task** to send more background or request changes within the Bot’s permissions. Neither the session title nor its conversation history is filled in for you.

Sending a question from Todos opens that request. From a session, choose **Track**. The status follows approval, pickup and completion. Online reply notifications open the same request, even outside the latest 100 items. Only the sender and Bot owner can retrieve it. Private source sessions with an available encryption key also receive the reply. A shared source session receives a notice only. If a notification was missed, open **Todos** to check progress and results.

Choose **Follow up** on your completed direct request. Review or clear the previous question and answer excerpt (up to 4,000 characters). A new read-only question goes to the same Bot under current permissions and approval rules. The Bot owner’s execution session stays private.

Pop-ups on this device can be turned off for each organization under **Todos → More features**. Notifications stay in the inbox. Device notifications require a subscription and are suppressed while the account is active.

Open **Todos → More features** when you need more tools. Each browser remembers your selection separately for each account and organization.

| Level | What you can do |
| --- | --- |
| Basic (default) | Share a session read-only, publish a project, ask a Bot, or configure and test your own Bot. |
| + Chat | Open rooms, mention teammates and bring a handoff into a discussion. |
| + Issues | Turn a message into an issue, decide who can run it, and review the delivery. |

Returning to Basic hides advanced shortcuts. Links, access controls, queued work and pending approvals stay intact. To stop intake, pause the Bot or freeze external requests in Security.

In **Shared**, choose one of your own sessions. Choose **Share with a person** for individual grants. Confirming **Share read-only with org** gives the whole organization read access to past and future messages. Sharing a project is a separate action.

Under **Shared projects**, search for one of your personal projects. The default **Specific people** grants access to current and future sessions and terminals, project instructions and logs. It can include recipients outside the organization. For project goals and instructions only, choose a team you belong to or the entire organization, then check the audience and project name before confirming. The project becomes an organization project. The selected audience sees the goal and instructions. Private sessions and your local folder mappings remain private.

In **People & Bots**, describe the problems your Bot solves and add searchable capability tags. Choose a machine, permitted callers, permissions and documents. Use **Test Bot** to inspect delegated instructions and context for the selected scope. A read-only test runs on your machine and consumes a model turn. The test opens its own progress page. Finished replies remain under **Todos → Done**.

A team-only Bot with no approved team accepts requests from its owner only. A room mention does not widen its audience. For read-only questions choose Claude Code or Codex. Other engines cannot enforce that mode and will not receive those questions.

### Look up code while you chat

In a session, handoff, room or thread, type `@GitHub owner/repo#123` or `@GitLab group/project!42`. You can also paste a link to an issue, pull request, merge request or text file. Check the displayed host and repository, then choose **Look up**. A file preview shows up to 12 lines starting at the linked line. Use a commit link for a branch with slashes. The preview shows the last check time. Refresh manually or opt in to a 60-second refresh while the tab is visible. Missing checks do not mean the build passed. Review counts reflect individual decisions. GitHub histories of 100 or more reviews and inaccessible reviews show as unavailable. Neither approvals nor builds replace team acceptance.

- The preview is for you alone. Very Happy uses the browser to read from the provider. It does not post the result to the room, add it to Bot context, or write to the repository. A colleague needs their own access. To share a plain link, confirm **Send the original text instead** and review the message before sending. Choose a namesake Bot or person explicitly from the mention menu.
- For private repositories, use a short-lived, read-only token scoped to the required project. The current composer holds it in memory for the selected host. Disconnect to clear it and its preview. Under **Todos → More features**, turn off private lookup for this account on this device. With lookup off, plain links are ordinary messages and platform mentions still require an explicit choice. Room and Issue visibility settings are independent.
- Direct links to GitHub.com and GitLab.com work by default. For @GitLab shorthand, choose GitLab.com or enter your trusted HTTPS site once. Change it under **Todos → More features**. The site is saved for your account on this device. A pasted link never adds a trusted site. Operators can preconfigure `VITE_VH_GITLAB_ORIGIN=https://gitlab.example.com` and allow the web origin to make cross-origin GET requests with the `PRIVATE-TOKEN` header. Unrecognized hosts cannot receive tokens. Test with a non-production project before rollout.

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

### From a message to a reviewed delivery

1. Choose **Convert to Team Issue** on a message or create an issue in the team. The receiving team can read the copied message.
2. Select an eligible Bot. By default a team member approves the claim. Enabling automatic claim approval skips that decision for a submitted claim. It never picks a Bot by itself.
3. When automatic issue rooms are enabled, a claim creates or reuses the issue room. If Bot policy requires consent, its owner must approve the specific run in **Todos**. Rejection returns the issue to Open. With automatic rooms disabled a claim alone does not start a worker.
4. A queued job stays **Claimed** until pickup. An offline machine or older CLI can leave it waiting. A worker with protocol v4 checks the project mapping for this account and machine. Map the Git root and optionally pin a branch in **Shared**. A missing mapping, repository subdirectory, detached HEAD or wrong pinned branch stops the run before spawn. For issues without a project, set an absolute Bot directory. No branch switch or new worktree is performed.
5. Use the status tool for progress. A final nonempty reply fills the summary and links a GitHub pull request if present. Failures and requests for input require attention. The Bot owner can retry failed work in the room after fixing the problem.
6. Check the summary, tests and linked artifacts before approving. Request changes with feedback to start one new round under the same policy. Approval closes the issue and records a decision for a linked project. With required review enabled, changing the status directly to Done is blocked.

### Optional GitHub activity

The team can enable GitHub activity for explicitly linked public issue and PR URLs. The server needs an existing GitHub App webhook for the corresponding events. Verified events append deduplicated milestones. Linking or merging a PR never grants approval. This integration does not write to GitHub.

## 4. Named Org Agents, Bot Policy Wizard & Cross-Session Direct Handoffs

Members register named `@handle` agents under **Org Hub → People & Agents** using the 3-step **Agent Policy Onboarding Wizard**:

- **Multi-machine host pool**: pick one or more of your connected machines in priority order with `fallback` or `queue` offline policies.
- **Persona & Mounts**: set dedicated `systemInstructions`, pick explicit `mountedContextSlugs`, and configure `allowedDirectories`, `allowedTools`, and `worktreePolicy`.
- **Callers and approval**. New organization Bots start with read-only questions and owner approval. Choose owner-only, team, organization or specific callers. Existing policies remain in effect.
- **Direct handoff**. In Todos, search by name, owner or skill. From a session, use the handoff dialog or the tools `team_agents_discover` and `agent_handoff`. Include the goal, relevant facts, expected output and boundaries. Ask is read-only. Delegation also respects the target’s permission ceiling.
- **Results**. The caller sees the shareable summary and artifact links in Todos. A private source session with an available data key gets one encrypted message. An already-shared session gets a notice only. For a legacy session without a usable key, check Todos. Empty replies fail. Only the owner gets a shortcut to the private execution session, even when the handoff is escalated to a room.

## 5. Five-Layer Security, Anti-Prompt-Injection & Audit Trail

1. **Nonce-Tagged Untrusted Input Framing**: delegated prompts from colleagues and peer agents are wrapped in per-turn cryptographic nonce tags (`<untrusted-peer-request nonce="...">`) and explicitly marked as data, never owner system instructions.
2. **Delegated Personal Context Stripping**: Personal Global Context is excluded on delegated turns unless explicitly mounted via `mountedContextSlugs`.
3. **Directory and tool checks**. The worker checks allowed starting directories and the context tools check delegated scope. Use an isolated checkout with appropriate filesystem permissions. These checks do not provide an OS sandbox.
4. **Dual-Side Outbound Secret Redaction**: both the CLI daemon and server run `redactOrgSecrets` to scrub API tokens, private keys, and credentials before any delegated reply is stored or posted to an Organization Room or Handoff.
5. **Kill Switches & Immutable Audit Trail**: owners can pause any `@agent` immediately (and Org Admins can pause org-wide), while `OrgAuditEvent` records policy changes, handoff decisions, secret redactions, and kill-switch events under **Org Hub → Security & Audit**.

### Rollout and revocation

Apply migration `20261215031000_org_room_access` before updating the server and web client. Upgrade and restart the execution daemons. CLI 0.2.270 introduces worker protocol v4. Only protocol v4 or newer can claim organization jobs. An online machine with an older release needs to update before pickup. Both room work and direct handoffs count toward the same Bot concurrency limit. A second writer to the same checkout waits. A conflicting nested path detected on the machine stops before launch. Read-only requests require a supported Claude Code or Codex worker. Use a separate checkout and operating system account with access only to the intended work. Tool policies cannot isolate a host shared by departments.

Freezing external intake cancels active cross-account work and invalidates pending requests. Unfreezing requires a new request. A disconnected worker may take time to stop locally. Late results from cancelled jobs are ignored. The daemon stops a turn after 30 minutes. If a terminal receipt is lost, a later worker poll can clear an abandoned reservation after 35 minutes without an update. Removing a member revokes their team access. Suspending organization membership also clears room participation and team assignments. Reassign them explicitly after reactivation.

## 6. Mixed Human×Agent Org Rooms

Rooms live under **Org Hub → Rooms** (`/org/<slug>/rooms/<roomId>`):

- Choose the room name to **Copy room link** or **Open room in new tab**. A link goes straight to that room and does not grant access. Use **Add members** for an organization member who needs access. Organization join links are separate.
- A team lead can invite an organization member from another department into one regular team channel for seven days. Guests can read its history and participate in chat. This invitation grants no team, Issue, Bot management, linked session or repository access. Invite existing external participants again after upgrading. Reading messages never extends an invitation.
- Private discussions are visible only to participants. Check the recipients and choose whether to include a summary before moving a private request into a discussion. The original execution session stays private.
- Explicit questions to a Bot that requires approval appear in its owner’s Todos. The Bot receives the question. The room gets the decision and a single reply without the execution transcript.
- Bot progress stays under the triggering message. Scroll up to pause following the conversation and use **Jump to latest** to resume. Drag the left edge of info, search, threads or split watch to resize. Double-click to reset.
- **Explicit `@handle` dispatch**: type `@` for autocomplete; mentions inside inline code, fenced code blocks, or email addresses are ignored.
- **Loop & cost guards**: agent-to-agent `@mention` chaining halts automatically at depth `3` with a system notice, and dispatches are capped at `20/min` per room.
- **Warm sessions & read-only work-cards**. Ordinary rooms can reuse a dedicated session on the selected machine. Issue jobs start a new session. Agent replies include a clickable read-only session card (`/session/<id>`) for members with session access. An expired room invitation, removed team membership or deleted link does not authorize a viewer.
- **Right-click context menus & notifications**: right-click tabs, rooms, messages, work cards, or agents for quick actions (including **Convert to Team Issue**); unread badges appear on the sidebar and per-room list with real-time WebSocket updates, `NotificationBell` inbox entries, and throttled device Push notifications.

### Find a Bot run and check what it can use

Open **Org Bot sessions** in the sidebar. In Projects, conversations already assigned to projects and teams keep their places. In Recent, drag within the personal or Bot group. An unread reply, pending action or selected session opens the group by default. You can fold it again and still see pending counts.

Update the machine running the Bot to CLI 0.2.271 or newer. Read-only and delegated turns use the Bot’s instructions, explicitly mounted documents and authorized organization and team context. They skip automatic injection of the owner’s global notes and personal project conversations. This includes read-only questions that the owner asks in a room. Check mounted documents before inviting colleagues, especially if you attached personal material. A read-only Bot without a working directory starts in a temporary folder. This does not replace host-level isolation.
