# B-1082 · Default quick panel

> Shipped · source 29760d302 · 2026-12-16 · Personal workspace · extends B-1080

Save one explicit choice of install ID and panel ID per account in the current
browser. Use it when starting a new flow. Changing panels for the current flow
does not replace that preference. Clearing the default restores the picker.
An absent account, storage failure, unavailable install, missing grant or offline
machine must not cause an unrelated panel to open. Never infer a replacement
from a name, plugin ID or list order. Do not persist tickets, content or drafts.

This is a host preference. Panels use the existing host.flow handshake at their
configured entry with the flow fragment. No manifest, permission, CLI or server
change. Older clients ignore the preference. Verify cold start, account isolation,
clear, explicit override, offline fallback and narrow keyboard use.

## Reading, focus and suspension

Only a visible, focused panel handles input. Before parking a frame, release
focus, make the frame inert and notify it with host.flowPause. This optional
event carries no grant. Retain the existing host.flowResume contract. A return
from preview resumes the actual group, even when the panel changed groups
internally. Older panels ignore the new event. Older hosts still restore via
host.flowResume. There is no server or CLI dependency.

Restore the invoking focus or the neutral chat surface. A conversation preview
uses the transcript's chronological filtering, limits the result to the latest
30 visible text messages, and initially focuses its scrolling region. Keep the
host's reading keys local to this region, never the terminal or a text field.
