# B-1048 · Workspace continuity

Status: Final · Web and server

## Current behavior
- `sync/workbenchTabsStore.ts` closes and evicts tabs globally while `app/WorkbenchTabBar.tsx` filters the displayed list. `screens/sessions/OrgSidebarBody.tsx` opens shared sessions without an organization slug.
- `screens/orgs/OrgHubScreen.tsx` loads a default room even on the mobile list. The detail response can arrive after the selected room changes. `OrgRoomView.tsx` holds one text draft for different rooms.
- `screens/onboarding/FirstRunScreen.tsx` shows machine setup, team, automation and skills guides together. A member without a machine may need to visit an organization first.

## Contract
Keep the compact Codex-style workspace in docs/design-language.md. The personal main agent coordinates work across sessions. Session tabs represent a single conversation in its current space. A tab close, including the unmodified close shortcut, never archives or terminates work. Keep explicit archive, terminal close and pinned tabs. Only the current space contributes to close, restore, capacity and fallback. Preserve panel and inbox navigation, without persisting arbitrary query strings. Close the auxiliary preview on workspace change. Retain the existing sessionStorage array and keys; independent org session IDs are a client-only tab identity. Old clients can ignore new tab IDs. No session, auth, CLI, schema or daemon change.

Room identity controls rendering, composer, requests and read receipts. Switching must never display another room's messages or send its text. Keep drafts in memory only. Mobile list navigation does not open a room. Only eligible teams can receive a converted message. Show claim and approval outcomes from returned records. Server authorization remains authoritative.

## Acceptance
Cover mixed personal/A/B tabs, keyboard and touch close, restoration and pinned tabs, first-use setup and organization entry, mobile list/back, delayed room responses and drafts, team issue creation, and denied/approval states. Check light/dark modes, touch target sizes and horizontal overflow. Use disposable local accounts. Verify the release with a read-only production check, including build identity and health.

## Bot approval and rollout
Creating a Bot with a team must use the same membership approval as adding it later. Count pending elevation to autonomous, too. Preserve the lead/admin exception. Never change existing memberships or running jobs. Deploy Web and server as one image with the normal slot switch. No migration. Revert by switching back to the previous slot.

| Client | Server | Expected result |
| --- | --- | --- |
| Old | New | Existing create payload accepted. Approved team list omits pending memberships. |
| New | Old | Same fields. Show returned memberships. Old creation behavior until the switch. |
| New | New | Show pending permissions and team approval independently. Retry failed changes. |

Team issues accept new assignments and claims from approved, enabled, unpaused team Bots. Keep cross-team handoffs separate. A Bot does not grant its owner a new team room membership. Recheck before approving a claim. A pending proposal, human assignment or closed issue cannot be overwritten by a claim. Duplicate joins preserve approved membership. Create the Bot and its team memberships atomically.
