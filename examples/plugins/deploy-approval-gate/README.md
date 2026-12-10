# Deploy Approval Gate: official Very Happy plugin

A zero-dependency Node 20+ human-in-the-loop approval gate (`vh-plugin/v1`) for release scripts, CI pipelines, and autonomous agents. A script submits an approval request and blocks until the account owner taps **Approve** or **Reject** on mobile or desktop in Very Happy.

| Extension point | What it does |
| --- | --- |
| **Sidebar badge** | Live count of pending approval requests (`tone: "attention"`). |
| **Decision cards** | Pushes an immediate **Needs you** card (`Approve` / `Reject`) with environment, risk level, actor, and summary. |
| **Full-page panel** | Mobile-first pending queue and chronological audit ledger of every approval, rejection, and expiry. |

## Security model

- **Two distinct authenticated paths**:
  1. Very Happy owner callbacks (`/vh/callback`), panel reads (`GET /api/requests`), and panel decisions (`POST /api/requests/:id/decide`) are verified with `X-VH-Signature` (`verifyEvent` / `verifyRequest`).
  2. Local scripts calling `POST /api/requests` and polling `GET /api/requests/:id` authenticate with a separate `Bearer` token (`GATE_CALLER_TOKEN` or an auto-generated `0600` file at `~/.happy/plugin-data/deploy-approval-gate/caller.token`, stored outside the daemon-managed `~/.happy/plugins/` directory). Unauthenticated loopback requests are rejected with `401`.

## Quick start

1. Start the approval gate:
   ```bash
   node server.mjs
   ```
2. Register and approve it in Very Happy:
   ```bash
   very-happy plugin add ./vh-plugin.json
   ```
3. Gate any release script from another terminal (exit `0` = approved, `2` = rejected, `3` = expired):
   ```bash
   node request-approval.mjs \
     --title "Deploy API v2.4 to production" \
     --env production \
     --risk high \
     --summary "Zero migrations; green rollback slot ready."
   ```

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `GATE_PORT` | `4313` | Must match `upstream` and `callback.url` in `vh-plugin.json`. |
| `GATE_CALLER_TOKEN` | auto-generated file | Explicit shared Bearer token for `/api/requests` caller scripts. |
| `GATE_CALLER_TOKEN_FILE` | `~/.happy/plugin-data/deploy-approval-gate/caller.token` | `0600` token file used when `GATE_CALLER_TOKEN` is unset. |
| `GATE_AUDIT_LOG` | unset | Optional JSONL file path to append every submitted and decided record (symlinks refused, mode `0600`). |
| `GATE_INSECURE_LOCAL` | unset | `1` = allow unsigned panel reads/decisions when previewing directly on `http://127.0.0.1:4313`. |

## Test

```bash
node --test server.test.mjs
```
