# B-1036: Workspace Switcher, Slim Sidebar, Org Room UX v2 & Big Update Launch

## Problem
After shipping B-1034 (Organizations, 3-layer Global Context, Named Org Agents, and Mixed Human×Agent Rooms), four real-world UX bottlenecks surfaced:
1. **Crowded Sidebar & Concept Collision**: Desktop sidebar shows 10 capability entries plus independent `New project` / `New team` rows, crowding the Chats list; `Teams` (multi-agent teams), `People` (contacts), and `Orgs` (company organizations + mixed rooms) collide conceptually, while `Orgs` is buried inside `More ▾`.
2. **Double-Sidebar Nesting in Org Rooms**: Opening `/org/:slug` shows the global left sidebar AND an inner 256px room list sidebar, compressing the active chat canvas.
3. **Room Collaboration Ergonomics**: Missing Enter-to-send / keyboard `@mention` navigation, human member management drawer for private rooms, quote-reply UI (`replyToMessageId` already exists in DB/API), live pulsing agent dispatch progress + failed-dispatch retry, 1-click agent onboarding for new members, and accidental unread clearing when entering an org overview.
4. **Release Visibility**: B-1034 shipped as a plain changelog text entry rather than a B-715 `major: true` + `featured: true` Big Update with visual highlight cards, `/whats-new` showcase, and public landing / README coverage.

## Design

### 1. Top Workspace Switcher & Dual-Mode Slim Sidebar
- **Workspace Switcher (`WorkspaceSwitcher.tsx` + `workspaceStore.ts`)**:
  - Replaces the static sidebar brand title with a switcher button (`Personal ▾` / `<Org Name> ▾`), showing aggregated org unread count when in Personal mode.
  - Dropdown lists: Personal Space, every joined Organization (with per-org unread badges), "All organizations / Join" (`/orgs`), and "+ Create organization" for instance admins (`canCreateOrg === true`).
  - Users with 0 orgs and `canCreateOrg === false` keep a clean, minimal personal header with zero visual clutter.
  - Active workspace persists per device (`localStorage`) and auto-syncs when navigating to `/org/:slug*`.
- **Personal Space Slim Sidebar**:
  - Top create area collapses to a single split row: `+ New session ▾` (`New project` and `New agent team` live inside the `▾` dropdown instead of standalone rows).
  - Default pinned capability rows reduce from 4 to 3 (`projects`, `issues` or `todos`, `automations`), while `board`, `teams` (labelled **Agent Teams / Agent 团队**), `people`, `artifacts`, `context` (`/settings/context`), and `feedback` live cleanly inside `More ▾` (user custom pinning still works).
- **Organization Space Slack/Linear Sidebar (`OrgSidebarBody.tsx`)**:
  - Primary row: `+ New room` + `Invite` (copies `/join/:slug`).
  - Section 1 (`Rooms`): direct `# Room` list with unread badges & live status; clicking opens `/org/:slug/rooms/:roomId` directly.
  - Section 2 (`Org Agents`): `@handle` list with live online dot & host count.
  - Section 3 (`Org Space`): compact links to `Shared`, `Members & Agents`, and `Org Context`.
  - Mobile top bar includes a compact Workspace Switcher pill (`Personal ▾` / `<Org> ▾`) so mobile users switch spaces in one tap.
  - Global footer (`Settings`, `Help`, `Big Update`, `Theme`, `NotificationBell`) remains persistent across both modes.

### 2. Org Room UX v2 & Backend Retry Support
- **Single-Pane Wide Chat on Desktop**: On desktop (`> 780px`), when viewing an org room, hide the redundant inner room list sidebar (the main left sidebar already displays all rooms); keep mobile (`<= 780px`) master-detail room list ↔ chat toggle intact.
- **Keyboard-First Composer**: `Enter` sends (with strict IME `isComposing` guard), `Shift+Enter` adds a newline; `@` mention popover supports `ArrowUp` / `ArrowDown` / `Enter` / `Tab` / `Escape`.
- **Human Member & Participant Drawer**: Room header participant pill opens an inline panel showing current human + agent participants (with Remove for admins) and a 1-click colleague picker (`addRoomParticipant({ kind: 'human', accountId })`).
- **Quote Reply (`replyToMessageId`)**: Hover/tap actions on each message (`Reply`, `Copy`). Replying shows a compact quoted bar above the composer and sends `replyToMessageId`; rendered messages display a clean quote reference block.
- **Live Agent Progress + Retry**:
  - `getOrgRoomDetail` includes recent (`<= 30m`) `failed` / `timed_out` dispatches alongside active dispatches (`queued`, `offline_queued`, `claimed`, `running`).
  - New additive endpoint `POST /v1/orgs/rooms/:id/dispatches/:dispatchId/retry` re-queues a failed/timed-out dispatch (resolving the agent's current online host or `offline_queued`, broadcasting `dispatch` WS event, zero schema migration).
  - Running/claimed dispatches render a live pulsing status row with direct `Watch live session ↗` link once `sessionId` is bound; failed/timed-out dispatches render an inline `Retry` button.
- **10-Second 1-Click Agent Onboarding**: Inside an org, if the current user has ≥1 online machine and 0 registered OrgAgents, show a dismissible 1-click registration card (`Register <host> as @<handle>-bot`, `readonly` safe default).
- **Safe Unread Semantics**: Entering `/org/:slug` without a `:roomId` no longer auto-marks an unread room as read; a room is marked read only when the user explicitly opens it (or navigates directly to `/org/:slug/rooms/:roomId`).

### 3. B-715 Big Update & Product Surfaces
- Upgrade `changelogRelease.ts` with a `major: true, featured: true` entry carrying 3 highlight cards + real dark/light EN/ZH WebP screenshots under `packages/happy-web-v2/src/app/whats-new/2026-12-11/`.
- Update `publicContent.ts`, `publicContent.zhHans.ts`, and `README.md` with Organizations, Mixed Rooms & 3-Layer Global Context highlights (strictly generic examples; zero sensitive terms).

## Compatibility & Verification
- Zero database schema migrations (100% additive route + frontend IA upgrade).
- All existing URLs (`/orgs`, `/org/:slug`, `/org/:slug/rooms/:id`, `/join/:slug`, `/settings/context`, `/projects`, `/issues`, `/teams`, `/people`, `/automations`, `/artifacts`) remain intact.
- Verified via server PGlite HTTP integration tests, Web V2 unit tests, design-lint, secret-scan, trust-model check, and full Desktop (`1280×800`) + Mobile (`390×844`) live browser end-to-end QA before production deploy.
