---
name: very-happy-plugins
description: Build, secure, register, and debug local Very Happy Web Plugins (`vh-plugin/v1`) that add sidebar badges, origin-isolated full-page panels (`*.p.<host>`), mobile "Needs you" decision cards, and session header widgets. Use when asked to turn a local dashboard, hardware monitor, PR watcher, or approval workflow into a Very Happy plugin.
---

# Very Happy Plugins Builder (`vh-plugin/v1`)

A **Very Happy Web Plugin** is an ordinary local HTTP program running on `127.0.0.1` plus a `vh-plugin/v1` JSON manifest. Once the signed-in owner approves its permissions on the web, Very Happy exposes it safely across desktop and mobile PWA—with **zero public port exposure, zero VPN, zero HTTPS certificate setup, and per-permission human approval**.

> **Official plugins vs. custom plugins:** If the user only wants one of the four bundled official plugins (`hello-board`, `github-pr-watch`, `gpu-job-monitor`, `deploy-approval-gate`), tell them to open **Settings → Plugins → Official plugins** in Very Happy, pick a connected machine (CLI `0.2.261+`; `0.2.262+` for upgraded panels), review permissions, and click **Install and enable**—the daemon verifies SHA-256 digests and supervises the plugin lifecycle automatically. Use the workflow below when building a **custom** local plugin or customizing an example.

## What a plugin can add

| Extension point | Manifest requirement | Permission | Best used for |
| --- | --- | --- | --- |
| **Sidebar badge** | `sidebar: { title, panel }` | `sidebar` + `panel` | Live counter (`0..9999`), attention dot (`tone: "attention"`) |
| **Full-page panel** | `panels: [{ id, title, upstream, entry }]` | `panel` | Mobile-friendly HTML dashboard served at its own origin (`*.p.<host>`) |
| **Decision cards** | `callback.url` (push) or pull loop | `decisions` | Mobile **Needs you** approvals (`choice`), text input (`input`), or alerts (`notice`) |
| **Session widget** | `sessionWidget: true` | `session.widget` | Live status chip in a session header (`status.label <= 24`, up to 2 actions) |

Optional sensitive reads (`sessions.list`, `sessions.read`) are unchecked by default and require explicit second confirmation. **Never request them unless the plugin truly reads session lists or messages.**

## Non-negotiable security rules

Every plugin you generate MUST obey all six rules:

1. **Never trust loopback**: Any local process can hit `127.0.0.1:<port>`. Copy `references/verify.mjs` into the plugin directory and verify `X-VH-Signature` (HMAC-SHA256 using the **32 decoded bytes** from the base64url `secret` file—never raw file text) on:
   - `POST /vh/callback` (`verifyEvent` over exact raw request bytes + `createDedupe()` to guard at-least-once delivery + ±300s timestamp window), and
   - every non-GET/HEAD panel API write (`verifyRequest` over method, `req.url`, headers, and raw body). Allow unsigned local dev writes **only** behind an explicit opt-in env flag (e.g., `*_INSECURE_LOCAL=1`, default off).
2. **Re-read credentials dynamically**: Read `runtime.json`, `token`, and `secret` from `~/.happy/plugins/<id>/` (respecting `HAPPY_HOME_DIR` and `VH_PLUGIN_API` / `VH_PLUGIN_TOKEN_FILE` / `VH_PLUGIN_SECRET_FILE`) on every call so approval and `very-happy plugin rotate <id>` work without restarting. Stop pushing when `runtime.json.state` is neither `enabled` nor `update_pending`.
3. **Strict loopback manifest URLs**: `upstream` MUST be `http://127.0.0.1:<port>` or `http://[::1]:<port>` (`1024..65535`, NO `localhost`, NO path/query/fragment). `callback.url` follows the same host rule plus a clean path (e.g. `http://127.0.0.1:4311/vh/callback`). Bind the HTTP server to `127.0.0.1`, never `0.0.0.0`.
4. **Zero command injection & zero XSS**: If invoking local CLIs (`gh`, `nvidia-smi`, `git`), ALWAYS use `execFile` / `spawn` with an argv array and explicit `timeout`—never string-interpolated shells (`exec`). In panel HTML, render dynamic strings via `textContent` or safe DOM builders, never unescaped `innerHTML`, and set `X-Content-Type-Options: nosniff` + `Cache-Control: no-store`.
5. **Bounded request bodies & JSON parsing**: Cap incoming HTTP request bodies (e.g., 64 KB for callbacks/API writes) and return `413` on overflow, `400` on malformed JSON.
6. **Honest action safety**: Decision card buttons call back into your plugin; never wire a one-tap button to arbitrary shell execution. Put destructive actions behind explicit confirmation (`confirm` on widgets) or opt-in env flags.

## Manifest rules (`vh-plugin.json`)

```json
{
  "schema": "vh-plugin/v1",
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "0.1.0",
  "description": "Concise description shown on the approval screen (<= 280 chars).",
  "publisher": { "name": "Your Name" },
  "icon": "server",
  "minApi": 1,
  "permissions": ["sidebar", "panel", "decisions"],
  "sidebar": { "title": "My Plugin", "panel": "main" },
  "panels": [
    { "id": "main", "title": "My Plugin", "upstream": "http://127.0.0.1:4320", "entry": "/" }
  ],
  "callback": { "url": "http://127.0.0.1:4320/vh/callback" }
}
```

- `id`: `^[a-z0-9][a-z0-9-]{1,31}$` (lowercase letters, digits, hyphens).
- `icon`: one emoji or one built-in name from: `puzzle kanban bot inbox bell chart list terminal calendar check clock code database file flag folder globe heart home layers mail map package rocket search server settings shield star tag user zap`. SVG/image URLs are rejected.
- Feature fields MUST match `permissions` both ways: `sidebar` ⇔ `sidebar`, `panels` ⇔ `panel`, `sessionWidget: true` ⇔ `session.widget`.
- Never use WebSocket or SSE (`text/event-stream`) inside a v1 panel—the proxy returns `501 unsupported_upgrade`. Poll JSON endpoints (`setInterval` + visibility guard) instead.
- Use root-relative `fetch('/api/...')` in panel JS; the panel runs at the root of its own origin. Sync dark/light theme with Very Happy via `postMessage` (`host.hello` and `host.theme.subscribe`; see `references/protocol-cheatsheet.md`).

For panels, follow the [plugin UI design guide](../../docs/plugin-ui.md). Lead with the main task, keep advanced controls discoverable and preserve input and selection across refreshes. Verify the embedded panel at phone and desktop widths, in both themes, with empty, error and populated data.

## Step-by-step build & registration workflow

1. **Choose a free loopback port** (1024–65535; official examples use `4310`–`4313`, so pick e.g. `4320+`) and minimal required permissions.
2. **Write the plugin files** (zero-dependency Node 20+ ESM recommended so anyone can audit and run it immediately):
   - `vh-plugin.json`
   - `verify.mjs` (copy verbatim from `references/verify.mjs`)
   - `server.mjs` (export `createApp` for unit testing; bind `127.0.0.1` only when run directly)
   - `server.test.mjs` (test signature verification, unsigned write rejection `401`, event dedupe, and main behavior with `node --test`)
   - `README.md`
3. **Run automated tests first**: `node --test server.test.mjs`.
4. **Start the plugin and register it**:
   ```bash
   node server.mjs &
   very-happy plugin add ./vh-plugin.json
   ```
   `plugin add` prints the web approval URL and posts an approval card in **Needs you**. Remember: **an agent can register a plugin, but only the signed-in human owner can approve it.**
5. **Verify after approval**:
   ```bash
   very-happy plugin doctor <id>
   very-happy plugin show <id>
   ```

## Quick one-shot CLI helpers (no HTTP server required for simple alerts)

Once a lightweight `decisions`-only manifest (no `panels` needed) is approved—or any manifest with `sidebar` + `panel` for badges—shell scripts or cron jobs can also push badges and decision cards directly via the CLI:

```bash
very-happy plugin badge <id> 3 --tone attention --label "3 alerts"
very-happy plugin decision <id> post --key deploy-42 --title "Approve deploy?" --option approve=Approve --option reject=Reject
very-happy plugin decision <id> close --key deploy-42 --outcome done
```

## References

- `references/verify.mjs`: normative zero-dependency HMAC verifier & replay dedupe (copy directly into your plugin).
- `references/protocol-cheatsheet.md`: exact `/plugin/v1/*` endpoints, field limits, error codes, and `postMessage` panel bridge.
- Official examples in this repository: `examples/plugins/hello-board`, `examples/plugins/github-pr-watch`, `examples/plugins/gpu-job-monitor`, and `examples/plugins/deploy-approval-gate`.
