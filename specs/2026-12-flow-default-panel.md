# B-1082 · Default quick panel

> Final · 2026-12-16 · Personal workspace · extends B-1080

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
