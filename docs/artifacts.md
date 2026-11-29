# Artifacts

An **artifact** is a page an agent publishes for you: a report, a dashboard, a
small tool, a diagram. It is stored (encrypted) in your account, so you can open
it from any device even when the machine that made it is off, keep its history,
and share it with a link when you choose.

Supported files: HTML (its scripts run, in a sandbox), Markdown, SVG and images
(PNG, JPEG, GIF, WebP).

Artifacts need CLI 0.2.235 or newer and a server with artifact support. On an
older server the Web hides every artifact entry and the agent is told
"this Very Happy server does not support artifacts yet"; nothing is published.

## How an agent publishes

In a managed session (Claude, Codex, Gemini and other ACP agents, pi) the agent
has three MCP tools:

| Tool | What it does |
|---|---|
| `artifact_publish` | Publish a file (`path` relative to the session folder; optional `title`, `kind`). Pass `artifact_id` to publish a new version of an existing artifact. |
| `artifact_get` | Read an artifact or one of its versions (content cut at 64 KB). |
| `artifact_list` | List this session's artifacts (`session_only: false` lists all). |

Anywhere else — dsh, a terminal agent, a script — use the CLI:

```bash
very-happy artifact publish report.html --title "Weekly report"
very-happy artifact publish report.html --id <artifactId>   # new version
very-happy artifact get <id> [--version <n>] [--out <file>]
very-happy artifact list [--session | --all]
very-happy artifact versions <id>
```

`publish` always ends with the line `artifact: <id> v<n>`; when an agent runs it
in a session, the Web turns that line into the same chat card as the MCP tool.
Every command takes `--json`. Exit codes: 0 ok, 1 bad argument or file, 2 server
error (the error code is printed), 3 version conflict that survived one retry.

Ask for an artifact when you want something to keep, open away from the machine
or share; for a quick look at a local file the agent uses `open_preview`
instead.

## Where to find them

- **Chat card**: after a publish, the conversation shows a card with the title,
  version, type and size, and **Open** / **Share**.
- **Side panel**: on desktop the artifact opens in the session's right-hand
  panel. Its header has the version menu, full screen, share, copy link, rename,
  delete and a link back to the session that made it.
- **Session Artifacts tab**: every artifact published from this session.
- **`/artifacts`**: all your artifacts, newest first (sidebar → More →
  Artifacts, or search for it with `Command/Ctrl+K`). Title search runs in your
  browser after decryption.
- **Phone**: tapping a card opens `/artifacts/<id>` full screen; the header
  folds into the title and a `⋯` menu.

## Versions

Every publish to the same artifact adds a version; the newest **20** are kept
and older ones are removed automatically. Pick an older version from the version
menu. Renaming does not create a version. Each artifact is at most 6 MB of
original content per version.

## Sharing

An artifact is **private**: only you, signed in on any of your devices, can see
it. Agents cannot share it.

To share, open it and choose **Share** in the Web:

- **Scope**: always the latest version (default), or one fixed version.
- **Expiry**: 1, 7 or 30 days (default 30) or never.
- The link looks like `/a/<linkId>#<secret>`. The secret is shown **once**; the
  server only stores its hash. Anyone holding the link sees the whole content —
  the panel says so before creating it.
- Up to 5 active links per artifact. **Settings → Shared → Artifact links**
  lists them all with how often each was opened (anonymous opens are recorded
  as a hashed IP and a bot flag, de-duplicated over 10 minutes, kept 90 days).
- **Revoke** any link at any time. An open public page checks the link every
  10 seconds and clears itself once the link stops working.

What a link answers:

| Situation | Result |
|---|---|
| Link valid | The page |
| Unknown link or wrong secret | 404 |
| Artifact deleted (its links go with it) | 404 |
| Link revoked or expired | 410 |
| Link fixed to a version that has been pruned | 410 |

Public pages are served with `noindex`, `no-referrer` and `no-store`, and are
rate limited per IP.

## Safety

- **Sandboxed rendering**: every artifact renders in `/artifact-frame.html`, a
  sandboxed frame with an opaque origin. Its scripts cannot read your login,
  cookies, storage or the app page, and cannot navigate the app away.
- **No network**: the page cannot `fetch`, use XHR or WebSockets, or submit
  forms anywhere. It cannot store data either; what it shows is what the agent
  published.
- **Scripts only from allowed CDNs**: inline scripts and styles, plus
  `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, `unpkg.com` and `esm.sh` (fonts
  also from Google Fonts). Self-hosters can change the list with
  `AGENT_ARTIFACT_FRAME_CDN` (`host` or `+host` adds, `-host` removes).
  Images may load from any `https:` address, so a page can still tell that it
  was opened (a tracking pixel).
- **Markdown, SVG and images** are rendered without running any script: raw
  HTML in Markdown is escaped, and SVG is shown as an image.
- **Anti-phishing bar**: a public page always sits under a fixed bar from Very
  Happy naming who shared it and saying it is not an official Very Happy page
  and that you should not enter passwords in it.
- Agents are told never to put secrets, tokens, internal addresses or personal
  data into an artifact. Check before you create a public link: the server does
  not mask anything.

## Limits

| Limit | Value |
|---|---|
| Size of one version | 6 MB of original content (images count their raw bytes) |
| Title | 200 characters |
| Per account | 1,000 artifacts and 256 MB, old versions included |
| Writes | 120 per minute per account |
| Versions kept | 20 per artifact |
| Active public links | 5 per artifact |

These are separate from the old `/v1` artifact quota. When the account is full
the agent says so; delete old artifacts in `/artifacts`.

Self-hosters can change them with `MAX_AGENT_ARTIFACTS_PER_ACCOUNT`,
`MAX_AGENT_ARTIFACT_BYTES_PER_ACCOUNT`,
`MAX_AGENT_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE` and
`AGENT_ARTIFACT_VERSIONS_KEPT` (1–100).

**What agents cannot do**

- **Delete**: there is no tool or CLI command, and the server refuses delete
  from machine and session credentials. Delete only in the Web (viewer header
  → Delete). Deleting removes every version and every link.
- **Create or revoke public links**: Web only, same server check.
- **Update an artifact published on another machine**, unless that machine
  holds the account key. A machine signed in with the legacy login, or with an
  `agent.key` of the same account, can add versions to any artifact. Any other
  machine can only add versions to artifacts it published itself (it keeps
  their keys in `~/.happy/artifacts/keys.json`); for one published elsewhere it
  publishes a **new** artifact and the agent is told the new id. `artifact_get`
  on such an artifact reports that this machine cannot decrypt it — open it in
  the Web.

Team workers may publish and read artifacts; their `artifact_list` is limited to
their own session.

Archiving a session keeps its artifacts. Deleting a session keeps them too; they
stay in `/artifacts` without a source session.

## Relation to the old `/v1/artifacts`

The server has long had a `/v1/artifacts` API used by an older client feature.
It is unchanged: same routes, events, storage and quota. Artifacts described
here are a separate system (`/v2/artifacts`, their own tables and quota).
Existing `/v1` artifacts are not migrated and do not appear in the Artifacts
pages.

## See also

- [API](api.md#artifacts-v2) for the `/v2/artifacts` routes and error codes.
- [Encryption](encryption.md#artifacts-v2) for how artifact keys are wrapped.
- `very-happy skill artifacts` for the guidance agents follow.
