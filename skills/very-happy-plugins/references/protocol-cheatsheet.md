# Very Happy Plugin Protocol v1 Cheatsheet

Concise endpoint, limit, and bridge reference aligned with `docs/plugin-api-v1.md` and `packages/happy-wire/src/plugins.ts`.

## Credentials (`$HAPPY_HOME_DIR/plugins/<id>/`, default `~/.happy/plugins/<id>/`)

- `runtime.json`: `{ "api": "http://127.0.0.1:<daemonPort>/plugin/v1", "installId": "...", "state": "enabled|update_pending|pending|rejected|disabled|disabled_by_operator|removed" }`
- `token`: `vhp_<base64url>` — trim and send in `Authorization: Bearer <token>`
- `secret`: 43-char unpadded base64url — trim and `Buffer.from(t, 'base64url')` → **32-byte HMAC key**
- Env helper: `eval "$(very-happy plugin env <id> --shell)"` sets `VH_PLUGIN_API`, `VH_PLUGIN_TOKEN_FILE`, `VH_PLUGIN_SECRET_FILE`

## Daemon Local API (`/plugin/v1/*`)

| Method & Path | Permission | Payload / Notes |
| --- | --- | --- |
| `GET /info` | any | Answers in every state: `{ apiVersion, features, installId, pluginId, state, grants, machineId }` |
| `PUT /badge` | `sidebar` | `{ count: 0..9999 \| null, tone?: "default"\|"attention", label?: 1..16 }` (60/min; non-empty trimmed label; only `attention` increments app badge) |
| `POST /decisions` | `decisions` | `{ key: 1..256, kind: "choice"\|"input"\|"notice", title: 1..120, bodyMd?: <=8KB, options?: 2..4, input?: { placeholder?: <=80, maxLength?: 1..2000, multiline? }, sessionId?, panelPath?, push?: true }` (max 50 open, 30 creates/min; `sessionId` also needs `session.widget` or `sessions.list`; `panelPath` also needs `panel`) |
| `PATCH /decisions/:key` | `decisions` | `{ title?, bodyMd?, options?, input?, panelPath?, reopen?: true, expectedVersion? }` (`panelPath` also needs `panel`) |
| `DELETE /decisions/:key` | `decisions` | `{ outcome?: "done"\|"dropped"\|"superseded", note?: <=500 }` |
| `GET /decisions` | `decisions` | `?state=open\|all&limit=1..200` |
| `PUT /sessions/:id/widget` | `session.widget` | `{ status: { label: 1..24, tone: "neutral"\|"info"\|"success"\|"warning"\|"danger" }, text?: <=280, actions?: <=2, panelPath?, expectedVersion? }` (max 3 plugins/session, 30 writes/session/min; `panelPath` also needs `panel`) |
| `GET /sessions/:id/widget` | `session.widget` | Returns `{ widget }` or `404` |
| `DELETE /sessions/:id/widget` | `session.widget` | Removes this plugin's chip from `:id` |
| `GET /events` | active install | `?after=<cursor>&wait=0..25` — pull fallback when no `callback.url` (requires `enabled` or `update_pending`) |
| `POST /events/ack` | active install | `{ upTo: <cursor> }` (requires `enabled` or `update_pending`) |
| `GET /sessions` | `sessions.list` | `?limit=1..100&cursor=...` (this machine only; audited) |
| `GET /sessions/:id/messages` | `sessions.read` | `?limit=1..50&before=...` (text only; audited) |

### Option & Action Limits

- Decision `options[]`: 2–4 items, `id: ^[a-z0-9_-]{1,16}$`, `label: 1..40`, `style?: "default"|"primary"|"danger"`, `detail?: <=200`.
- Widget `actions[]`: 0–2 items, `id: ^[a-z0-9_-]{1,16}$`, `label: 1..20`, `style?: "default"|"primary"|"danger"`, `confirm?: <=120`.
- Offline daemon: `PUT /badge`, `PUT /sessions/:id/widget`, and `POST/PATCH/DELETE /decisions` return `503 { error: "server_unreachable", queued: true }` while queued (up to 200 items/install, replayed in order on reconnect).

## Event Types (Push `POST callback.url` or Pull `GET /events`)

- `decision.responded`: `{ itemId, key, action: "choose"|"submit"|"dismiss", choice?, text?, note?, respondedAt, actor: "owner" }` — always close with `DELETE /decisions/:key` once handled!
- `widget.action`: `{ sessionId, actionId, at, actor: "owner" }`
- `install.changed`: `{ state, grants, manifestHash }`
- `ping`: `{}` (sent by `very-happy plugin doctor <id>`)

## Panel `postMessage` Bridge (optional theme & navigation sync)

Send to `window.parent.postMessage({ vh: 1, id: '1', method, params }, '*')` (20 calls/sec max):

- `host.hello` → `{ apiVersion, theme: "dark"|"light", locale, installId, panelId, mobile }`
- `host.theme.subscribe` → receives `{ vh: 1, event: "host.themeChanged", params: { theme } }`
- `host.setTitle` `{ title: 1..40 }`
- `host.navigate` `{ to: "panel", panelId, path? }` or `{ to: "session", sessionId }` (needs `session.widget`)
- `host.openExternal` `{ url: "https://..." }` (host confirms full URL with owner)
- `host.badge.refresh` (needs `sidebar`)

## Panel Proxy Limits

- Request body ≤ 8 MB, response body ≤ 32 MB, upstream timeout 25 s (total 30 s), 16 concurrent requests per install.
- No WebSocket or SSE (`501 unsupported_upgrade`). Non-GET requests must be same-origin (`403 origin_mismatch`).
