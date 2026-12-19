# Configuration

Very Happy is configured with server environment variables and per-machine CLI
state. Never commit production values.

## Server essentials

| Variable | Meaning | Safe starting point |
|---|---|---|
| `HANDY_MASTER_SECRET` | Root secret for tokens and server-side account-secret encryption | Generate a high-entropy value; back it up separately |
| `SIGNUP_MODE` | `open`, `invite`, or `closed` | `closed` until the instance is verified |
| `SIGNUP_MAX_ACCOUNTS` | Global account cap; `0`/unset is unlimited | Set an explicit small value for public service |
| `SIGNUP_INVITE_CODES` | Comma-separated codes for invite mode | Store outside Git |
| `LOGIN_SESSION_TTL_DAYS` | Email/Google/password Web login lifetime, 1–365 | `30` |
| `MAX_LOGIN_SESSIONS_PER_ACCOUNT` | Active Email/Google/password Web sessions retained per account; oldest active session is evicted before a new login | `20` |
| `MAX_CREDENTIAL_CHANGES_PER_ACCOUNT_PER_MINUTE` | Shared database-backed password/username change rate; `0` disables only for a trusted private relay | `5` |
| `TRUST_PROXY` | Trusted proxy IP/CIDR allowlist (`loopback`/`linklocal`/`uniquelocal` allowed; hop counts are rejected at startup since Fastify 5.12 fails them closed) | Exact topology; never unrestricted trust. Only a peer matching it may supply `X-Real-Client-IP` (the edge-resolved client IP, B-491) |
| `PORT` | HTTP/WebSocket port | `3005` |
| `CSP_MODE` | B-825: Content-Security-Policy of the bundled Web app. `enforce` sends the enforced policy (scripts only from this origin + SHA-256 of the exact inline scripts sent, no `unsafe-inline`/`unsafe-eval`) plus a stricter Report-Only stage (connect-src limited to known origins); `report-only` sends the enforced policy as Report-Only (blocks nothing); `off` sends none. Violations go to `POST /v1/csp-report` (counter `csp_violations_total` labelled with URL-free classes — blocked `scheme`, `host` loopback/private/public, `port` default/custom, `source` self/extension/inline/other — and the same classes in a sanitized log line). The Report-Only connect-src includes the `HAPPY_RELAYS_JSON` relays; img-src/media-src also allow loopback `http://localhost:*` / `http://127.0.0.1:*` (B-832) | `enforce`; switch to `report-only` only to stop blocking while a reported break is fixed |
| `METRICS_ENABLED` / `METRICS_HOST` / `METRICS_PORT` | Prometheus endpoint | Disabled by default; enable explicitly on `127.0.0.1:9090` |
| `AUTH_ALLOW_LEGACY_PAIRING` | Temporarily accept pairing without a one-time claim secret | Unset/`false`; enable only during the documented CLI rollout |
| `AUTH_PAIRING_TTL_MINUTES` | Pairing request lifetime, bounded to 1–60 minutes | `10` |
| `VH_LATEST_MODELS_FILE` | B-844: JSON file replacing the bundled "follow latest" model table (`packages/happy-wire/src/latestModels.json` shape) served at `GET /v1/models/latest`. Re-read when its mtime changes (checked at most every 30 s), so a new flagship needs no release or restart; an unreadable/invalid file serves the bundled table and logs a warning. Web caches the answer per device; `very-happy spawn` reads it with a 2 s timeout | Unset (bundled table); set only to roll a new flagship before the next release, after a real `codex exec -m` / Claude session ran it |
| `CLI_RECOMMENDED_VERSION` | Pin the exact `very-happy-cli` version advertised to daemons | The last fully approved release, or unset |
| `CLI_AUTO_UPDATE_VERSION` | What a machine may install **by itself**: at once when no agent turn or background task is in flight (B-466), otherwise after the daemon's busy grace (default 15 min, `HAPPY_CLI_UPDATE_BUSY_GRACE_MS` on the daemon) through a staged install that never leaves the live tree incomplete, with no turn interrupted (B-817). `latest` follows the promoted npm `latest` dist-tag through the same registry lookup as the recommendation (B-503); an exact version is a pin/brake; unset means no machine auto-installs anything | `latest` (requires `CLI_VERSION_REGISTRY_LOOKUP=true`); pin an exact version only to hold or roll back |
| `CLI_MINIMUM_VERSION` | Optional exact version below which Web/CLI show a required-update warning | Unset until an actual compatibility/security floor exists |
| `CLI_VERSION_REGISTRY_LOOKUP` | Allow the relay to discover `very-happy-cli/latest` when no recommended version is pinned | `true` since B-348 — `latest` is now promoted only after the 3-OS smoke matrix passes, so following it is the reviewed default. Set `CLI_RECOMMENDED_VERSION` to override it (that pin always wins) |
| `CLI_VERSION_REGISTRY_URL` | B-718: where the relay reads `latest` (a private npm mirror, or a local promote rehearsal) | unset — `https://registry.npmjs.org/very-happy-cli/latest`; http(s) only, validated at startup |
| `MAX_PENDING_AUTH_PAIRINGS` | Global unclaimed Terminal + Account pairing rows retained inside the TTL window | `1000` |
| `MAX_PENDING_GOOGLE_LOGIN_CHALLENGES` | Global outstanding Google nonce rows retained inside their five-minute TTL | `10000` |
| `ALLOW_LEGACY_KEY_SIGNUP` | Accept the legacy unauthenticated account-key signup route | Unset/`false` on public relays |
| `MAX_MACHINES_PER_ACCOUNT` | Hard machine count, serialized in the database | `20` |
| `MAX_SESSIONS_PER_ACCOUNT` | Hard session count, serialized in the database | `500` |
| `MAX_SESSION_STATE_WRITE_UNITS_PER_ACCOUNT_PER_MINUTE` | Shared session metadata/state write budget; one unit per started 64 KiB, minimum one per write | `600` |
| `MAX_SESSION_STATE_BYTES_PER_ACCOUNT` | Stored session metadata plus agent-state bytes | `268435456` |
| `MAX_MACHINE_STATE_WRITE_UNITS_PER_ACCOUNT_PER_MINUTE` | Shared machine metadata/state write budget; one unit per started 64 KiB, minimum one per write | `240` |
| `MAX_MACHINE_STATE_BYTES_PER_ACCOUNT` | Stored machine metadata plus daemon-state bytes | `16777216` |
| `MAX_ACCOUNT_SETTINGS_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared synchronized-account-settings write rate; values are capped at 256 KiB UTF-8 | `60` |
| `MAX_MESSAGES_PER_ACCOUNT_PER_MINUTE` | Shared database-backed message ingress rate | `600` |
| `MAX_MESSAGES_PER_ACCOUNT` | Stored message count per account | `100000` |
| `MAX_MESSAGE_BYTES_PER_ACCOUNT` | Stored encrypted message bytes per account | `536870912` |
| `HTTP_SESSION_MESSAGES_BODY_LIMIT_BYTES` | Request body limit of `POST /v3/sessions/:id/messages` only (B-942). Above the server-wide 1 MiB so an older wrapper's fixed 50-message batch is still read; a message over the 1 MiB per-message limit is skipped for a session wrapper (the rest of its batch is stored, so its outbox moves on; the skip is logged, counted on `Session.oversizeSkipped` and shown in the session as "N records were too large to sync") and refused with 413 `message_too_large` for any other client. `0` = no limit | `16777216` |
| `MAX_ATTACHMENT_BYTES_PER_ACCOUNT` | Reserved attachment storage per account | `104857600` |
| `MAX_UPLOADED_FILES_PER_ACCOUNT` | Uploaded-file rows per account, including attachment reservations and avatars | `2000` |
| `ATTACHMENT_RESERVATION_TTL_MINUTES` | Reclaim uncompleted attachment reservations and their objects after this age; `0` disables cleanup | `60` |
| `MAX_ACCESS_KEY_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared encrypted access-key create/update rate | `120` |
| `MAX_ACCESS_KEYS_PER_ACCOUNT` | Stored session/machine access-key rows per account | `2000` |
| `MAX_ACCESS_KEY_BYTES_PER_ACCOUNT` | Stored base64 access-key envelope bytes per account | `8388608` |
| `MAX_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared artifact create/update rate | `120` |
| `MAX_ARTIFACTS_PER_ACCOUNT` | Stored artifact count per account | `1000` |
| `MAX_ARTIFACT_BYTES_PER_ACCOUNT` | Stored artifact header, body, and data-key bytes per account | `268435456` |
| `MAX_KV_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared KV mutation rate, charged per mutation in a batch | `240` |
| `MAX_KV_ENTRIES_PER_ACCOUNT` | Stored KV rows per account, including tombstones | `5000` |
| `MAX_KV_BYTES_PER_ACCOUNT` | Stored KV key and encrypted-value bytes per account | `33554432` |
| `MAX_PUSH_TOKEN_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared push-token/webhook configuration write rate | `60` |
| `MAX_PUSH_TOKENS_PER_ACCOUNT` | Stored device, web-push, and webhook token rows per account | `25` |
| `MAX_USAGE_REPORT_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared usage-report write rate | `600` |
| `MAX_USAGE_REPORTS_PER_ACCOUNT` | Unique usage-report keys per account | `5000` |
| `MAX_FEED_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared feed append/update rate | `120` |
| `MAX_FEED_ITEMS_PER_ACCOUNT` | Stored feed rows per account | `10000` |
| `MAX_FEED_BYTES_PER_ACCOUNT` | Stored feed JSON and repeat-key bytes per account | `67108864` |
| `MAX_RELATIONSHIP_WRITES_PER_ACCOUNT_PER_MINUTE` | Shared friend add/remove mutation rate | `60` |
| `MAX_RELATIONSHIPS_PER_ACCOUNT` | Outbound relationship rows per account | `2000` |
| `SOCKET_MAX_CONNECTIONS_PER_ACCOUNT` | Best-effort connection cap per server process; count includes browsers, machines, and every live agent/session socket; `0` disables | `128` |
| `SOCKET_MAX_PAYLOAD_BYTES` | Maximum Socket.IO payload | `1048576` |
| `TERMINAL_RELAY_BYTES_PER_SECOND` / `TERMINAL_RELAY_BURST_BYTES` | Per-account terminal relay byte token bucket, per process | `2097152` / `8388608` |
| `TERMINAL_RELAY_EVENTS_PER_SECOND` / `TERMINAL_RELAY_BURST_EVENTS` | Per-account terminal relay event token bucket, per process | `200` / `400` |
| `RPC_MAX_PAYLOAD_BYTES` | Maximum RPC call payload | `262144` |
| `RPC_MAX_CALLS_PER_MINUTE` | Per-socket RPC token bucket: burst and sustained calls per minute; `0` disables (T-014) | `120` |
| `RPC_MAX_REGISTERED_METHODS_PER_SOCKET` | Unique RPC rooms a machine socket may register; `0` disables | `256` |
| `RPC_RELAY_BYTES_PER_SECOND` / `RPC_RELAY_BURST_BYTES` | Shared per-account RPC byte token bucket, per process | `2097152` / `20971520` |
| `RPC_RELAY_EVENTS_PER_SECOND` / `RPC_RELAY_BURST_EVENTS` | Shared per-account RPC event token bucket, per process (central server and each relay hold their own instance) | `5` / `300` |
| `VOICE_EXTRA_LIMIT_ACCOUNT_IDS` | Optional comma-separated account IDs that receive the legacy extra voice allowance | Unset/empty; configure only for an operator-managed migration |
| `VH_AGENT_TEAMS_ENABLED` / `VH_AUTOMATIONS_ENABLED` | Server-wide switches for Agent Teams / Automations. `true` opens the feature to every account; there is no per-account allowlist (B-502 removed `*_ACCOUNT_IDS`; a leftover value is ignored) | `false` until the daemons are current |
| `VH_PROJECTS_ENABLED` | Server-wide switch for [Projects](projects.md). `false` answers the project API with 404 `projects_disabled` (the same shape as an older server), and the Web falls back to folder grouping | On (unset); set `false` only as a kill switch |
| `VH_OWNER_BOARD_ENABLED` | Server-wide switch for the briefing board (汇报板, B-766, [spec](../specs/2026-10-owner-briefing.md)): `/v1/attention-items`, root-task submits as「待你验收」items, at-most-once item pushes. Unset answers 404 `owner_board_disabled` (the same shape as an older server) and the hooks do nothing. `VH_ATTENTION_MAX_ACTIVE` caps open items per account (default 500) | `false` (unset); set `true` on the owner's deployment (veryhappy.dev since 2026-10-23) |
| `OWNER_GUARD_MODE` | B-927a: owner-only actions need a signed-in person, not a machine token (CLI/daemon). `enforce` (default): a machine token gets `403 owner_login_required` on `POST /v1/teams/:id/actions` (everything except the daemon's claim/complete/fail-operation, session-event, message-delivered, `join`, `archive` that keeps the Lead, and tightening the team mode to `default`), `POST /v1/teams` with `launch`, `POST /v1/teams/:id/project`, creating/updating/accepting terminal, session, link and project shares, `PUT /v1/projects/:id/instructions`, `POST /v1/projects` with non-empty `instructions`, and a machine `join` that names a `botId` (root or member seat) from any session other than the one the seat is bound to (an unbound seat included). Lead/member `team_*` tools use `/agent` with their own team token and are untouched. `observe` only logs (`module: owner-guard`, `kind`, `operation`, account reference; no token or body value); `off` is the old behaviour. Read per request; rollback = set `off`/`observe` and restart | `enforce` |
| `OWNER_GUARD_PROJECT_PERMS` | B-927a: the same guard for loosening a project (`defaults.permissionMode` other than `default`/`plan`/`read-only`, or changing `folders`, via `PATCH`/`POST /v1/projects`). `observe` (default) logs only; `enforce` refuses a machine token. Also applies to `POST /v1/projects` with `folders`. An unrecognised value is treated as `enforce` (with a warning), not `observe`. Never stricter than `OWNER_GUARD_MODE` (`observe`/`off` there win) | `observe` |
| `VH_ISSUES_ENABLED` | Switch for Issues on every account (B-871/B-872, [spec](../specs/2026-11-issues.md)): `/v1/issues*` (issues, comments, runs, daemon dispatch, Todos import) and the `issue` / `issue-comment` / `issue-run` updates. Anything but `true` leaves Issues on only for the accounts in `VH_ISSUES_ACCOUNTS`; for every other account each route answers 404 `issues_disabled` before validation (and before auth when no account is listed — the same shape as an older server) and the hooks (session archive → run ended, review settle) do nothing, so Todos, /board, the sidebar and ⌘K stay as before. Read per request, but env only reaches a container on start: flipping it is a `rollout=switch` deploy. Issue「需要我决策」items also need `VH_OWNER_BOARD_ENABLED=true` | `false` (unset); the Lead turns it on after QA |
| `VH_ISSUES_ACCOUNTS` | B-888 per-account rollout of Issues while `VH_ISSUES_ENABLED` is not `true`: comma-separated accountIds (spaces, blank and duplicate entries ignored) that get Issues; every other account keeps the old Todos / KV behaviour, its daemon worker backs off on the 404. Clients decide only from their own account's 404/200, so nothing else changes. Read per request like `VH_ISSUES_ENABLED`; the list is never logged | unset (no account) |
| `VH_PLUGINS_ENABLED` / `VH_PLUGINS_ENABLED_ACCOUNTS` | [Web plugins](plugins.md#self-hosting) for every account (`1` or `true`) / for the listed account ids only. Decision cards also need `VH_OWNER_BOARD_ENABLED=true` | Unset (off) |
| `VH_PLUGIN_HOST` | Parent host of the plugin panel origins (e.g. `p.example.com`; wildcard DNS and TLS for `*.p.example.com`). Also `VH_PLUGIN_HOST_SCHEME` (`http`, local development only) and `VH_PLUGIN_WEB_ORIGINS` | Unset (no panels) |
| `VH_PLUGINS_DISABLED` / `VH_PLUGIN_DENYLIST` | Operator kill switch: every plugin / the listed plugin ids or manifest sha256 hashes | Unset |
| `VH_FEEDBACK_ADMIN_ACCOUNT_IDS` | Who can read in-app feedback (B-836, [spec](../specs/2026-10-feedback.md)): comma- or space-separated account ids. Those accounts see **Settings → Send feedback → Feedback received** and get a Web Push for new feedback (at most one per 5 minutes, the rest counted into the next). Everyone can send feedback; with the variable unset nobody can read it and `/v1/feedback/admin*` answers 404. Feedback rows live only in this server's database — nothing is sent to veryhappy.dev or any other service. Limits: `MAX_FEEDBACK_PER_ACCOUNT_PER_HOUR` (default 5) and `MAX_FEEDBACK_PER_ACCOUNT_PER_DAY` (default 20); a resend of the same text within 10 minutes is free. Find an account id with `SELECT id, username FROM "Account"` | unset (nobody); set the owner's account id on the owner's deployment |
| `VH_INSTANCE_CONFIG_FILE` | Path to the operator's [instance config file](#instance-config-file-b-980) (JSON, re-read within 10 s of a change, `${NAME}` values expand from the server environment). It switches model-answer feedback, model-request tagging and related operator features; unset = all of them off | unset |
| `MAX_AUTOMATIONS_PER_ACCOUNT` | Automations one account may hold, active and paused together; a create beyond it fails with 429 `automation_count_quota_exceeded` | `100`; `0` disables the cap |

`SIGNUP_CLOSED` remains a legacy fallback only. Prefer explicit `SIGNUP_MODE`.

The public `GET /v1/version/cli` response contains only validated semantic
versions and never contains an install command. Registry discovery is off by
default; when explicitly enabled it is cached by the relay, and failures are
fail-open without affecting normal API traffic. Daemons check this policy on
startup and every hour, then publish it inside their encrypted machine state.
**Since B-718** a relay that follows the promoted `latest` also pushes
`cli-update-policy` to connected daemons when that target changes; each daemon
re-reads `/v1/version/cli` 90–150 s later (once more after 5 minutes if a cache
still served the old answer), so an idle machine installs a promoted release
within minutes instead of up to an hour. The push is only a hint — the install
target still comes from the REST policy and all gates below apply. The hourly
check remains the fallback for older relays and daemons that were offline.
**Since B-876** a daemon that missed the push (asleep, offline) does not wait
for that hourly check either: it re-reads the policy as soon as its machine
socket reconnects, when its heartbeat notices the machine just woke from sleep
(including a DarkWake that never dropped the socket), and whenever the policy
it holds is older than 65 minutes (which used to only report `policy_stale`).
These re-reads are paced to one per 5 minutes after a successful one (a request
inside the window runs once at its end). A re-read that gets no fresh policy
(the request failed, or the server's own registry check keeps failing so its
`checkedAt` stays old) is retried after 30 s, then 1, 2, 4 … minutes, capped at
30 minutes and reset by the next success (B-876c); a reconnect or a wake may
skip that wait once per 5 minutes. Only the first failure and each step up log
a warning. While an update needs manual recovery nothing is retried on a timer.
A daemon that another daemon has replaced (its `daemon.state.json` names
another pid) re-reads nothing, installs nothing and exits on whichever of these
paths notices first (B-876b).
`CLI_VERSION_REGISTRY_URL` (default `https://registry.npmjs.org/very-happy-cli/latest`)
points the lookup at a private mirror.

**Which of the two to use (B-348).** `recommendedVersion` is the banner;
`autoUpdateVersion` is what B-327's auto-update installs on a machine with no
turn in flight, so whatever feeds it is the fleet's blast radius.

- `CLI_VERSION_REGISTRY_LOOKUP=true` follows npm's `latest` dist-tag. This is
  safe **because `publish.yml` publishes under `next` and only promotes `latest`
  after the cross-platform smoke matrix for that exact commit goes green** — so
  `latest` means "3 OSes installed and ran it", not "npm accepted a tarball".
  Before that promotion job existed, following the dist-tag meant taking an
  unverified publish, which is precisely what `decideAutoUpdate`'s "silence is
  not permission to take whatever npm currently calls latest" refuses to do.
- `CLI_RECOMMENDED_VERSION` pins an exact version and **overrides the lookup**.
  It is the brake: set it to hold the fleet at a known-good release (or to roll
  the recommendation back) without touching npm.

`CLI_AUTO_UPDATE_VERSION` answers a different question and is therefore a
different variable (B-351): recommending a release costs a banner, installing
it unattended on every idle machine does not undo itself. **Since B-503
(Owner, 2026-09-25) the default is `latest`**: the server resolves it from the
same registry lookup as the recommendation, and npm's `latest` only moves when
`publish.yml`'s `promote` job has seen all six Linux/macOS/Windows × Node 20/24
smoke jobs for that exact tag succeed. The human decision therefore lives in
the release itself (tag → smoke → promote), not in a second env edit per
release. `/v1/version/cli` reports `autoUpdatePolicy: "latest" | "pinned" |
"off"` next to the resolved `autoUpdateVersion` so an operator can see which
mode is live.

What `latest` never does: it never installs `next` or an unpromoted publish;
while the registry is unreachable and nothing is cached it reports `null`
(nothing installs) rather than guessing; and it never exceeds an explicit
`CLI_RECOMMENDED_VERSION` hold — pinning the recommendation caps the automatic
install too, so the brake stops installs, not only banners. To roll the fleet's
automatic install back, or hold it, set `CLI_AUTO_UPDATE_VERSION` to the exact
version (an older pin does not downgrade machines already ahead of it; it stops
them advancing) and deploy with `rollout=switch`; unset it to stop unattended
installs entirely. `scripts/release/advance-auto-update.sh <X.Y.Z|latest>`
performs that env edit with a backup and verifies the relay.

A user may explicitly request the freshly recommended exact version for one
machine from the pending-rollout banner (B-442, CLI 0.2.133+). This does not
change `CLI_AUTO_UPDATE_VERSION` or the machine's automatic-update preference.
It still waits for idle and uses the same installer fence. Older machines show
the fixed-version terminal command. See [update recovery](../specs/2026-09-cli-update-recovery.md).

After an update, sessions still running the old CLI are restarted in place
automatically once idle (B-852, machine setting `autoRestartSessions`, default
on; `HAPPY_AUTO_RESTART_QUIET_MS` shortens the 10-minute quiet window for
tests). See [auto-restart](../specs/2026-10-auto-restart-stale-wrappers.md).
Old sessions that cannot be restarted automatically are listed on the machine
page (「旧版会话」) with one button to restart the idle ones (B-894).
A session the daemon can restart but never prove idle by check-in (team leads,
automations, pre-B-852 wrappers: `manual` / `no-report`, `no-check-in`) also
gets one card in Needs you, pushed once (B-911): 「本轮结束后重启」 queues the
restart until its turn is over and it is idle (`restart-session` with
`whenIdle`; history, model and effort kept). Agents can queue the same for their
own session with the `request_idle_restart` tool (at most 3 per 24 h, none
within 10 minutes of the last restart). `very-happy daemon list` shows queued
ones; `HAPPY_IDLE_RESTART_QUIET_MS` / `_OBSERVE_MS` / `_CHECK_MS` shorten the
30 s quiet spell, the 90 s observation window and the 10 s check for tests.

`agentAutoUpdate` (machine setting, default off; the machine page's 「自动更新
agent」) lets the daemon update an outdated Codex CLI by itself while no Codex
turn runs (B-894; `HAPPY_AGENT_AUTO_UPDATE_TICK_MS` shortens the 5-minute
re-check for tests). Claude needs no setting: Web sessions use the SDK bundled
with the CLI.

## Instance config file (B-980)

One JSON file, named by `VH_INSTANCE_CONFIG_FILE`, holds what an operator
turns on for every account of this server. The server re-reads it within 10 s
of a change, so editing it needs no release or restart. Any string may contain
`${NAME}`: it is replaced by that server environment variable, which keeps
credentials out of the file (an unset variable is logged by name and becomes
empty). A section with a mistake is switched off and logged by key; the other
sections keep working. Spec: [model feedback](../specs/2026-11-model-feedback.md).

```json
{
  "admins": ["<account id>"],
  "modelRequestTagging": {
    "sessionHeader": "X-Example-Session-Id",
    "requestHeader": "X-Example-Request-Id",
    "hosts": ["gateway.example.com", "*.models.example.org"]
  },
  "modelFeedback": {
    "enabled": true,
    "scope": "tagged",
    "forward": {
      "url": "https://collector.example.com/v1/feedback",
      "headers": { "Authorization": "Bearer ${FEEDBACK_FORWARD_TOKEN}" }
    }
  }
}
```

- **`admins`**: account ids that may export model feedback (in addition to
  `VH_FEEDBACK_ADMIN_ACCOUNT_IDS`).
- **`modelRequestTagging`**: when a session's model endpoint (Claude: `ANTHROPIC_BASE_URL`; Codex: the `base_url` of its provider; DeepSeek Harness: `DEEPSEEK_BASE_URL`; pi: a provider's `baseUrl` in `models.json`; from a per-session account or the machine setup)
  is on one of `hosts` (exact name or `*.suffix`), the session's wrapper sends
  its model requests through a loopback forwarder that adds two headers:
  `sessionHeader` = the Very Happy session id, `requestHeader` = a new id per
  request. The ids sent during a turn go out with the turn's end, so feedback
  on that answer carries them. Bodies and credentials pass through untouched
  and are never logged. Needs CLI ≥ the release that ships B-980; the wrapper
  reads the config at session start (a running session keeps its setting until
  restarted) and caches the last good answer in `$HAPPY_HOME_DIR/instance-config.json`.
- **`modelFeedback`**: 👍/👎 under each turn's final answer in the Web. `scope`
  `tagged` (default) shows them only on turns whose requests were tagged, so
  every rating joins the gateway's request log; `all` shows them on every
  answer. Ratings are stored in this server's database (one per account ×
  session × turn; tapping again changes or removes it). With `forward`, each
  rating is also POSTed as `{"type":"model-feedback","record":{…}}` to `url`
  with the given headers; failures are retried with backoff (8 attempts) and
  never block the user; taking a rating back sends
  `{"type":"model-feedback-deleted","id":…}` the same way. A JSON mistake in
  the file keeps the last good config (logged); removing the file switches
  everything off. Admins export from **Settings → Send feedback → Model
  answer feedback**, or with a token:
  `curl -H "Authorization: Bearer <token>" "$SERVER/v1/model-feedback/export?format=jsonl&since=<ms>"`
  (`format` `jsonl` | `csv` | `json`; filters `since`, `until` in epoch ms,
  `model`, `rating`). Each record has `sessionId`, `turnId`, `requestIds`,
  `model`, `reportedModel`, `agent`, `accountProfile`, `rating`, `comment`,
  the rater's account and timestamps — never the text of the conversation.
  Rate limit: `MAX_MODEL_FEEDBACK_PER_ACCOUNT_PER_MINUTE` (default 30).

- **`globalModelChannels`**: model gateways offered to every account as ready-to-pick accounts; see [Global model channels](#global-model-channels-b-981).
- **`notices`**: notices shown in the Web app; see below.

### `notices` — global notices (B-982)

Notices every signed-in user, or only the listed accounts, sees as a small card
in the Web app (fetched on load, every 10 minutes and when the app comes back).

```json
{
  "notices": [
    {
      "id": "maint-2026-12-01",
      "title": "Maintenance on Dec 1",
      "body": "The server restarts at 02:00 UTC. Status: https://status.example.com",
      "level": "warning",
      "audience": "all",
      "startsAt": "2026-11-28T00:00:00Z",
      "endsAt": "2026-12-01T03:00:00Z",
      "dismissible": true
    },
    { "id": "beta-invite", "title": "You are in the beta", "audience": { "accounts": ["<account-id>", "<username>"] } }
  ]
}
```

| Field | Rule |
| --- | --- |
| `id` | Required, 1–64 of `A-Z a-z 0-9 . _ -`, unique. Dismissals are remembered per id, so use a new id for new content. |
| `title` / `body` | Title required (≤120). Body plain text (≤2000); `http(s)://` URLs become links. |
| `level` | `info` (default) or `warning` (warn-colored card). |
| `audience` | `"all"` (default) or `{ "accounts": [...] }` with account ids or usernames. |
| `startsAt` / `endsAt` | Optional ISO times; shown from `startsAt` until (not including) `endsAt`. |
| `dismissible` | Default `true`: 「知道了 / Got it」 hides it on every device of that account (synced setting `dismissedNoticeIds`, last 100 kept). `false`: it can only be closed until the next page load. |

At most 50 entries; an invalid entry is dropped with a warning naming its id,
the others still show. The app shows the newest open notice (latest `startsAt`;
undated ones after, later in the file first), one at a time. A server without
this feature answers 404 and the app shows nothing.

## Google login

Set `GOOGLE_CLIENT_ID` and `GOOGLE_ALLOWED_ORIGINS` together. Create your own Web
OAuth client and list exact HTTPS JavaScript origins. The GIS popup flow needs no
client secret or redirect URI. Loopback HTTP is allowed for local development;
non-loopback origins must use HTTPS.

## Passwordless email login

The Web prefers a six-digit email code when a provider is configured. Choose one
provider and verify the sender domain in that provider first:

```env
# Resend
AUTH_EMAIL_PROVIDER=resend
AUTH_EMAIL_FROM="Very Happy <login@example.com>"
RESEND_API_KEY=<deployment-secret>

# Or Cloudflare Email Service
# AUTH_EMAIL_PROVIDER=cloudflare
# AUTH_EMAIL_FROM="Very Happy <login@example.com>"
# CLOUDFLARE_EMAIL_ACCOUNT_ID=<account-id>
# CLOUDFLARE_EMAIL_API_TOKEN=<scoped-deployment-secret>
```

Cloudflare Email Sending is currently Beta. Sending to arbitrary recipients
requires Workers Paid (verified test destinations alone do not); use Resend when
you prefer a generally available provider without that Cloudflare plan dependency.

Optional controls are `AUTH_EMAIL_CODE_TTL_MINUTES` (default `10`, range 2–30),
`MAX_PENDING_EMAIL_LOGIN_CHALLENGES` (default `10000`), and the shared
`AUTH_EMAIL_GLOBAL_DAILY_SEND_LIMIT` / `AUTH_EMAIL_GLOBAL_MONTHLY_SEND_LIMIT`
(defaults `200` / `3000`). Codes are bound to
the normalized email and challenge, stored as HMACs, consumed once, and locked
after three wrong attempts. Sending and verification also use database-backed
email/IP/global rate limits: one address can request at most 3 codes per 10
minutes and 10 per day, alongside per-IP and the global caps above. Every
authentication `429` carries `retryAfter` (seconds, body) and a standard
`Retry-After` header for the longest blocking limit, and the Web sign-in forms
show that remaining time.

Existing password accounts are not matched or merged by address. After Email OTP
is enabled, sign in to the existing account, open **Settings → Account → Email
sign-in**, and verify the address there. Linking requires a login from the last
10 minutes, the current device's account key, and the emailed code. If the
address already belongs to another account—or this account already has another
email—the server returns a conflict and changes nothing. To add Google to an
existing account, use **Settings → Account → Google sign-in** while signed into
that account and choose the Google identity explicitly. This uses the same recent
login and account-key proof. Google identities are never linked merely because
Google's claim contains the same address.

After a real delivery-and-login smoke test, an operator may set
`AUTH_PASSWORD_LOGIN_DISABLED=true`. That setting rejects password signup,
login, and credential changes at the server and removes those controls from new
Web clients. Existing email/Google accounts, CLI pairing, machines, and sessions
remain valid. The server refuses to start if all interactive login methods would
be disabled or any password identity still lacks email/Google on that same
Account. Sending a code to the same-looking address does not merge identities;
verify the Owner's replacement login reaches the original account before
enabling this setting.

GitHub connect is enabled only when its client settings and an HTTPS
`PUBLIC_WEBAPP_URL` (or `HAPPY_WEB_URL`) are present. OAuth callbacks return to
that configured origin and never include the GitHub username in the URL.

## Storage and scale

- No `DATABASE_URL`: embedded PGlite.
- `DATABASE_URL`: external Postgres runtime connection.
- `DATABASE_MIGRATION_URL`: optional migration-only PostgreSQL connection. Use a direct connection or a verified session pool when runtime uses transaction pooling. Only the Prisma migration child receives this as `DATABASE_URL`; runtime and migration-only `PGOPTIONS` remain isolated. Explicit empty/invalid values fail startup; omitted values preserve direct-Postgres compatibility. Production blue-green deployment requires it.
- No `S3_HOST`: local files under `DATA_DIR`.
- A configured S3 endpoint moves objects to S3-compatible storage.
- `REDIS_URL`: multi-process event/socket coordination.

Machine/session reservations and the account state, message, upload, access-key,
artifact, feed, KV, push-token, and usage-report buckets are enforced through the database across
replicas. HTTP and Socket.IO writers share the same account lock and rate bucket;
batch message/KV requests are charged per item. Socket connection, terminal
relay, and RPC relay/call caps are additional per-process/per-socket backstops, not global
billing-grade quotas. Set both rate and burst to `0` only on a trusted private
relay; multi-replica operators should divide the desired terminal allowance by
their maximum replica count for a strict cluster-wide ceiling.
Attachment byte/count quota is reserved when an upload URL is issued. Uncompleted
reservations are reclaimed after `ATTACHMENT_RESERVATION_TTL_MINUTES` (default 60)
in bounded batches, including deletion of the local/S3 object. Local PUT or the
first download marks a reservation complete; legacy readable attachments without
reservation rows remain compatible. Completed rows remain charged until the
owning session is deleted.

The four `TERMINAL_RELAY_*` settings are one shared per-account allowance for
terminal, clipboard, file-preview, and AccessKey Socket read events. `VOICE_EXTRA_LIMIT_ACCOUNT_IDS`
is empty by default and the repository contains no privileged account IDs. The
server accepts at most 100 comma-separated IDs, each up to 128 ASCII letters,
digits, `_`, or `-`; a malformed or oversized list fails closed to no extra
allowance. Prefer uniform quotas for a public service.

The four `RPC_RELAY_*` settings form a separate shared per-account allowance for
RPC calls accepted by one server process. Its default event burst fits three
concurrent 8 MiB terminal file handoffs after encoding (88 RPCs each; the byte
burst fits one); `RPC_MAX_PAYLOAD_BYTES` and `RPC_MAX_CALLS_PER_MINUTE` remain
per-socket hard backstops. Every refusal is
`{ ok:false, error, code: 'rpc_rate_limited' | 'rpc_account_rate_limited', retryAfterMs }`;
a refused call is not charged, and clients wait `retryAfterMs` before re-sending
(`docs/operations.md` "RPC 限流" has the measured basis for the numbers). Multi-replica
operators should divide the sustained allowance when they need a strict
cluster-wide ceiling.

New and updated access-key envelopes must be canonical standard base64 and decode
to at most 4096 bytes. The account access-key byte quota measures the encoded
UTF-8 bytes actually stored; exact create retries are idempotent and updates are
charged by their encoded-byte delta. Artifact fields are capped at 262144 decoded header bytes, 8388608 decoded body
bytes, and 4096 decoded data-key bytes. KV keys are capped at 512 UTF-8 bytes and
values at 262144 decoded bytes. Push tokens are capped at 8192 UTF-8 bytes. Usage
keys/session IDs are capped at 256 UTF-8 bytes and usage payloads at 16384 bytes.
The server or proxy transport body limit can reject a request before these
per-field ceilings. Malformed or oversized individual fields fail validation before a write. Count or
rate exhaustion returns a stable `*_count_quota_exceeded` or
`*_rate_quota_exceeded` error (429); stored-byte exhaustion returns
`*_bytes_quota_exceeded` (413). Setting a resource limit to `0` explicitly makes
that one limit unlimited and is not recommended for an untrusted public relay.
Session/machine metadata fields are capped at 262144 stored UTF-8 bytes; agent
and daemon state fields are capped at 524288. Their write-rate settings use one
unit per started 65536 stored bytes so large full-state CAS updates cost more.
Synchronized account settings are capped at 262144 UTF-8 bytes and their writes
share a database-backed per-account rate bucket. Feed notification ciphertext is capped at 65536 UTF-8 bytes, feed IDs/repeat keys
at 256 bytes, and repeat-key updates replace a row atomically while charging only
the stored-byte delta.

Session sync v1 (B-811, `sync-hello` / `session-subscribe` for web sockets;
design in the B-807 spec) has its own switches. `SYNC_SUBSCRIBE_DISABLED=1` is
the kill switch: both events answer `{ ok:false, error:'disabled' }` at once
without touching the database, and web clients fall back to the legacy REST
catch-up; it takes effect on slot restart, no image change. `SYNC_SUBSCRIBE_ACCOUNTS`
(comma-separated account IDs) limits `ok` answers to those accounts for a staged
rollout. `SYNC_GAP_THRESHOLD` (default 500) is how far behind a client may be
before it gets the latest page instead of the increment, and
`SYNC_HELLO_MAX_CONCURRENCY` bounds concurrent snapshot reads per process. Its
default is half of the `connection_limit` in `DATABASE_URL` (10 for the
production 20; 10 when the URL has none), and any value is capped at
`connection_limit` so waiting happens in the gate, where it is measured, rather
than inside Prisma's pool. A request that waits more than 3s for a slot gets `unavailable` with
a 500–1500ms `retryAfterMs`. Each socket may hold 16 subscriptions and send 20
hello/subscribe per 10s, and one ack carries at most 512KB of messages. Live
delivery still uses `update/new-message`; these switches never change it.

See [deployment.md](deployment.md) for the full list and persistence guidance.

## CLI

| Variable | Purpose | Default |
|---|---|---|
| `HAPPY_SERVER_URL` | HTTP/WebSocket relay used by the CLI and daemon | `https://veryhappy.dev` |
| `HAPPY_WEBAPP_URL` | Browser origin opened for the one-time machine approval | `https://veryhappy.dev` |
| `HAPPY_HOME_DIR` | Credentials, settings, logs, daemon state, and local server data | `~/.happy` |
| `HAPPY_DISABLE_CAFFEINATE` | Disable the macOS sleep-prevention helper when `true`/`1`/`yes` | unset |
| `HAPPY_EXPERIMENTAL` | Enable explicitly experimental CLI paths | unset |
| `HAPPY_CLAUDE_PROMPT_CACHE_TTL` | `auto` stops Very Happy from asking Claude Code for a 1-hour prompt cache and leaves Claude Code's own choice (see [Claude prompt cache TTL](#claude-prompt-cache-ttl)) | unset (= `1h`) |
| `HAPPY_CODEX_IDLE_RELEASE_MS` | How long a Codex session may sit idle before its `codex app-server` child is stopped (the thread is kept and resumed on the next message, so `~/.codex` is not held open by silent sessions). `0` keeps the process for the session's lifetime | `300000` (5 min) |

Cloud users need no endpoint variables. For self-hosting, set both URL variables
to the matching deployment. The daemon inherits them when it starts, so a value
exported only in an unrelated interactive shell does not configure a daemon
started later by a service manager. Use a distinct `HAPPY_HOME_DIR` per relay;
credentials and machine IDs are relay-specific. New credentials record their
issuing relay and fail closed before any request if an endpoint is changed.
Both endpoint values must be absolute HTTP(S) origins, without credentials,
paths, queries, or fragments. A trailing slash is accepted and normalized.

The same endpoints can be persisted as machine-local settings:

```json
{
  "serverUrl": "https://happy.example.com",
  "webappUrl": "https://happy.example.com"
}
```

Environment variables take precedence over `$HAPPY_HOME_DIR/settings.json`.
Agent provider credentials are separate. Native Claude TUI, Codex, Gemini,
OpenCode, and OpenClaw paths require their local command or gateway to be
configured for the daemon OS user. Provider credentials stay local by default.
DeepSeek Harness (`dsh`) reads `DEEPSEEK_API_KEY`: set it in the daemon's
environment, or add a DeepSeek account under Settings → Models & accounts — the
key is kept 0600 under `$HAPPY_HOME_DIR/accounts/` and handed only to the dsh
process of sessions bound to that account. dsh needs Node.js 24.9 or newer.

**No key on the machine (CLI 0.2.223+).** The daemon reports whether dsh's own
login has a key — `DEEPSEEK_API_KEY` in its environment, or a key dsh saved in
`$DSH_HOME/.credentials.yaml` / `$DSH_HOME/.env` (default `~/.dsh`) — as a
yes/no only, never the value. When it has none and this machine's DeepSeek
default is still the machine login, a new session that names no account starts
on a DeepSeek account instead: a usable one, preferring one whose last test
passed, then the most recently added. Settings → Models & accounts and the
new-session account picker say which. Choosing 「this machine's login」
explicitly still uses it (and shows the missing-key hint). The first DeepSeek
account added on such a machine also becomes its default.

**Choosing a model.** In **Settings → Models & accounts** select the machine
and DeepSeek Harness, paste your key and choose **Add and test**. A name is
suggested automatically. New API sessions use `deepseek-flash`. A gateway can
advertise that rolling alias or versioned Flash snapshots via `GET /v1/models`.
If discovery fails, the CLI tries the alias. For a gateway with different model
IDs, expand **Models** and put the desired ID first. Clear the list in **Edit
models** to return to automatic selection. The wrapper uses a private `--patch`
file containing a key reference and removes it on shutdown. It leaves the
machine profile untouched. Update the CLI and restart old sessions to switch
accounts from the conversation.

New chats use the newest compatible model within the selected family, where
available. Claude follows Opus, Codex follows Sol, and Gemini and Antigravity
follow the Gemini flagship catalog. Native Pi checks its active provider and
family when no model or scope is configured. Explicit model choices take
priority. OpenClaw continues to use its shared gateway configuration.

**Base URL (gateway).** A DeepSeek account can also name an optional Base URL
(B-957, CLI 0.2.222+): a gateway with an Anthropic Messages compatible API,
for example your company's model gateway, used with a key that gateway issued.
Leave it empty to use DeepSeek's own API. With a Base URL the wrapper hands the
dsh process `DEEPSEEK_BASE_URL=<url>` next to the key (dsh appends `/v1` unless
the URL ends with it, then calls `/v1/messages`); neither the key nor the URL
goes into the wrapper's own environment, session metadata or logs. The URL must
be http(s) without user name, query or fragment. 「Test」 then asks the gateway:
`GET <url>/v1/models` (no tokens), and only if that route is missing one
1-token `POST <url>/v1/messages` for your first model or `deepseek-flash`. HTTP 401 / 403 shows
「Key rejected」; HTTP 404, a page that is not an API answer, or no connection
shows 「Wrong address or unreachable」 with the HTTP code or network error.

```sh
very-happy account add --agent dsh --label "Gateway" \
  --base-url https://your-gateway.example.com --key-stdin   # paste the gateway's key, then Ctrl-D
very-happy account edit <id> --base-url https://your-gateway.example.com   # or --no-base-url; tests again
```

Without a bound account (machine setup), a `DEEPSEEK_BASE_URL` in the daemon's
environment still reaches dsh unchanged. New API accounts with a blank address
explicitly use the official API, even on a machine with a gateway. Accounts
saved by older clients without an address still inherit the machine URL.
Save the address again to set the destination explicitly. The Web form shows the field only when the machine's CLI keeps
it (0.2.222+); an older daemon would silently drop it.

The daemon finds `dsh`, `pi` / `pi-acp` and `gemini` even when they are not on
its own PATH (B-956, CLI 0.2.221+): it also looks in the login shell's PATH and
in the Node.js install dirs of nvm, fnm, volta, mise and asdf (newest Node
first). A CLI found there runs with that dir in front of its PATH, so an npm
CLI installed under nvm's Node 24 runs on that Node even when the daemon
itself was started on another one. The keep-alive re-checks every 5 minutes,
and a spawn that would be refused re-checks once first, so a fresh install
works without a daemon restart. Anything installed elsewhere: add its dir to
the login shell's PATH (`~/.zshrc`, `~/.bashrc`).
Running `very-happy connect codex|claude|gemini` is an explicit
exception: it uploads that OAuth credential to, and retains it on, the configured
trusted relay. This storage is not end-to-end encrypted and is currently used
primarily by the Gemini path. Do not use it unless you trust the relay operator
and backups.

### Claude and Codex home directories

Claude Code keeps transcripts under `$CLAUDE_CONFIG_DIR` (default `~/.claude`)
and Codex under `$CODEX_HOME` (default `~/.codex`). A resume from the web must
look in the same place as `claude --resume` in a terminal, so the daemon does
not rely on the environment it was started with. Before every spawn, resume or
restart it resolves each directory in this order:

1. a machine-local pin in `$HAPPY_HOME_DIR/settings.json` (`claudeConfigDir`,
   `codexHome`; `~` allowed) — set with `very-happy agent-home set claude <dir>`;
2. the daemon user's login shell (`$SHELL -l -i`), i.e. whatever the rc files
   export — the normal case when a dev box keeps the directories on a
   persistent disk;
3. the daemon's own environment (a service manager may set it deliberately);
4. the provider default.

The login-shell answer is cached for a minute and a shell that does not answer
within three seconds is skipped for five. If a transcript is still not where
the resolved directory says, every other directory from the list is checked
and that one spawn is pointed at the directory that holds it. `very-happy
agent-home` and `very-happy doctor` print the resolved directories with their
source. Running sessions keep the directory they started with.

### Claude credentials for structured sessions

Web-created structured Claude sessions use the bundled Agent SDK. Very Happy
does not include Claude usage and does not broker a Claude.ai login. Configure a
credential supported for third-party Agent SDK applications in the daemon's own
startup environment:

| Source | Configuration | Recommended use |
|---|---|---|
| Claude API | `ANTHROPIC_API_KEY` | Simplest public quick start |
| Amazon Bedrock | normal AWS credentials plus `CLAUDE_CODE_USE_BEDROCK=true` | AWS-managed deployments |
| Google Vertex AI | normal Google Cloud credentials plus `CLAUDE_CODE_USE_VERTEX=true` | GCP-managed deployments |
| Microsoft Foundry | normal Azure credentials plus `CLAUDE_CODE_USE_FOUNDRY=true` | Azure-managed deployments |
| Auth gateway | `ANTHROPIC_AUTH_TOKEN` and the gateway's documented base URL/settings | Deliberate compatible gateway deployments |
| Claude configuration | `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, or an existing local credential store | Existing local setups; support and policy depend on Anthropic's current terms |

The first four are the documented deployment choices. Never commit these values
or place them in `settings.json`. `very-happy doctor` checks the current process
and reports only a source category. `very-happy daemon status` reports the source
category captured from the daemon's own environment at startup; older daemons
show `not detected at daemon start`.

An interactive shell export reaches a daemon only when that shell starts it. A
service manager needs the value in its own secret store/environment (for systemd,
a root/user-readable mode-`0600` `EnvironmentFile` is one option). Restart after
changes:

```bash
very-happy daemon stop
very-happy daemon start
very-happy doctor
very-happy daemon status
```

If Doctor detects a source but Claude still rejects the first session, run a
minimal provider request or Claude Code as the same OS user to validate account,
region, model access, and billing; then restart the daemon. If Doctor detects no
source, check the service-manager environment rather than repeatedly creating
sessions. OS-keychain credentials are intentionally not inspected, so that case
may work while Doctor remains conservative. See Anthropic's
[authentication](https://platform.claude.com/docs/en/manage-claude/authentication),
[cloud provider](https://code.claude.com/docs/en/team), and
[legal/compliance](https://code.claude.com/docs/en/legal-and-compliance)
documentation for the current provider rules.

### Claude prompt cache TTL

Claude Code caches the conversation prefix so the next turn re-reads it at a
tenth of the input price. It picks the cache lifetime itself: one hour for a
Claude subscription within its limits, **five minutes** for an API key, a
gateway, Bedrock, Vertex, Foundry or an over-quota subscription. A five-minute
cache expires while a session waits for a teammate, a review or you, and the
next turn writes the whole context again — for a long team lead that is most
of the bill.

Since CLI 0.2.187 every Claude session the daemon starts (web-created, team
lead and members, sticky automations, and the local terminal mode) asks for a
**one-hour** main-conversation cache by setting
`CLAUDE_CODE_PROMPT_CACHE_TTL=1h`. Two cases are left alone:

- **One-shot automation runs** (no sticky key) keep Claude Code's own choice:
  they finish in one burst and are not woken again, so the dearer write never
  pays back.
- **Subagents** keep Claude Code's own choice (Very Happy does not set
  `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`); they are short bursts too.

Cost trade-off: a one-hour cache write costs 2× the input price, a five-minute
write 1.25×, a read 0.1×. One hour pays off when the same prefix is read again
5–60 minutes later. Replaying one week of a busy dev machine's transcripts at
API prices, the input-side cost changed by −48% for team leads, −19% for
members, −16% for interactive sessions and +10% for one-shot automation runs.
Subscription users already get one hour, so the default changes nothing for them.

Your own choice always wins and Very Happy then sets nothing. Any of these
counts, in the daemon's environment, the session's environment, or a Claude
settings file (`$CLAUDE_CONFIG_DIR/settings.json`, the project's
`.claude/settings.json` / `.claude/settings.local.json`, or managed settings),
including inside its `env` block:

| To | Set |
|---|---|
| Force five minutes | `CLAUDE_CODE_PROMPT_CACHE_TTL=5m` or `"promptCacheTtl": "5m"` |
| Keep Claude Code's automatic choice | `HAPPY_CLAUDE_PROMPT_CACHE_TTL=auto` in the daemon's environment, then restart the daemon |
| Also use one hour for subagents | `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h` or `ENABLE_PROMPT_CACHING_1H=1` |

Other Claude Code switches (`FORCE_PROMPT_CACHING_5M`,
`CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL`, `subagentPromptCacheTtl`) are respected
the same way. Running sessions keep the value they started with: after changing
the TTL in a settings file's `env` block, restart the session for it to take
effect (deleting such a key mid-session also drops the one-hour value until the
restart — Claude Code removes the variable from the running process). A gateway must
pass `cache_control.ttl` through for the hour to take effect; a gateway that
drops it silently falls back to five minutes. Codex, pi and other agents are
not affected. Rules: `packages/happy-cli/src/claude/utils/promptCacheTtl.ts`.

The OpenClaw adapter reads `OPENCLAW_GATEWAY_URL`,
`OPENCLAW_GATEWAY_TOKEN`, and `OPENCLAW_GATEWAY_PASSWORD` when set; otherwise it
asks the local `openclaw` command for its gateway URL and reads the provider's
own config for the gateway token. Its generated device identity and paired
device token stay locally under `$HAPPY_HOME_DIR/openclaw/` with directory mode
`0700` and file mode `0600`. The first upgraded run securely copies any legacy
`~/openclaw/` auth files into that isolated home and hardens the originals for
rollback compatibility.

Use an isolated home for tests:

```bash
VH_TEST_HOME=$(mktemp -d)
HAPPY_HOME_DIR="$VH_TEST_HOME" \
HAPPY_SERVER_URL=http://127.0.0.1:3005 \
HAPPY_WEBAPP_URL=http://127.0.0.1:3005 \
  very-happy daemon status
```

Machine-only advanced settings live in `$HAPPY_HOME_DIR/settings.json`. Account
settings sync through the trusted server. Do not reuse the production `~/.happy`
for development.

Run `very-happy doctor` after changing an endpoint, PATH, Node, tmux, or agent
installation. It distinguishes required failures from optional degradation:
without tmux, authentication, structured sessions, daemon control, and plain Web
terminals still work. A direct shell may survive a brief browser reconnect while
the same daemon holds its PTY, but it is not durable/discoverable like tmux and
ends on daemon restart or idle cleanup.

### `/compact` by session type

A message that is only `/compact` (optionally `/compact <instructions>`; a
full-width `／`, upper case and a full-width space are accepted) runs the
agent's compaction. It is never steered into a running turn, joined with other
queued messages, or prefixed with project / lead-board text, so it works the
same whether the session is idle, busy, just restarted, or in a project.

| Session | `/compact` |
| --- | --- |
| Claude | Claude Code's compaction; instructions are passed on. As the first message after a wrapper restart it compacts the resumed conversation (before QA21 it opened an empty one and the history was lost). When Claude Code declines — e.g. "Not enough messages to compact." — the session shows 「上下文压缩失败：<reason>」 / "Compaction failed: <reason>", never "compacted". |
| Codex | Codex's own compaction (`thread/compact/start`); needs a CLI that advertises `codex-compact-v1`. Codex takes no instructions — the session says so and compacts anyway. |
| pi and other ACP agents | Runs when the agent lists `compact` among its commands. |
| Gemini, OpenClaw, ACP agents without it | Not supported: Very Happy answers "This session type does not support /compact" and nothing reaches the model. |

The composer's command list marks `/compact` as unavailable on sessions that
cannot run it, and sending it there shows a notice instead of a message (older
Codex wrappers included — update the CLI and restart the session).

### `/goal` in Codex sessions

A message that is only `/goal …` (same spellings as `/compact`) is run by the
Codex wrapper through Codex's goal API (`thread/goal/set|get|clear`, sent as the
user's action); it never reaches the model, is never joined with other queued
messages and is never steered into a running turn. Subcommands follow Codex's
own TUI, plus a budget:

| Message | Effect |
| --- | --- |
| `/goal <objective>` | Sets the goal (replaces an existing one, keeping its budget). Codex starts working on it at once. |
| `/goal` | Shows the goal, its state and tokens used / budget. |
| `/goal pause` / `/goal resume` | Pauses / resumes it. |
| `/goal clear` | Removes it. |
| `/goal budget <tokens\|off>` | Caps the tokens the goal may spend (a positive integer, e.g. `50000`); `off` removes the cap. Subcommands count only as the whole line: `/goal pause the build` sets that goal. |

While the goal is active Codex starts turns by itself (no user message) until it
marks the goal complete, a limit is reached (token budget, usage limit) or it
stalls. Those turns show like any other; Stop interrupts them and pauses the
goal, because an interrupt alone leaves the goal active and Codex would start
the next turn. The session shows the goal in a strip above the composer
(`agentState.codexGoal`, wrappers that advertise `codex-goal-v1`), and each state
change as one line in the transcript.

Needs Codex 0.133 or newer (goals ship on by default there; 0.128–0.132 had them
behind a flag). On an older Codex the session says which version it needs; with
`[features] goals = false` in `~/.codex/config.toml` it says how to turn goals
back on. Claude sessions pass `/goal` to Claude Code, which has its own
condition-based `/goal`.

### A Codex thread too large to load (B-901)

Codex stores every tool output whole in the thread's rollout
(`~/.codex/sessions/…/rollout-*-<thread>.jsonl`), so a long session with
verbose tool calls can reach hundreds of MB. Loading such a thread
(`thread/resume`, also `thread/read` / `thread/fork`) takes several GB — an
850 MB rollout peaked at ~3.5–3.9 GB on codex-cli 0.154 — and on a
memory-capped host (container, cgroup) the kernel OOM-kills `codex app-server`
with SIGKILL and no stderr.

- The session says how Codex died: `Process exited unexpectedly: Codex process
  exited (signal=SIGKILL) — killed by the system, most likely out of memory …`.
- After 2 deaths in a row before Codex served a single turn on that thread,
  the wrapper stops respawning it (also across 「重启」; the streak lives in
  session metadata and is forgotten after 6 hours without a crash, or by
  `/clear`). Messages are marked 「未执行」 instead of killing Codex again.
- The way out is 「新开 Codex 会话（带上摘要）」 on that notice: a new, empty
  Codex session in the same machine and directory, its composer prefilled
  with Codex's latest compaction summary and the last 12 messages, read
  straight from the rollout file by the daemon (`codex-handoff-context`; the
  page's loaded messages are used when the machine cannot read it). Check and
  send it.
- To confirm on the machine:

  ```sh
  grep -hE "CodexAppServer\] Process exited|Crash-loop check" $(ls -t ~/.happy/logs/*.log | grep -v -- -daemon.log | head -5) | tail -6 | cut -c1-160
  find ~/.codex/sessions -name '*.jsonl' -size +100M -exec du -h {} + | awk '{print $1}'
  cat /sys/fs/cgroup/memory.max 2>/dev/null
  ```

### Accounts per session (B-850)

**Settings → Models & accounts** (the former *Agent defaults* and *Models &
providers* pages; `/settings/agents` and `/settings/models` redirect there)
lists each machine's Claude **accounts** next to *This machine's login*:

- **Subscription** — **Add account → Claude subscription** starts
  `claude setup-token` on the machine; open the link, pick the organization,
  paste the code back. Name it yourself (Claude does not say which organization
  a sign-in belongs to). The row shows *Expires in N days* in the last 30 days
  and **Sign in again** once it has expired.
- **API** — a base URL, its models (the first is a session's default) and where
  the key comes from: **File** on the machine (default), an **Env var** of the
  daemon, or **Paste** — a pasted key is relayed through the Very Happy server
  to the machine and is not stored by the server; the machine keeps it in a
  0600 file. Every add is tested once; a failed test still saves.
- Rows offer **Test**, **Rename**, **Set as default** (what new sessions on that
  machine use) and **Delete**; deleting an account sessions are bound to asks
  first, and those sessions then run no turns until switched — they never fall
  back to the machine login. Accounts from the older `providers.json` are listed
  read-only.

In a session, the run-setup menu (⚡) lists the machine's accounts above the
models: switching restarts the session in place (history kept; after a change
of organization the first turn misses the prompt cache). An API account pins
its model, so the list shows that account's models. New-session dialog and
draft card have an **Account** picker (default: the machine's default); an
expired, rejected or missing account is stopped before the session is created.
A session whose account is unusable shows a banner with **Sign in again** /
**Fix the key** and **Switch account**. Machines whose CLI predates accounts show
only *This machine's login · Upgrade CLI*. Secrets never leave the machine:
the Web sees names, types, status, the endpoint and the key's file path or
variable name.

**Codex accounts (B-850c2)** — the same page has a *Codex accounts* group per
machine (CLI with B-850b; older CLIs show *This machine's login · Upgrade CLI*):

- **ChatGPT subscription** — **Add account → ChatGPT subscription** starts a
  device-code sign-in on the machine: open the link on any device, enter the
  code shown (copy buttons for both), and the page finishes by itself — there is
  nothing to paste back. The name is optional (defaults to the signed-in email);
  the row shows the email and plan.
- **Local provider / API** — pick a provider from the machine's
  `~/.codex/config.toml` (its URL, wire API and headers are inherited; a URL
  typed here overrides) or **Own URL** with its wire API (`responses` / `chat`);
  models and the key (file / env var / paste) as for a Claude API account.

Switching a Codex session's account (run-setup ⚡) resumes the same thread on the
new account; the confirm says the history (reasoning included) goes to the new
account's server, and a switch across types (ChatGPT ↔ API ↔ machine login) may be
refused by the new account. If it is, the session shows *This session's history
cannot continue on the new account — start a new session* with **New session**
(same directory, on that account) and **Switch back**.

### Global model channels (B-981)

An operator can list model endpoints once on the server and every member gets
them as ready-to-pick accounts. Add a `globalModelChannels` array to the server's
instance config file (`VH_INSTANCE_CONFIG_FILE`, re-read on change):

```json
{
  "globalModelChannels": [
    {
      "id": "team-gateway",
      "label": "Team gateway",
      "agent": "claude",
      "baseUrl": "https://gateway.example.com",
      "apiKey": "${TEAM_GATEWAY_KEY}",
      "models": ["model-a", "model-b"],
      "contextWindows": { "model-a": 200000 },
      "audience": "all"
    },
    {
      "id": "team-codex",
      "enabled": false,
      "label": "Team Codex",
      "agent": "codex",
      "baseUrl": "https://gateway.example.com/v1",
      "wireApi": "responses",
      "apiKey": "${TEAM_GATEWAY_KEY}",
      "models": ["model-c"],
      "audience": { "accounts": ["<account id>"] }
    }
  ]
}
```

- `id` is `[a-z0-9-]`, at most 32 characters; the account on each machine is
  `global-<id>`. `enabled` defaults to `true`; `audience` to `"all"` (or a list
  of account ids). `agent` is `claude` or `codex`; `wireApi` is Codex only.
- `apiKey` should be a `${NAME}` reference to a server environment variable.
  An invalid channel is dropped on its own; the warning names its id and the
  broken fields, never values.
- `GET /v1/model-channels` returns the caller's visible channels. Only machine
  (CLI / daemon) tokens get the key; Web sign-ins never do. Each daemon polls it
  at start and every 5 minutes (a failed request keeps the last good set; an
  older server means no channels) and lists the channels with a **Global** chip
  in the account pickers and on **Settings → Models & accounts**. They can be
  tested and set as the machine default, but not renamed or deleted there.
- Disabling or removing a channel removes it from every machine within one
  poll. Sessions bound to it then run no turns until switched to another account
  — they never fall back to the machine login. A machine default pointing at it
  is cleared.
- With `modelRequestTagging` configured, requests of Claude and Codex sessions on a global
  channel are always tagged, whatever `hosts` says.
- With no channels configured (or the section switched off), members add their
  own **API** accounts as before; that path is unchanged.

**Security.** The key is delivered to every member machine and stored there in
a 0600 file (`$HAPPY_HOME_DIR/global-accounts/<id>/secret`). Anyone who can
read files as that user on that machine can read the key. Use a dedicated
gateway key you can rotate (rotation reaches machines on the next poll), not a
personal or admin key. All members share it, so the gateway cannot meter usage
per person; for that, have people add their own accounts.

### Custom models and providers (B-688)

**Settings → Models & accounts → Machine config** (and **Custom…** at the bottom of the composer's
model picker) edits each agent's *own* config file on the chosen machine, so the
same configuration applies when you run the agent in a terminal there:

| Agent | File (on the machine) | Keys Very Happy manages |
|---|---|---|
| Claude Code | `${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json` | `env.ANTHROPIC_BASE_URL`, `env.ANTHROPIC_AUTH_TOKEN` or `env.ANTHROPIC_API_KEY`, `env.ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`, `model`, `modelPicker.options`, an `apiKeyHelper` for env-variable keys |
| Codex | `${CODEX_HOME:-~/.codex}/config.toml` | `model`, `model_provider`, and `name` / `base_url` / `wire_api` / `env_key` / `experimental_bearer_token` in `[model_providers.<id>]` |
| Gemini CLI | `~/.gemini/settings.json`, `~/.gemini/.env` | `model.name`; `GOOGLE_GEMINI_BASE_URL`, `GEMINI_API_KEY` |
| pi | `${PI_CODING_AGENT_DIR:-~/.pi/agent}/models.json`, `settings.json` | `providers.<id>.{baseUrl, api, apiKey, models}` and `models[].contextWindow`; `defaultProvider`, `defaultModel` |

- Every change is previewed as a diff (keys masked) and written only after you
  confirm. The daemon re-reads the files first and refuses if they changed since
  the preview, keeps every other setting (TOML comments and layout included),
  backs the files up to `$HAPPY_HOME_DIR/model-config-backups/` (last 20 per
  agent, restorable from the same dialog) and writes atomically. Files with
  comments in JSON (allowed by pi and Gemini) are left alone — edit those by hand.
- Keys travel only inside the machine-key-encrypted RPC to the daemon; the server
  does not store or log them and the Web only shows a mask. Prefer **Env variable**:
  Codex writes `env_key`, pi writes `${NAME}`, Claude gets an `apiKeyHelper` that
  prints `$NAME`. Sessions inherit the daemon's environment, so set the variable
  where the daemon starts (the page says whether it is present). Gemini has no
  env-reference form; set `GEMINI_API_KEY` in the daemon environment instead.
- B-978: the model list a new pi session offers is the table the machine's
  daemon reads from `pi --list-models` (`daemonState.piModels`), so models
  configured above appear in the picker before any pi session runs; sessions
  that already ran still contribute their own list for older daemons.
- Changes apply to **new** sessions; running sessions keep their configuration
  until restarted. A Claude change re-runs the auth preflight
  (`daemonState.claudeAuth`). The model ids you configure are added to that
  machine's model picker.
- pi context windows (B-727): write a model's window after its id, one per line
  (`glm-5.3 200k`, `kimi-k3 262144`, `deepseek-v4 1M`). Without one, pi assumes
  128k — it compacts by that number — and the composer's context meter uses a
  known model with the same id from pi's registry, or shows the token count with
  no percentage instead of a guessed one. Needs CLI with B-727; on an older CLI
  the form refuses sizes rather than dropping them.
- `/compact` in a pi session runs pi's compaction (before B-727 the first message
  of a session and messages in a project were sent with extra text, and pi
  answered `/compact` as a chat message). The meter then shows
  "Compacted · updates next turn" until pi's next answer measures the new context.
- `~/.gemini/.env` is Gemini's fallback: a `.gemini/.env` or `.env` in the
  session folder (or a parent) takes precedence.
- Needs a CLI that publishes `modelConfigVersion`; older machines show
  "update the CLI".
- Audit trail: `$HAPPY_HOME_DIR/model-config-audit.jsonl` records the action,
  files, key names and the key mode — never key values.

### Per-session Claude accounts (B-850a; supersedes the B-794 provider binding)

A machine can hold several Claude **accounts**, and each Claude session runs on
one of them while every other session keeps its own: a Claude subscription
(another organization), an API key (Anthropic Console, LLM Hub or any
Anthropic-compatible URL), or the machine's own login (the default, nothing to
configure). Accounts belong to the machine: tokens and keys stay in
`$HAPPY_HOME_DIR` (0600) and are never sent to the server or written into
session metadata — the Web only sees names, kinds and status.

```sh
very-happy account login --label "Org B"     # subscription: opens claude setup-token, pick the org in the browser, paste the code
very-happy account add --label "LLM Hub" --base-url https://llm-hub.example.com \
  --key-file ~/.config/llm-hub/key --model kimi-k3:262144 --model deepseek-v4-1-flash-1017
very-happy account list                       # status: ok / unverified / expired / invalid / missing-secret
very-happy account test <id>                  # one tiny real request
very-happy account default <id|machine>       # account new Claude sessions on this machine start on
very-happy account bind <sessionId> <id|machine> [--model <id>]   # switch + restart in place (history kept)
very-happy spawn --dir . --account <id|machine> --prompt "…"
```

- Keys: `--key-file <path>` (recommended; re-read on every refresh, so rotating
  the file needs no restart), `--key-env <VAR>` (read from the daemon's
  environment; the variable is removed from that session's environment), or
  `--key-stdin` (stored at `$HAPPY_HOME_DIR/accounts/<id>/secret`). The Web can
  also paste a key: it travels through the Very Happy server to the machine and
  is not stored on the server.
- What a session can see: a subscription token is passed as
  `CLAUDE_CODE_OAUTH_TOKEN` and an API key through Claude Code's `apiKeyHelper`;
  measured on Claude Code 2.1.304, neither reaches the session's Bash tool,
  hooks or stdio MCP servers. (B-794 used `ANTHROPIC_AUTH_TOKEN`, which all
  three inherited.) The agent still runs as the same OS user, so it could read
  the files under `$HAPPY_HOME_DIR` if it tried.
- No silent fallback: a session bound to an account that is missing, expired or
  rejected refuses each message ("not run", with the reason) instead of running
  on the machine login; `spawn` with such an account fails. Sign in again
  (`account login <id>`) or switch accounts.
- Switching restarts the session in place; the conversation continues
  (`~/.claude` is shared, only the credential changes). The first turn after
  switching organizations does not hit the prompt cache.
- An API account pins every model slot (main, opus/sonnet/haiku aliases,
  subagent, small-fast) to the bound model, which wins over the composer's
  model picker.
- B-794 files still work, read-only: every `providers.json` profile is listed
  as an API account (edit or remove it in that file), and
  `session-providers.json` bindings apply to sessions with no newer binding.
  `very-happy session provider …` is an alias of `account bind`. New bindings
  live in `$HAPPY_HOME_DIR/session-accounts.json`, accounts in
  `$HAPPY_HOME_DIR/accounts.json`.
- Compaction (B-794b): `CLAUDE_CODE_NO_MODEL_FALLBACK=1` is set, so Claude Code
  never compacts on the transcript's previous (larger-window) Anthropic model —
  without it, the first compaction after switching a long session ran on
  `claude-opus-5-5`. `contextWindow` becomes `CLAUDE_CODE_MAX_CONTEXT_TOKENS`;
  without it Claude Code assumes 200k for an id it does not know and
  auto-compacts there.
- A history with Anthropic thinking blocks resumes on another provider (and
  back) without errors in tests through LLM Hub; a session far over the new
  model's window compacts on its first turn.
- **deepseek is not recommended for sessions with the full tool set** yet: its
  upstream rejects some tool JSON Schemas (`invalid JSON Schema` 400). Prefer
  kimi-k3 until the hub normalises schemas.

### Accounts for projects, teams, automations and forks (B-850d)

Which account a new session starts on: **its own choice > the project's default
for that agent on that machine > the machine default (`account default`) > the
machine login**. Only the account id and its label are stored on the server.

- Projects: one account per agent **per machine** (B-902; Web project settings
  → 账号 / Accounts lists, for Claude Code and Codex, every machine the project
  has a folder on plus any machine that already has a setting; each one is
  跟随机器默认 · X / Follow the machine default · X, 本机登录, or an account of that
  machine). Accounts belong to one machine, so a company project on two
  machines is set twice; a machine left unset uses its own default. Saving
  writes only the cells you changed, onto the latest saved settings. A
  machine with no account for that agent offers 「在 X 添加账号」/ *Add an
  account on X* right there; an account that is gone from its machine is
  flagged under its picker.
  The project page composer shows 「账号 · 项目默认 · X」/「机器默认 · X」 for the
  selected folder's machine (or 「项目未设账号」) and refuses to send when that
  account is unusable; the new-session dialog and drafts say the same and
  stop before creating, and offer 「为这台电脑设置」 when the project has an
  account only on other machines. Issues assigned to an agent left on its
  default, and team members of another agent than the team default (a Codex
  member of a Claude team), also start on the project's account for their
  machine. `very-happy spawn --project <id>` uses it when `--account` is not
  given.
- Terminal launches: a `very-happy` / `very-happy codex` started directly in a
  terminal is not part of any project (a directory is only a Web suggestion,
  never automatic) and starts on that machine's own login — it does not read
  project accounts, nor the machine default account. Use the Web, `very-happy
  spawn --project <id>`, or switch the session's account afterwards.
- Teams: the team default and each member can name an account (Web team
  settings → 成员账号 / Member accounts, the new-team form and the new-task
  dialog; agents pass `agentProfile` to `team_delegate`). A change applies to
  the member's next launch; when changed on the Web while the member is online,
  its session is also switched in place right away (history kept). Changing a
  form's agent clears its account (accounts belong to one agent).
- Automations: `very-happy auto create|edit … --account <id|machine>` (or the
  Web form). A sticky session is moved onto the run's account in place, history
  kept.
- Forks continue on the parent session's account (CLI `spawn --fork`, Web fork).
- **No fallback**: an automation run or a team member whose account is missing,
  expired or rejected does not start. The run shows `account_unavailable` and
  appears under 「需要我决策」/ Needs you; a refused team member puts an item in
  the lead's session. Sign in again or pick another account, then run again /
  press Retry launch.
- Machines whose CLI predates this ignore these choices and keep starting such
  sessions on the machine default (else the machine login); the Web says so next
  to the picker.

### Per-session Codex accounts (B-850b; replaces the daemon-wide provider key of B-847)

Codex sessions take accounts the same way: a **ChatGPT account** (several can
coexist, each signed in with a device code) or an **API provider** (a
`[model_providers.<id>]` of `~/.codex/config.toml`, or an own URL) whose key
reaches only the sessions bound to it.

```sh
very-happy account login --agent codex [--label "ChatGPT B"]   # prints a link + code; sign in on OpenAI's page
very-happy account add --agent codex --label "LLM Hub" --provider llmhub \
  --key-file ~/.config/llm-hub/key --model gpt-5.6-sol --model kimi-k3
very-happy account add --agent codex --label "Own" --base-url https://x.example/v1 [--wire-api chat] --key-env OWN_KEY
very-happy account default <id|machine> --agent codex   # account new Codex sessions on this machine start on
very-happy account bind <sessionId> <id|machine> [--model <id>]
```

- ChatGPT: each account gets its own Codex home
  (`$HAPPY_HOME_DIR/accounts/<id>/codex-home`) holding only its `auth.json`;
  `config.toml`, `sessions/`, skills, `AGENTS.md` and the rest are links into
  `~/.codex` (or `$CODEX_HOME`), so history and resume are shared. The machine's
  own `~/.codex/auth.json` is never copied or touched. Each home keeps its own
  sqlite index / logs; Codex rebuilds the index from the shared sessions.
- API provider: the session runs on a per-thread provider `vh-<id>` with the
  base provider's URL / wire API / headers and Codex's `auth.command` reading
  the key file. The key is never in any environment: measured on Codex 0.154,
  a provider `env_key` in the app-server environment is visible to the
  `exec_command` shell (`env` prints it), the `auth` command is not. A bound
  session also drops every `env_key` of `config.toml` (and `CODEX_API_KEY` /
  `OPENAI_API_KEY`) from its environment, so a daemon-wide key stops reaching it.
  An API account's model list is what the picker shows.
- Unbound sessions keep today's behaviour (machine login / `config.toml` with
  its `env_key` from the daemon environment).
- Switching restarts in place and continues the same thread on the new
  account's model (sticky model and model intent are cleared). Measured: API ↔
  API across OpenAI organizations (with encrypted reasoning in the history),
  account ↔ machine login. If an account rejects a history it cannot read, the
  session says so — start a new session on that account.
- Same limits as Claude: the agent runs as the same OS user, so it could read
  the key files, or the environment the daemon itself was started with.

### Codex context window: standard or extended (B-977)

Codex sizes a new thread from its own model catalog, well under what the model
accepts: most gpt-6 / gpt-5.6 models get 272k → 258,400 effective tokens, the
sol family 500k → 475,000, and it compacts at 90% of that. The catalog's
`max_context_window` is 872k for the gpt-6 family — Codex 0.171 has no 1M tier,
so a request for 1M lands at 872k × 95% = 828,400.

A Codex session's model menu has a **Context** row, and Settings → Agents →
Codex sets the default for new sessions:

- **Standard** — Codex's own default for the model (258,400 / 475,000).
- **Extended** — the model's catalog maximum (828,400), the default for new sessions (Owner 11-26). Shown only for models
  the machine reports as able to run larger; every other model, an older CLI and a machine without a catalog stay on standard. Existing sessions keep their level, and an account default set in Settings overrides the global default.

Both are passed as thread config (`model_context_window`, plus
`model_auto_compact_token_limit` at 90% of it), never written into the user's
`~/.codex/config.toml`. Codex keeps them per loaded thread and does not persist
them, so they go out on every `thread/start`, resume and fork; switching on a
running session unloads and resumes the same thread id (history kept) before the
next turn, and a wrapper restart re-applies the session's choice.

### Machine web panels and "needs you" (B-510)

A machine can declare local web pages a person may need to look at — a noVNC
desktop, an agent-browser dashboard, Grafana, a dev server — in its own
`~/.happy/settings.json`:

```jsonc
"webPanels": [
  { "id": "desktop", "title": "Desktop", "url": "https://dev.example.ts.net:6443/vnc.html?autoconnect=1" },
  { "id": "grafana", "title": "Grafana", "url": "https://grafana.example.com/", "embed": false }
]
```

- `id` matches `^[a-z0-9][a-z0-9-]{0,31}$`; `title` ≤ 40 characters; at most 8 panels.
- `url` must be `https://`, or `http://` on `localhost` / `127.0.0.1` (only useful
  when you browse on that same machine). No credentials in the URL.
- `embed: false` when the site refuses to be framed; the web then only offers
  "Open in a new window". `very-happy panels check` tells you (it reads
  `X-Frame-Options` / CSP `frame-ancestors` from this machine).
- Only this file can declare panels — the web, RPC and server have no write
  path. The daemon re-reads it within ~2 s of a change; invalid entries are
  skipped and logged once in the daemon log.
- Nothing is proxied: the viewer's browser connects to the URL directly, so it
  must be reachable from that device (tailnet + certificate, Cloudflare Tunnel,
  Caddy …). A secure page cannot embed a plain `http://` LAN address.

Panels appear in the session workspace **+** menu (for sessions on that
machine), on the machine page, and at `/machine/<machineId>/panel/<id>`.

An agent that needs a person (captcha, 2FA, QR code, OAuth consent) calls the
session tool `request_human({ reason, panel? })`: the task board shows the
session as blocked, a "Needs you" push goes out (click → the panel, or the
session), and an open session page shows a banner with **Open panel**. The same
reason within 60 s does not push twice. From scripts:

```bash
very-happy panels list | check
very-happy attention "Scan the QR code on the desktop" --panel desktop          # account notification
very-happy attention "Approve the OAuth page" --session <sessionId> --panel desktop
```

The reason is sent in clear to the relay like every push; keep secrets out of it.

On a server with the briefing board (B-766, `VH_OWNER_BOARD_ENABLED`), a CLI
that advertises `owner-board-v1` posts `request_human` as a **blocked** item on
the board instead: the server dedupes the same reason and pushes once, and the
item stays until it is resolved (no 60 s window, no loss on refresh). The task
board is still marked blocked for older web clients. An older server keeps the
push path above.

A team lead's turn that asks you to decide in prose ("需要你决定", "please
decide") without posting a board decision gets an **auto-detected** draft on the
board (never pushed). Turn it off per machine in `~/.happy/settings.json`:

```jsonc
"ownerBoardAutoDetect": false
```
