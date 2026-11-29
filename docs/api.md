# API

This document covers the HTTP API surface and authentication flows. For WebSocket updates and event payloads, see `protocol.md`. For encryption boundaries and encoding details, see `encryption.md`.

## Method conventions
- **GET** is used for reads.
- **POST** is used for mutations or actions, even when the operation doesn't map cleanly to a single entity.
- **DELETE** is used when intent is unambiguous (e.g., removing a token or deleting a session/artifact).

We intentionally avoid the full REST verb palette because many operations span multiple entities or have non-CRUD semantics.

## Authentication
Most endpoints require `Authorization: Bearer <token>`.

Auth flows:
- `POST /v1/auth`
  - Body: `{ publicKey, challenge, signature, inviteCode? }` (base64 strings except invite code)
  - Verifies signature using the provided public key.
  - Finds or creates an account by public key and returns `{ success, token }`; new Accounts obey signup mode/capacity.

- Authentication rate limits (`/v1/auth/*`, `/v1/account/login*`, signup, identity links, OIDC, migration handoff)
  - A `429` body is `{ error: 'too_many_requests', retryAfter? }`, with `retryAfter` in seconds until the longest blocking limit resets, mirrored in the `Retry-After` header. A capacity refusal with no time-bound limit omits both.
  - Email codes: per address 3 per 10 minutes and 10 per day; per IP and global caps also apply.

- `GET /v1/auth/config`
  - Public Web auth configuration: Google client ID (when enabled), signup mode, and current Account capacity.

- `POST /v1/account/credentials` (requires Bearer auth)
  - Attaches/replaces a normalized username and scrypt password on the current Account and returns a revocable Web login token.

- `POST /v1/account/login`
  - Password login. Returns `{ token, secret, expiresAt }`.

- `POST /v1/auth/google/challenge`
  - Requires a browser `Origin` listed in `GOOGLE_ALLOWED_ORIGINS` and returns `{ nonce, expiresAt }`.
  - The nonce expires after five minutes, is stored only as a SHA-256 digest, and can be consumed once.

- `POST /v1/account/login/google`
  - Body: `{ credential, nonce, inviteCode? }`, where `credential` is a Google Identity Services ID token initialized with that nonce.
  - Requires an allowed browser `Origin`; verifies the Google signature/claims and nonce, then atomically consumes the challenge.
  - An unknown Google subject creates an Account subject to signup mode/capacity.

- `GET /v1/account/identities` (requires Bearer auth)
  - Reports whether Email, Google, and password login methods belong to the current Account.

- `POST /v1/account/identities/email` (requires Bearer auth)
  - Body: `{ email, challengeId, code, secret }`.
  - Requires a login session created within the last 10 minutes and a `secret` that derives the current Account public key. The OTP and insert commit in one transaction.
  - Returns 400 invalid secret, 401 invalid/consumed code, 403 reauthentication required, 409 identity conflict, 429 rate limit, or 501 provider unavailable.

- `POST /v1/account/identities/google` (requires Bearer auth)
  - Body: `{ credential, nonce, secret }`; the browser `Origin` must be in `GOOGLE_ALLOWED_ORIGINS`.
  - Requires a login session created within the last 10 minutes, account-key proof, a verified Google ID token bound to `nonce`, and an unconsumed five-minute challenge. Nonce consumption and insert commit in one transaction.
  - Never merges or moves identities by matching an Email address.
  - Returns 400 invalid secret, 401 invalid token/nonce, 403 reauthentication or Origin rejection, 409 identity conflict, 429 rate limit, or 501 provider unavailable.

- `POST /v1/account/logout` (requires Bearer auth)
  - Revokes the current Web login session. Legacy CLI/daemon tokens remain compatible and are not session-managed.

- `POST /v1/auth/request`
  - Body: `{ publicKey, supportsV2? }`
  - Creates or returns a terminal auth request.
  - Response: `{ state: "requested" }` or `{ state: "authorized", token, response }`.

- `GET /v1/auth/request/status?publicKey=...`
  - Response: `{ status: "not_found" | "pending" | "authorized", supportsV2 }`.

- `POST /v1/auth/response`
  - Body: `{ response, publicKey }` (requires Bearer auth)
  - Approves a terminal auth request.

- `POST /v1/auth/account/request`
  - Body: `{ publicKey }`
  - Similar to terminal auth, but for account linking.

- `POST /v1/auth/account/response`
  - Body: `{ response, publicKey }` (requires Bearer auth)

## Endpoint catalog
### Sessions
- `GET /v1/sessions`
- `GET /v2/sessions/active?limit=...`
- `GET /v2/sessions?cursor=cursor_v1_<id>&limit=...&changedSince=...`
- `POST /v1/sessions` (create or load by `tag`)
- `GET /v1/sessions/:sessionId/messages`
- `DELETE /v1/sessions/:sessionId`

### Machines
- `POST /v1/machines` (create or load by id)
- `GET /v1/machines`
- `GET /v1/machines/:id`

### Artifacts (v1)
- `GET /v1/artifacts`
- `GET /v1/artifacts/:id`
- `POST /v1/artifacts`
- `POST /v1/artifacts/:id` (versioned update)
- `DELETE /v1/artifacts/:id`

### Artifacts v2

Agent-published pages ([user guide](artifacts.md)). Separate from `/v1/artifacts`, which is unchanged. Schemas, error codes and constants are exported by `@slopus/happy-wire` (`packages/happy-wire/src/agentArtifacts.ts`). Binary fields are standard base64; times are millisecond timestamps.

Routes marked **human** use `humanOnly`: a machine or session token gets 403 `{ "error": "owner_login_required" }`. Everything except `/v2/public/*` needs a login.

| Route | Human | Notes |
|---|---|---|
| `GET /v2/artifacts?sessionId=&limit=&cursor=` | | Summaries, newest first; `limit` 1–200 (default 50); `nextCursor` |
| `POST /v2/artifacts` | | Create `{ id, sessionId?, dataEncryptionKey, header, kind, sizeBytes, body }`; replaying the same id on the same account returns `created: false` |
| `GET /v2/artifacts/:id` | | Summary |
| `PATCH /v2/artifacts/:id` | | Rename: `{ header, expectedHeaderVersion }` |
| `DELETE /v2/artifacts/:id` | human | Deletes all versions and share links |
| `POST /v2/artifacts/:id/versions` | | New version: `{ expectedVersion, sessionId?, kind, sizeBytes, body, header?, expectedHeaderVersion? }`; response lists `prunedVersions` (only the newest 20 are kept) |
| `GET /v2/artifacts/:id/versions` | | Kept versions, newest first, without body |
| `GET /v2/artifacts/:id/versions/:version` | | One version with body |
| `POST /v2/artifacts/:id/share-links` | human | `{ pinnedVersion?: number \| null, expiresInDays?: 1 \| 7 \| 30 \| null }` (default: latest, 30 days); returns `{ link, secret, path }`, the secret only once |
| `GET /v2/artifacts/:id/share-links` | human | This artifact's links, including revoked and expired |
| `DELETE /v2/artifacts/:id/share-links/:linkId` | human | Revoke |
| `GET /v2/artifact-share-links` | human | All active links of the account |
| `GET /v2/public/artifact-links/:linkId` | anonymous | Header `x-share-secret`; the server decrypts and returns `{ title, kind, version, sizeBytes, encoding, mime, content, sharedBy, updatedAt }`; IP rate limited |
| `GET /v2/public/artifact-links/:linkId/status` | anonymous | Header `x-share-secret`; `{ ok: true, version }`, polled every 10 s by open pages |

Error body: `{ error, currentVersion?, currentHeaderVersion? }`.

| Code | HTTP | Meaning |
|---|---|---|
| `agent_artifact_invalid` | 400 | Bad request body, kind does not match body, decoded size too large |
| `agent_artifact_not_found` | 404 | No such artifact on this account |
| `agent_artifact_version_not_found` | 404 | Version missing or pruned |
| `agent_artifact_id_conflict` | 409 | The id belongs to another account |
| `agent_artifact_version_mismatch` | 409 | Stale `expectedVersion`; carries `currentVersion` |
| `agent_artifact_header_version_mismatch` | 409 | Stale `expectedHeaderVersion`; carries `currentHeaderVersion` |
| `agent_artifact_share_link_limit` | 409 | Already 5 active links |
| `agent_artifact_too_large` | 413 | Body bundle over 8 MB |
| `agent_artifact_bytes_quota_exceeded` | 413 | Account storage quota (256 MB) |
| `agent_artifact_count_quota_exceeded` | 429 | Account artifact count (1,000) |
| `agent_artifact_rate_quota_exceeded` | 429 | More than 120 writes a minute |
| `agent_artifact_share_link_not_found` | 404 | Unknown link, wrong or missing secret, or the artifact was deleted |
| `agent_artifact_share_link_gone` | 410 | Revoked, expired, pinned version pruned, or the server cannot decrypt it |
| `owner_login_required` | 403 | Machine or session token on a human route |

Changes reach clients on the existing `update` channel as `agent-artifact` (created, new version, renamed), `agent-artifact-delete` and `agent-artifact-share-link`. There are no new client→server socket events.

### Access keys
- `GET /v1/access-keys/:sessionId/:machineId`
- `POST /v1/access-keys/:sessionId/:machineId`
- `PUT /v1/access-keys/:sessionId/:machineId`

### Key-value store
- `GET /v1/kv/:key`
- `GET /v1/kv?prefix=...&limit=...`
- `POST /v1/kv/bulk`
- `POST /v1/kv` (batch mutate)

### Account and usage
- `GET /v1/account/profile`
- `GET /v1/account/settings`
- `POST /v1/account/settings`
- `POST /v1/usage/query`

### Push tokens
- `POST /v1/push-tokens`
- `DELETE /v1/push-tokens/:token`
- `GET /v1/push-tokens`

### Connect (GitHub + vendor tokens)
- `GET /v1/connect/github/params`
- `GET /v1/connect/github/callback`
- `POST /v1/connect/github/webhook`
- `DELETE /v1/connect/github`
- `POST /v1/connect/:vendor/register` (`vendor` in `openai | anthropic | gemini`)
- `GET /v1/connect/:vendor/token`
- `DELETE /v1/connect/:vendor`
- `GET /v1/connect/tokens`

### Users, friends, feed
- `GET /v1/user/:id`
- `GET /v1/user/search?query=...`
- `POST /v1/friends/add`
- `POST /v1/friends/remove`
- `GET /v1/friends`
- `GET /v1/feed`

### Version and voice
- `POST /v1/version`
- `POST /v1/voice/token`

### Dev-only
- `POST /logs-combined-from-cli-and-mobile-for-simple-ai-debugging` (only if enabled)

## Implementation references
- API routes: `packages/happy-server/sources/app/api/routes`
- Artifacts v2: `packages/happy-server/sources/app/api/routes/agentArtifactRoutes.ts`, `agentArtifactPublicRoutes.ts`, `packages/happy-server/sources/app/agentArtifacts/`
- Auth module: `packages/happy-server/sources/app/auth/auth.ts`
