# B-1080 · Flow mode

> Shipped · source c224f68db · 2026-12-16 · Personal workspace · extends B-1076

A user editing in a terminal must be able to inspect a queue, peek at a conversation and return to the same input. Flow changes layout in this window. Browser fullscreen is best effort, acquired on a user gesture and released only when owned. No preference sync or terminal recreation. Switching routes still uses normal detach and reconnect semantics.

## Existing behavior

- AppLayout.tsx:210–251 and AppShell.tsx keep a stable primary Outlet. WebTerminalScreen.tsx:2613–2620 already suppresses chrome except for search, selection and connection notices. Its cleanup at 2464–2473 disposes xterm. Cover the current route for transient actions.
- CommandPalette.tsx:189–214 captures both K chords. Empty results at 789–798 prioritize attention. Keep that behavior outside flow. Use only available rows for recent navigation.
- plugins/pluginBridge.ts:139–166 validates the frame, origin and current permissions. PluginPanelScreen.tsx:62–104 obtains single-use tickets. No key events cross the frame boundary.

## Interaction

- App modifier + Shift + Enter toggles flow. Escape stays with the terminal. Never steal composition or editor bindings. Show only available actions. App modifier + K then Enter returns to the last distinct visible target. Search still works. Chat browse uses j/k, gg/G, i, /, n/N, y, Enter, h/l, ? and q. Preserve per-session anchors, drafts and selection.
- App modifier + Shift + K opens the selected installed panel in a temporary surface. Close to resume input. Keep its frame mounted while parked. Entries can preview same-machine chat without navigating. Real navigation is explicit. No viewing or sending permission is implied by this UI.

## Compatibility and verification

- Optional host.flow request in the wire schema and Web bridge. A panel may announce readiness, dismiss, open the palette, leave flow or preview a same-machine session with session.widget. Only the current visible surface handles commands. Scope replies and resume to its origin. The Web never accepts keystrokes, service URLs or business operations through this method.
- Build wire then Web. No server or CLI deployment dependency. Older panels retain a host close control. Older hosts reject unknown methods. Unavailable installs keep normal workspace access. Roll back Web independently. Queue data, revision checks, submission guards and owner decisions belong to the plugin.
- Verify terminal focus and resize, nested preview, stale targets, IME, blocked fullscreen, disconnected/revoked plugin, overlay priority, dark/light desktop and 320/390 phone. No queue action on plain Return. No key replay. No approval or session creation on entry.
