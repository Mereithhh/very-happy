# B-1078 — Recover a Codex copy and a rejected Claude credential

Status: Final

## Evidence and contract

The browser described a timeout as a machine connectivity problem even when a machine
returned an application error. Codex history RPCs had a 30 s inner timeout. A full fork
also serialized its entire history only to discard it. For a native copy omit unused
turns, preserve the legacy cut-after path, reject a source ID returned as a copy, and
keep validating the retained prefix for partial copies. Give only the short-lived
history client an overall budget inside the browser's recovery window. Close it even
on failure to initialize. Do not retry a mutating operation or interrupt the source.

New Web sends an optional UUID with Codex whole, completed and before-message copies.
New daemon uses the same bounded four-minute, machine-local receipt mechanism as Claude
with a separate codex-fork-result namespace. Only reads may follow a pending or lost
response. Old Web still receives inline results; old daemons ignore the extra field.
No relay, disk, or server changes. Ship Web first; either client may roll back separately.

An authenticated machine login probe cannot establish that a model endpoint will
accept its key. On Claude authentication errors offer owners a way to add a tested
API account on their machine and confirm an in-place switch without changing the
machine login, sending the failed prompt again or copying secrets into chat.
Never choose credentials automatically. Reuse account validation, capability and
confirmation gates. No account actions for shared or mirrored sessions.

## Acceptance

Test the actual history path beyond 30 s, late and lost replies, the legacy cut,
and one independent copy. Check a synthetic long rollout with native Codex. Test
the authentication recovery flow, including rejected accounts, cancel and shared
views. Exercise a narrow viewport. Real provider credentials remain with the owner.

## Implementation notes

The temporary client has an 80 s inline or 165 s receipt budget. Its full-view
turn reader retains the first item identity and user inputs (including steers)
from each page. Older servers use thread/read. The account switch pins the
verified endpoint in Claude flag settings, overriding stale machine headers
and routing. A synthetic 39-turn 82 MB rollout passed whole and 34-turn fork
checks on native Codex 0.154. A local Claude fixture reproduced the disabled
key response and recovered on the other endpoint without sending old credentials.
