/**
 * `very-happy sessions` — inspect and control sessions on this machine (B-304).
 *
 * The automation counterpart to `spawn`/`send`: those start work, these let an
 * external agent layer see it and intervene. Same four operations the built-in
 * assistant already had over MCP, now reachable without being the assistant —
 * the shared transport lives in `@/sessions/sessionOps`.
 *
 *   very-happy sessions list [--all] [--tag <name>] [--limit <n>] [--json]
 *   very-happy sessions read <id> [--limit <n>] [--full] [--answer] [--users <n>] [--wait [--timeout <s>]] [--json]
 *   very-happy sessions stop <id> [--json]
 *   very-happy sessions archive <id> [--source <name>] [--json]
 *   very-happy sessions approve <id> <requestId> [--for-session] [--json]
 *   very-happy sessions deny <id> <requestId> [--reason <text>] [--json]
 *   very-happy sessions peers [--scope repo|cwd|machine|project] [--cwd <dir>] [--json]
 *   very-happy sessions message <id> <text> [--reply-to <msgId>] [--json]
 *   very-happy sessions wrapup <id...> [--template-file <f>] [--json]
 *   very-happy sessions handoff <from> --to <id> [--archive] [--note <t>] [--json]
 *
 * `wrapup` / `handoff` (B-915) are the CLI face of the `session_wrapup` /
 * `session_handoff` MCP tools (`@/wrapup/request`): one ordinary turn into
 * each session asking it to wrap up (the account template) or to hand its
 * work over to another existing session. Idempotent: a session already doing
 * it answers `running` and gets nothing new. Any machine of the account.
 *
 * `peers` / `message` (B-497) are the CLI face of the `session_peers` /
 * `session_message` MCP tools: who else is running here (same repo by
 * default, with the files each touched lately) and a message into one of
 * them that arrives tagged with the sender. Inside a managed session's shell
 * `HAPPY_SESSION_ID` makes that session the sender; otherwise the CLI is.
 *
 * Local first: the daemon's children plus the keys in ~/.happy/sessions.json.
 * A session another machine of the account spawned is reached through THAT
 * machine's daemon (B-506, `@/sessions/remoteSessionClient`): `read`,
 * `message`, `list --all` (foreign rows get filled in) and `peers --machine`
 * proxy the operation and this CLI never sees the key. The owning machine
 * must be online; `--machine <id>` names it, otherwise the online machines
 * are asked in turn. `list --all` still marks `decryptable` (this machine's
 * own key) and adds `readable` / `via` / `machine` for proxied rows.
 *
 * `approve` / `deny` answer a pending permission request the way the web's
 * permission card does (same RPC, same payload — `@/sessions/permissionOps`).
 * The payload is encrypted with the session key, so like `read` they need the
 * local key.
 *
 * Exit codes: 0 success, 1 anything else (bad args, unknown session, no local
 * key, transport failure). `stop` on a session the daemon is not running exits
 * 1 — a caller asking to stop something must be able to tell "stopped it" from
 * "there was nothing to stop". `approve`/`deny` on a request that is not
 * pending, or on a session with no wrapper online, also exit 1.
 *
 * The body returns its exit code and the one exit waits for stdout/stderr to
 * drain (`exitAfterFlush`): a `process.exit()` right after printing cut piped
 * `--json` output at the pipe capacity, exit code 0 (2026-10-29).
 */

import chalk from 'chalk'
import { exitAfterFlush } from '@/utils/exitAfterFlush'
import {
    archiveSession,
    DEFAULT_RECENT_LIMIT,
    listAccountSessions,
    listSessions,
    MAX_READ_LIMIT,
    readSessionTranscript,
    stopSession,
    TurnWaitTimeoutError,
    waitForTurnEnd,
    type AccountSessionSummary,
    type SessionSummary,
} from '@/sessions/sessionOps'
import { isRecentUsersCount, MAX_RECENT_USERS } from '@/sessions/userMessages'
import { resolvePermissionRequest, type PermissionVerdict } from '@/sessions/permissionOps'
import { isValidSessionId } from '@/assistant/ids'
import { cliPeerSelf, executeSessionPeerTool, listPeerSessions, sendPeerMessage, type PeerToolContext, type ProjectPeerListing, type SendPeerMessageResult } from '@/sessions/peerTools'
import { PEER_SCOPES, type PeerScope } from '@/sessions/repoIdentity'
import { readPersistedSessions } from '@/persistence'
import { resolve as resolvePath } from 'node:path'
import { readFileSync } from 'node:fs'
import { WRAPUP_TEMPLATE_MAX_CHARS } from '@slopus/happy-wire'
import { requestHandoff, requestWrapup, WRAPUP_UPGRADE_HINT, wrapupUpgradeNeeded, type BuiltinRequestResult } from '@/wrapup/request'
import { SESSION_WRAPUP_MAX_IDS } from '@/wrapup/report'
import {
    fillForeignAccountRows,
    listRemotePeers,
    listRemoteSessions,
    readRemoteTranscript,
    waitForRemoteTurnEnd,
} from '@/sessions/remoteSessionClient'

/** Machine ids are UUIDs the CLI minted (`randomUUID()`); accept the same URL-safe charset as session ids. */
const MACHINE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/

export type SessionsAction = 'list' | 'read' | 'stop' | 'archive' | 'approve' | 'deny' | 'peers' | 'message' | 'wrapup' | 'handoff' | 'help'

export interface SessionsCommandOptions {
    action: SessionsAction
    sessionId?: string
    /** approve / deny: the pending request being answered. */
    requestId?: string
    tag?: string
    limit?: number
    /** list: account-wide over REST instead of this machine's daemon + keys. */
    all: boolean
    /** list --all: keep rows the server has archived. */
    includeArchived: boolean
    /** approve: `approved_for_session` instead of a one-shot `approved`. */
    forSession: boolean
    /** deny: free-text reason forwarded to the wrapper. */
    reason?: string
    /** read: no per-entry truncation. */
    full: boolean
    /** read: include this many recent user messages. */
    users?: number
    /** read: print only the agent's reply to the latest prompt. */
    answer: boolean
    /** read: block until the latest turn has ended. */
    wait: boolean
    /** read --wait: give up after this many seconds (default 600). */
    timeoutSec?: number
    /** peers: repo (default) | cwd | machine. */
    scope?: PeerScope | 'project'
    /** peers: compute the scope from this directory instead of the process cwd. */
    cwd?: string
    /** message: the text to send. */
    text?: string
    /** message: id of the peer message being answered. */
    replyTo?: string
    /**
     * B-506: list / read / peers / message — the account machine to go
     * through. list: that machine's local listing; read / message: skip the
     * lookup and force the proxy path; peers: that machine's live sessions.
     */
    machine?: string
    /** wrapup: every session to ask (1-20). */
    sessionIds?: string[]
    /** wrapup: read the template from this file instead of the account's. */
    templateFile?: string
    /** handoff: the existing session that takes the work over. */
    to?: string
    /** handoff: the source archives itself after a confirmed delivery. */
    archive: boolean
    /** handoff: extra instruction appended to the request. */
    note?: string
    /** archive: who asks (B-933 server audit), e.g. `gc`, `harvest`. Default: `$HAPPY_ARCHIVE_SOURCE`, else `cli`. */
    source?: string
    json: boolean
}

const ARCHIVE_SOURCE_RE = /^[a-z][a-z0-9-]{0,31}$/

const ACTIONS: readonly SessionsAction[] = ['list', 'read', 'stop', 'archive', 'approve', 'deny', 'peers', 'message', 'wrapup', 'handoff']
const ACTIONS_NEEDING_ID: ReadonlySet<SessionsAction> = new Set(['read', 'stop', 'archive', 'approve', 'deny', 'message', 'handoff'])
const ACTIONS_NEEDING_REQUEST_ID: ReadonlySet<SessionsAction> = new Set(['approve', 'deny'])

/** Request ids are wrapper-generated (uuid / cuid-like). Bounded and URL-safe like session ids. */
const REQUEST_ID_RE = /^[a-zA-Z0-9_.:-]{1,128}$/

function defaultOptions(): SessionsCommandOptions {
    return { action: 'help', all: false, includeArchived: false, forSession: false, full: false, answer: false, wait: false, archive: false, json: false }
}

/** Pure argv parser (exported for tests). Throws on malformed input. */
export function parseSessionsArgs(args: string[]): SessionsCommandOptions {
    const options = defaultOptions()
    let actionSeen = false
    const positionals: string[] = []

    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--help' || arg === '-h') {
            return defaultOptions()
        } else if (arg === '--json') {
            options.json = true
        } else if (arg === '--all') {
            options.all = true
        } else if (arg === '--include-archived') {
            options.includeArchived = true
        } else if (arg === '--for-session') {
            options.forSession = true
        } else if (arg === '--full') {
            options.full = true
        } else if (arg === '--answer') {
            options.answer = true
        } else if (arg === '--wait') {
            options.wait = true
        } else if (arg === '--timeout') {
            const value = args[++i]
            if (value === undefined) throw new Error('--timeout requires a value')
            const parsed = Number(value)
            if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--timeout must be a positive number of seconds')
            options.timeoutSec = parsed
        } else if (arg === '--reason') {
            const value = args[++i]
            if (value === undefined) throw new Error('--reason requires a value')
            options.reason = value
        } else if (arg === '--scope') {
            const value = args[++i]
            if (value === undefined) throw new Error('--scope requires a value')
            if (value !== 'project' && !(PEER_SCOPES as readonly string[]).includes(value)) throw new Error(`--scope must be one of ${[...PEER_SCOPES, 'project'].join(', ')}`)
            options.scope = value as PeerScope | 'project'
        } else if (arg === '--cwd') {
            const value = args[++i]
            if (value === undefined) throw new Error('--cwd requires a value')
            options.cwd = value
        } else if (arg === '--reply-to') {
            const value = args[++i]
            if (value === undefined || value.trim() === '') throw new Error('--reply-to requires a value')
            options.replyTo = value
        } else if (arg === '--to') {
            const value = args[++i]
            if (value === undefined || !isValidSessionId(value)) throw new Error('--to requires a session id')
            options.to = value
        } else if (arg === '--archive') {
            options.archive = true
        } else if (arg === '--source') {
            const value = args[++i]
            if (value === undefined || !ARCHIVE_SOURCE_RE.test(value)) throw new Error('--source requires a lowercase name like `gc` ([a-z][a-z0-9-]{0,31})')
            options.source = value
        } else if (arg === '--note') {
            const value = args[++i]
            if (value === undefined || value.trim() === '') throw new Error('--note requires a value')
            options.note = value
        } else if (arg === '--template-file') {
            const value = args[++i]
            if (value === undefined || value.trim() === '') throw new Error('--template-file requires a path')
            options.templateFile = value
        } else if (arg === '--machine') {
            const value = args[++i]
            if (value === undefined || !MACHINE_ID_RE.test(value)) throw new Error('--machine requires a machine id')
            options.machine = value
        } else if (arg === '--tag') {
            const value = args[++i]
            if (value === undefined) throw new Error('--tag requires a value')
            options.tag = value
        } else if (arg === '--users') {
            const value = args[++i]
            if (value === undefined) throw new Error('--users requires a value')
            const parsed = Number(value)
            if (!isRecentUsersCount(parsed)) throw new Error(`--users must be an integer from 1 to ${MAX_RECENT_USERS}`)
            options.users = parsed
        } else if (arg === '--limit') {
            const value = args[++i]
            if (value === undefined) throw new Error('--limit requires a value')
            const parsed = Number(value)
            if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--limit must be a positive integer')
            options.limit = parsed
        } else if (arg.startsWith('-')) {
            throw new Error(`Unknown argument: ${arg}`)
        } else if (!actionSeen) {
            if (!(ACTIONS as readonly string[]).includes(arg)) {
                throw new Error(`Unknown action: ${arg} (expected ${ACTIONS.join(', ')})`)
            }
            options.action = arg as SessionsAction
            actionSeen = true
        } else {
            positionals.push(arg)
        }
    }

    if (!actionSeen) return defaultOptions()
    if (options.action === 'wrapup') {
        if (positionals.length === 0) throw new Error('wrapup requires at least one session id')
        if (positionals.length > SESSION_WRAPUP_MAX_IDS) throw new Error(`wrapup takes at most ${SESSION_WRAPUP_MAX_IDS} session ids per call`)
        for (const id of positionals) if (!isValidSessionId(id)) throw new Error(`Invalid session id: ${id}`)
        options.sessionIds = [...new Set(positionals)]
    }
    const expectedPositionals = options.action === 'wrapup' ? positionals.length : ACTIONS_NEEDING_REQUEST_ID.has(options.action) || options.action === 'message' ? 2 : ACTIONS_NEEDING_ID.has(options.action) ? 1 : 0
    if (positionals.length > expectedPositionals) {
        throw new Error(`Unexpected ${expectedPositionals > 0 ? 'extra ' : ''}argument: ${positionals[expectedPositionals]}`)
    }

    if (ACTIONS_NEEDING_ID.has(options.action)) {
        const id = positionals[0]
        if (id === undefined) throw new Error(`${options.action} requires a session id`)
        // Validate here so a mistyped id fails before any network call, and so
        // the id can never be interpolated into a URL unchecked.
        if (!isValidSessionId(id)) throw new Error(`Invalid session id: ${id}`)
        options.sessionId = id
    }
    if (options.action === 'message') {
        const text = positionals[1]
        if (text === undefined) throw new Error('message requires a session id and the text to send')
        if (text.trim() === '') throw new Error('message text is empty')
        options.text = text
    }
    if (ACTIONS_NEEDING_REQUEST_ID.has(options.action)) {
        const requestId = positionals[1]
        if (requestId === undefined) throw new Error(`${options.action} requires a session id and a request id`)
        if (!REQUEST_ID_RE.test(requestId)) throw new Error(`Invalid request id: ${requestId}`)
        options.requestId = requestId
    }

    if (options.action !== 'list') {
        if (options.tag !== undefined) throw new Error('--tag only applies to `sessions list`')
        if (options.all) throw new Error('--all only applies to `sessions list`')
        if (options.includeArchived) throw new Error('--include-archived only applies to `sessions list --all`')
    } else if (options.includeArchived && !options.all) {
        throw new Error('--include-archived only applies to `sessions list --all`')
    }
    if (options.forSession && options.action !== 'approve') throw new Error('--for-session only applies to `sessions approve`')
    if (options.reason !== undefined && options.action !== 'deny') throw new Error('--reason only applies to `sessions deny`')
    if (options.action !== 'read') {
        if (options.full) throw new Error('--full only applies to `sessions read`')
        if (options.answer) throw new Error('--answer only applies to `sessions read`')
        if (options.wait) throw new Error('--wait only applies to `sessions read`')
        if (options.users !== undefined) throw new Error('--users only applies to `sessions read`')
    }
    if (options.timeoutSec !== undefined && !options.wait) throw new Error('--timeout only applies to `sessions read --wait`')
    if (options.action !== 'peers') {
        if (options.scope !== undefined) throw new Error('--scope only applies to `sessions peers`')
        if (options.cwd !== undefined) throw new Error('--cwd only applies to `sessions peers`')
    }
    if (options.replyTo !== undefined && options.action !== 'message') throw new Error('--reply-to only applies to `sessions message`')
    if (options.action === 'handoff') {
        if (options.to === undefined) throw new Error('handoff requires --to <session id> (an existing session; to hand off to a new one, spawn it first)')
        if (options.to === options.sessionId) throw new Error('handoff: --to is the same session as <from>')
    } else {
        if (options.to !== undefined) throw new Error('--to only applies to `sessions handoff`')
        if (options.archive) throw new Error('--archive only applies to `sessions handoff`')
        if (options.note !== undefined) throw new Error('--note only applies to `sessions handoff`')
    }
    if (options.source !== undefined && options.action !== 'archive') throw new Error('--source only applies to `sessions archive`')
    if (options.templateFile !== undefined && options.action !== 'wrapup') throw new Error('--template-file only applies to `sessions wrapup`')
    if (options.machine !== undefined) {
        if (!MACHINE_ACTIONS.has(options.action)) throw new Error('--machine only applies to `sessions list|read|peers|message`')
        if (options.all) throw new Error('--machine cannot be combined with --all (--all already asks every online machine)')
    }
    return options
}

const MACHINE_ACTIONS: ReadonlySet<SessionsAction> = new Set(['list', 'read', 'peers', 'message'])

export const SESSIONS_HELP = `
${chalk.bold('very-happy sessions')} - Inspect and control sessions on this machine and, through their daemons, on the account's other machines (for automation)

${chalk.bold('Usage:')}
  very-happy sessions list [--all [--include-archived]] [--machine <id>] [--tag <name>] [--limit <n>] [--json]
  very-happy sessions read <id> [--machine <id>] [--limit <n>] [--full] [--answer]
                          [--users <n>] [--wait [--timeout <s>]] [--json]
  very-happy sessions stop <id> [--json]
  very-happy sessions archive <id> [--source <name>] [--json]
  very-happy sessions approve <id> <requestId> [--for-session] [--json]
  very-happy sessions deny <id> <requestId> [--reason <text>] [--json]
  very-happy sessions peers [--scope repo|cwd|machine|project] [--cwd <dir>] [--machine <id>] [--json]
  very-happy sessions message <id> <text> [--reply-to <msgId>] [--machine <id>] [--json]
  very-happy sessions wrapup <id...> [--template-file <f>] [--json]
  very-happy sessions handoff <from> --to <id> [--archive] [--note <text>] [--json]

${chalk.bold('Actions:')}
  list       Running sessions plus recently seen ones, newest first.
             With --all: every session on the account (newest 150, server
             REST), attention first. Rows this machine cannot decrypt are
             filled in by the online machine that spawned them (\`readable\`,
             \`via\`, \`machine\` in --json; \`decryptable\` stays "this
             machine's own key"); what no online machine holds shows only
             id / active / archived / timestamps / url.
             With --machine <id>: that machine's own listing (its daemon's
             children plus what it saw lately).
  read       The tail of a session as a role-tagged transcript, plus where
             the latest turn stands (\`turn\` in --json: ended, status and
             \`answer\` = the agent's reply to the latest prompt). A session
             another machine spawned is read through that machine's daemon.
             --users <n> includes 1–${MAX_RECENT_USERS} recent user messages, oldest first.
             JSON users entries contain seq (message sequence), at (Unix ms),
             sentFrom (client-reported source), localId (client message ID),
             ownerTyped (whether those values indicate manual typing), and
             text (up to 2000 characters, with truncated: true when cut).
             Missing at, sentFrom, and localId are null. sentFrom and
             ownerTyped describe client-reported provenance and provide no
             identity authentication. Older remote daemons omit users.
             senderAuth is recorded by the server from the credential that
             wrote the message, and the client cannot set it: "user" (the
             owner's live Web/App login), "machine" (CLI, daemon, agent or
             server), "shared" (another account on a shared session), null
             (older message or server). The owner typed it only when
             ownerTyped is true and senderAuth is "user". Still "user": a
             program driving the owner's signed-in browser or app, or one
             that read its stored token. Older remote daemons omit it.
             Both list and read carry \`backgroundTasks\` ({count, tasks[]}):
             async sub-agents / backgrounded commands still running after
             the turn ended — such a session is NOT idle (absent = the
             daemon or CLI is too old to report it).
             A forked session shows \`parent=<id>\` (\`parentSessionId\`,
             plus \`forkedFromMessageId\` for a fork from a message, in
             --json) in list, list --all and read.
  stop       SIGTERM the session's process via the local daemon.
  archive    Mark the session inactive server-side (it stays resumable).
  approve    Answer a pending permission request \`requestId\` with approve —
             the same RPC the web permission card sends. --for-session makes
             it \`approved_for_session\` (the card's "allow for this session").
  deny       Answer it with deny (optional --reason is shown to the agent).
  peers      Other live sessions on this machine and the files each edited in
             the last 30 minutes. Default scope \`repo\`: same git repository,
             including its other worktrees (\`sameWorktree\` says which share
             your checkout); \`cwd\`: same directory; \`machine\`: everything.
             With --machine <id>: the live sessions on that machine (scope
             \`machine\` unless --cwd names a directory there).
  message    Send <text> into a running session. It arrives tagged with the
             sender (the session named by VH_PEER_SESSION_ID when run from a
             managed session's shell, else this CLI) and tells the peer how to
             reply. A session another machine spawned is delivered through
             that machine's daemon, with this host named in the header.
             Refused for sessions that are not running, or terminal mirrors —
             except a session in the same project as the sender: there the
             message is kept server-side and read on its next turn
             (\`status: offline-stored\`, exit 0).
             \`delivered\` follows \`very-happy send\`: true only when a
             wrapper was attached before and after the POST (\`stored\` = it
             is on the server anyway).
  wrapup     Ask each session (up to ${SESSION_WRAPUP_MAX_IDS}) to wrap up (「收尾」) with the
             account's wrap-up template (Web: Settings → wrap-up), or with
             --template-file. Each gets one ordinary turn; the result lands as
             a card on the owner board, from which the session is archived.
             Nothing is archived by this command. Per session: \`queued\`,
             \`running\` (already wrapping up — nothing sent, safe to repeat)
             or \`error\` (e.g. not running).
  handoff    Ask <from> to hand its work over to --to (「交接给…」): it writes
             a summary with artifact paths and delivers it as a handoff
             message (any machine of the account). --archive: <from> archives
             itself, but only after a live session confirmed delivery. --to
             must be an existing session: to hand off to a new one, spawn it
             first (\`very-happy spawn\`), then run handoff.

${chalk.bold('Options:')}
  --all              list only: account-wide over REST instead of this
                     machine's daemon + local keys.
  --include-archived list --all only: also show server-archived rows.
  --tag <name>       list only: keep sessions carrying this origin tag (see
                     \`spawn --spawned-by\`). With --all only decryptable rows
                     can match.
  --limit <n>        list: how many NOT-running / not-attention sessions to
                     include (default ${DEFAULT_RECENT_LIMIT}; running and attention rows are
                     never cut). read: how many messages (default 20, max ${MAX_READ_LIMIT}).
  --full             read only: do not truncate entries (default caps each
                     line at 500 chars).
  --answer           read only: print just the agent's reply to the latest
                     prompt (the text after its last tool call), untruncated.
  --users <n>        read only: include up to n recent user messages
                     alongside the transcript or --answer.
  --wait             read only: block until the latest turn has ended
                     (claude / codex / pi), then read. Pairs with
                     \`spawn --prompt\` / \`send\` for "ask and collect".
  --timeout <s>      read --wait only: give up after <s> seconds (default 600).
  --for-session      approve only: approved_for_session instead of approved.
  --reason <text>    deny only: reason forwarded to the wrapper.
  --scope <s>        peers only: repo (default) | cwd | machine | project
                     (project = the other sessions of the calling session's
                     Very Happy project on any machine).
  --cwd <dir>        peers only: directory the scope is computed from
                     (default: the process cwd, or HAPPY_SESSION_ID's cwd).
  --reply-to <id>    message only: the peer message id being answered.
  --machine <id>     list / read / peers / message: go through this account
                     machine's daemon (its id as the web's machine list shows
                     it). read / message: skip the lookup across machines.
  --template-file <f> wrapup only: use this file as the template.
  --to <id>          handoff only: the session that takes the work over.
  --archive          handoff only: archive <from> after a confirmed delivery.
  --source <name>    archive only: who asks, kept in the server's archive audit
                     (e.g. gc, harvest; default $HAPPY_ARCHIVE_SOURCE, else cli).
  --note <text>      handoff only: extra instruction for <from>.
  --json             Machine-readable output.
  -h, --help         Show this help

${chalk.bold('Scope:')}
  Sessions this machine's daemon spawned are handled with the local key in
  ~/.happy/sessions.json (pruned after 14 days). Any other session of the
  account is handled by the daemon of the machine that spawned it: that
  machine must be online and on CLI ≥ 0.2.157, the operation runs there with
  its keys, and only the result travels back — this CLI never holds the
  account content key or another machine's session key. Without --machine
  the online machines are asked in turn which one holds the session.
  approve / deny / stop / archive remain local-only.

${chalk.bold('Exit codes:')}
  2  read --wait: the turn had not ended when --timeout ran out (the
     partial state is still printed)
  0  success (approve/deny: the wrapper acknowledged the verdict; check
     \`settled\` in --json to see whether the request has left the pending set;
     message: delivered, or kept for a same-project session's next turn;
     wrapup / handoff: every session answered queued or running)
  1  bad arguments, unknown session, no machine of the account holds it (or
     its machine is offline / too old), request not pending, session not
     online, or the operation failed (including \`stop\` on a session the
     daemon is not running)
`

function formatWait(ms: number): string {
    const minutes = Math.floor(ms / 60_000)
    if (minutes < 1) return `${Math.floor(ms / 1000)}s`
    if (minutes < 60) return `${minutes}m`
    return `${Math.floor(minutes / 60)}h${minutes % 60}m`
}

export function formatAccountSummaryLine(summary: AccountSessionSummary): string {
    const state = summary.attention
        ? '[attention]'
        : summary.live ? (summary.machine ? `[running on ${summary.machine.host}]` : '[running here]') : summary.active ? '[active elsewhere]' : summary.archived ? '[archived]' : '[idle]'
    const parts = [summary.id, state]
    if (!summary.readable) {
        parts.push('(not readable: no online machine holds its key)')
    } else {
        if (summary.machine) parts.push(`via=${summary.machine.host}`)
        if (summary.title) parts.push(`title="${summary.title}"`)
        if (summary.flavor) parts.push(`agent=${summary.flavor}`)
        if (summary.tags?.length) parts.push(`tags=${summary.tags.join(',')}`)
        if (summary.variant) parts.push(`variant=${summary.variant}`)
        if (summary.parentSessionId) parts.push(`parent=${summary.parentSessionId}`)
        if (summary.machineId) parts.push(`machine=${summary.machineId}`)
        if (summary.cwd) parts.push(`cwd=${summary.cwd}`)
        if (summary.backgroundTasks && summary.backgroundTasks.count > 0) parts.push(formatBackgroundTasks(summary.backgroundTasks))
        for (const request of summary.pending ?? []) {
            parts.push(`pending=${request.id}:${request.tool}${request.waitingMs !== undefined ? `(${formatWait(request.waitingMs)})` : ''}`)
        }
    }
    parts.push(summary.url)
    return parts.join(' ')
}

/**
 * JSON record for an approve/deny that was refused before any RPC was sent
 * (no local key, request not pending, session not found). Carries the same
 * identifying fields as the success record so a script can key on them.
 */
/**
 * B-646 follow-up: an offline-stored project message succeeded — it is kept
 * for the recipient's next turn — so it must not exit 1 like a refusal.
 */
export function peerMessageExitCode(result: Pick<SendPeerMessageResult, 'delivered' | 'status'>): 0 | 1 {
    return result.delivered || result.status === 'offline-stored' ? 0 : 1
}

/** B-915: `wrapup` / `handoff` exit 0 when every session took the request or is already doing it. */
export function builtinRequestExitCode(results: readonly Pick<BuiltinRequestResult, 'state'>[]): 0 | 1 {
    return results.length > 0 && results.every((r) => r.state !== 'error') ? 0 : 1
}

export function formatBuiltinResults(results: readonly BuiltinRequestResult[], upgradeNeeded: readonly string[] = []): string[] {
    return results.flatMap((r) => r.state === 'error'
        ? [`${r.sessionId} ${chalk.red('error')}: ${r.error ?? 'failed'}`]
        : [
            `${r.sessionId} ${r.deduped ? `${r.state} (this request id was already sent, nothing sent again)` : r.state === 'queued' ? 'queued' : 'running (already in progress, nothing sent)'}`,
            // B-915c: an older wrapper (no `wrapup-v1`) gets the turn but posts no card — the Web toast's hint.
            ...(r.state === 'queued' && upgradeNeeded.includes(r.sessionId) ? [`  ${chalk.yellow('hint')}: ${WRAPUP_UPGRADE_HINT}`] : []),
        ])
}

function readTemplateFile(path: string): string {
    const text = readFileSync(resolvePath(path), 'utf8')
    if (!text.trim()) throw new Error(`Template file ${path} is empty`)
    if (text.length > WRAPUP_TEMPLATE_MAX_CHARS) throw new Error(`Template file ${path} is longer than ${WRAPUP_TEMPLATE_MAX_CHARS} characters`)
    return text
}

export function permissionFailureRecord(sessionId: string, requestId: string, error: unknown): { sessionId: string; requestId: string; error: string } {
    return { sessionId, requestId, error: error instanceof Error ? error.message : String(error) }
}

/** B-507: `background=2(local_bash,local_agent)` — the count plus the task types, so a glance says what is still running. */
function formatBackgroundTasks(report: NonNullable<SessionSummary['backgroundTasks']>): string {
    const types = report.tasks.map((task) => task.type).filter(Boolean)
    return `background=${report.count}${types.length ? `(${types.join(',')})` : ''}`
}

export function formatSummaryLine(summary: SessionSummary): string {
    const parts = [summary.id, summary.live ? '[running]' : '[not running]']
    if (summary.title) parts.push(`title="${summary.title}"`)
    if (summary.flavor) parts.push(`agent=${summary.flavor}`)
    if (summary.tags?.length) parts.push(`tags=${summary.tags.join(',')}`)
    if (summary.variant) parts.push(`variant=${summary.variant}`)
    if (summary.parentSessionId) parts.push(`parent=${summary.parentSessionId}`)
    if (summary.cwd) parts.push(`cwd=${summary.cwd}`)
    if (summary.pid !== undefined) parts.push(`pid=${summary.pid}`)
    if (summary.backgroundTasks && summary.backgroundTasks.count > 0) parts.push(formatBackgroundTasks(summary.backgroundTasks))
    parts.push(summary.url)
    return parts.join(' ')
}

export async function handleSessionsCommand(args: string[]): Promise<never> {
    return exitAfterFlush(await runSessionsCommand(args))
}

/** The command itself; resolves to the exit code instead of exiting. */
async function runSessionsCommand(args: string[]): Promise<number> {
    let options: SessionsCommandOptions
    try {
        options = parseSessionsArgs(args)
    } catch (error) {
        console.error(chalk.red('Error:'), error instanceof Error ? error.message : String(error))
        console.error(`Run ${chalk.cyan('very-happy sessions --help')} for usage.`)
        return 1
    }

    if (options.action === 'help') {
        console.log(SESSIONS_HELP)
        return 0
    }

    try {
        if (options.action === 'list' && options.all) {
            // B-506: --tag is applied AFTER the foreign rows are filled in, so
            // a tag on another machine's session can match; the idle cap stays
            // the local listing's.
            const listed = await listAccountSessions({ recentLimit: options.tag ? 150 : options.limit, includeArchived: options.includeArchived })
            const fill = await fillForeignAccountRows(listed)
            let sessions = fill.rows
            if (options.tag) {
                const wanted = options.tag
                sessions = sessions.filter((summary) => summary.tags?.includes(wanted) === true)
                const recentLimit = Math.max(0, options.limit ?? DEFAULT_RECENT_LIMIT)
                let idleKept = 0
                sessions = sessions.filter((summary) => summary.attention || summary.live || idleKept++ < recentLimit)
            }
            if (options.json) {
                console.log(JSON.stringify({ sessions, scope: 'account', machines: { asked: fill.asked, skipped: fill.skipped } }))
            } else if (sessions.length === 0) {
                console.log(options.tag ? `No readable sessions tagged "${options.tag}" on this account.` : 'No sessions found on this account.')
            } else {
                for (const summary of sessions) console.log(formatAccountSummaryLine(summary))
                const foreign = sessions.filter((summary) => !summary.readable).length
                const filled = fill.asked.reduce((n, a) => n + a.filled, 0)
                if (filled > 0) {
                    console.log(chalk.dim(`${filled} session(s) read through their own machine's daemon (${fill.asked.filter((a) => a.filled > 0).map((a) => a.host ?? a.machineId).join(', ')}).`))
                }
                for (const asked of fill.asked.filter((a) => a.error)) console.log(chalk.dim(`machine ${asked.machineId}: ${asked.error}`))
                if (foreign > 0) {
                    const why = fill.skipped.length > 0 ? ` (${fill.skipped.map((s) => `${s.machineId}: ${s.reason}`).join('; ')})` : ''
                    console.log(chalk.dim(`${foreign} session(s) belong to a machine that is not reachable right now${why}.`))
                }
            }
            return 0
        }

        if (options.action === 'list' && options.machine) {
            const listing = await listRemoteSessions(options.machine, { tag: options.tag, limit: options.limit })
            const sessions = listing.sessions as SessionSummary[]
            if (options.json) {
                console.log(JSON.stringify({ sessions, machine: { id: listing.machineId, host: listing.host } }))
            } else if (sessions.length === 0) {
                console.log(options.tag ? `No sessions tagged "${options.tag}" on ${listing.host}.` : `No sessions found on ${listing.host}.`)
            } else {
                console.log(chalk.dim(`machine ${listing.host} (${listing.machineId})`))
                for (const summary of sessions) console.log(formatSummaryLine(summary))
            }
            return 0
        }

        if (options.action === 'list') {
            const sessions = await listSessions({ tag: options.tag, recentLimit: options.limit })
            if (options.json) {
                console.log(JSON.stringify({ sessions }))
            } else if (sessions.length === 0) {
                console.log(options.tag ? `No sessions tagged "${options.tag}" on this machine.` : 'No sessions found on this machine.')
            } else {
                for (const summary of sessions) console.log(formatSummaryLine(summary))
            }
            return 0
        }

        if (options.action === 'wrapup' || options.action === 'handoff') {
            const self = process.env.VH_PEER_SESSION_ID && isValidSessionId(process.env.VH_PEER_SESSION_ID) ? process.env.VH_PEER_SESSION_ID : undefined
            const results: BuiltinRequestResult[] = options.action === 'wrapup'
                ? await requestWrapup(options.sessionIds ?? [], {
                    ...(options.templateFile ? { template: readTemplateFile(options.templateFile) } : {}),
                    ...(self ? { self } : {}),
                })
                : [await requestHandoff({
                    from: options.sessionId as string, to: options.to as string,
                    archiveAfter: options.archive, ...(options.note ? { note: options.note } : {}),
                })]
            const upgradeNeeded = options.action === 'wrapup' ? await wrapupUpgradeNeeded(results) : []
            if (options.json) console.log(JSON.stringify(options.action === 'wrapup' ? { results: results.map((r) => upgradeNeeded.includes(r.sessionId) ? { ...r, upgradeHint: WRAPUP_UPGRADE_HINT } : r) } : results[0]))
            else for (const line of formatBuiltinResults(results, upgradeNeeded)) console.log(line)
            return builtinRequestExitCode(results)
        }

        if (options.action === 'peers' || options.action === 'message') {
            const cwd = options.cwd ? resolvePath(options.cwd) : process.cwd()
            const persisted = readPersistedSessions()
            const context: PeerToolContext = { self: () => cliPeerSelf(process.env, cwd, persisted), readPersisted: () => persisted }
            if (options.action === 'peers' && options.scope === 'project') {
                // B-645: the project's sessions on any machine, from server-side presence.
                // Identity = the calling session (VH_PEER_SESSION_ID inside a managed shell).
                const self = cliPeerSelf(process.env, cwd, persisted)
                const listing = await executeSessionPeerTool('session_peers', { scope: 'project' }, context) as ProjectPeerListing
                if (options.json) console.log(JSON.stringify(listing))
                else if (!listing.project) console.log(`Not in a project (${self.sessionId}).`)
                else if (listing.peers.length === 0) console.log(`No other sessions in project "${listing.project.name}".`)
                else for (const peer of listing.peers) console.log([peer.sessionId, `[${peer.state ?? '?'}]`, peer.title ? `title="${peer.title}"` : '', peer.agent ? `agent=${peer.agent}` : '', peer.machine ? `machine=${peer.machine}` : '', peer.doing ? `doing="${peer.doing}"` : '', peer.url].filter(Boolean).join(' '))
                return 0
            }
            if (options.action === 'peers') {
                const scope = options.scope === 'project' ? undefined : options.scope
                const listing = options.machine
                    ? await listRemotePeers(options.machine, { ...(scope ? { scope } : {}), ...(options.cwd ? { cwd: options.cwd } : {}) })
                    : await listPeerSessions(context, scope ?? 'repo')
                if (options.json) {
                    console.log(JSON.stringify(listing))
                } else if (listing.peers.length === 0) {
                    console.log(`No other live sessions in scope "${listing.scope}"${listing.self.repoRoot ? ` (repo ${listing.self.repoRoot})` : ''}${'host' in listing ? ` on ${listing.host}` : ''}.`)
                } else {
                    if ('host' in listing) console.log(chalk.dim(`machine ${String(listing.host)} (${String((listing as { machineId?: string }).machineId)})`))
                    for (const peer of listing.peers) {
                        const parts = [peer.sessionId, `[${peer.kind === 'mirror' ? 'terminal' : 'running'}]`]
                        if (peer.title) parts.push(`title="${peer.title}"`)
                        if (peer.flavor) parts.push(`agent=${peer.flavor}`)
                        if (peer.cwd) parts.push(`cwd=${peer.cwd}${peer.sameWorktree ? '' : ' (other worktree)'}`)
                        parts.push(peer.url)
                        console.log(parts.join(' '))
                        for (const edit of peer.edits) console.log(chalk.dim(`    ${edit.tool} ${edit.path} (${Math.round((Date.now() - edit.at) / 60_000)}m ago)`))
                    }
                }
                return 0
            }
            const target = options.sessionId as string
            try {
                const result = await sendPeerMessage(context, { to: target, body: options.text as string, replyTo: options.replyTo, ...(options.machine ? { machineId: options.machine } : {}) })
                if (options.json) console.log(JSON.stringify(result))
                else if (result.delivered) console.log(`Message ${result.messageId} delivered to ${target}${result.machine ? ` on ${result.machine.host}` : ''}\n${result.url}`)
                else if (result.status === 'offline-stored') console.log(`Message ${result.messageId} ${result.note ?? 'stored'} (${target} is not running; same project)\n${result.url}`)
                else console.error(chalk.yellow('Not delivered:'), result.error ?? `session is ${result.status}`, result.stored ? '(stored server-side, unread)' : '')
                return peerMessageExitCode(result)
            } catch (error) {
                if (options.json) console.log(JSON.stringify({ delivered: false, to: target, error: error instanceof Error ? error.message : String(error) }))
                throw error
            }
        }

        const sessionId = options.sessionId as string

        if (options.action === 'read') {
            let timedOut = false
            const local = !options.machine && readPersistedSessions()[sessionId] !== undefined
            let result: Awaited<ReturnType<typeof readSessionTranscript>> & { machine?: { id: string; host: string }; truncated?: boolean }
            const transcriptOptions = { full: options.full, ...(options.users !== undefined ? { users: options.users } : {}) }
            if (local) {
                if (options.wait) {
                    try {
                        await waitForTurnEnd(sessionId, { timeoutMs: (options.timeoutSec ?? 600) * 1000 })
                    } catch (error) {
                        if (!(error instanceof TurnWaitTimeoutError)) throw error
                        timedOut = true
                        console.error(chalk.yellow('Timeout:'), error.message)
                    }
                }
                result = await readSessionTranscript(sessionId, options.limit ?? 20, transcriptOptions)
            } else {
                // B-506: the owning machine's daemon reads (and, with --wait, is polled).
                const readOptions = { limit: options.limit ?? 20, ...transcriptOptions, ...(options.machine ? { machineId: options.machine } : {}) }
                let remote: Awaited<ReturnType<typeof readRemoteTranscript>>
                if (options.wait) {
                    const timeoutMs = (options.timeoutSec ?? 600) * 1000
                    const waited = await waitForRemoteTurnEnd(sessionId, { ...readOptions, timeoutMs })
                    remote = waited.read
                    if (waited.timedOut) {
                        timedOut = true
                        console.error(chalk.yellow('Timeout:'), `Session ${sessionId} on ${remote.host}: the latest turn did not end within ${Math.round(timeoutMs / 1000)}s`)
                    }
                } else {
                    remote = await readRemoteTranscript(sessionId, readOptions)
                }
                const { machineId, host, ...rest } = remote
                result = { ...rest, machine: { id: machineId, host } }
            }
            if (options.json) {
                console.log(JSON.stringify(options.answer ? {
                    sessionId, turn: result.turn,
                    ...(result.machine ? { machine: result.machine } : {}),
                    ...(result.users !== undefined ? { users: result.users } : {}),
                } : result))
            } else if (options.answer) {
                if (result.turn.answer.length > 0) console.log(result.turn.answer)
                else console.error(chalk.dim('(the agent has not replied to the latest prompt yet)'))
            } else {
                console.log(formatSummaryLine(result.summary) + (result.machine ? chalk.dim(` machine=${result.machine.host}`) : ''))
                console.log(`--- last ${result.messageCount} message(s)${result.truncated ? ' (truncated to fit the RPC budget)' : ''} ---`)
                console.log(result.transcript.length > 0 ? result.transcript : '(no readable conversation content in this range)')
                const turn = result.turn
                console.log(chalk.dim(`--- latest turn: ${turn.ended ? `ended (${turn.status ?? 'unknown'})` : 'running'}${turn.error ? ` — ${turn.error}` : ''} ---`))
            }
            if (!options.json && result.users !== undefined) {
                console.log('--- Recent user messages ---')
                for (const user of result.users) {
                    const at = user.at === null ? '?' : new Date(user.at).toISOString()
                    const text = Array.from(user.text).slice(0, 80).join('')
                    const auth = user.senderAuth !== undefined ? ` senderAuth=${JSON.stringify(user.senderAuth)}` : ''
                    console.log(`#${user.seq} ${at} sentFrom=${JSON.stringify(user.sentFrom)} ownerTyped=${user.ownerTyped}${auth} ${JSON.stringify(text)}`)
                }
            }
            return timedOut ? 2 : 0
        }

        if (options.action === 'stop') {
            const stopped = await stopSession(sessionId)
            if (!stopped) {
                // Not an "already fine" case: the caller asked to stop something
                // and nothing was stopped. Exit 1 so a script can tell.
                if (options.json) console.log(JSON.stringify({ sessionId, stopped: false }))
                console.error(chalk.red('Error:'), `Session ${sessionId} is not among the daemon's running sessions.`)
                return 1
            }
            if (options.json) console.log(JSON.stringify({ sessionId, stopped: true }))
            else console.log(`Stopped ${sessionId}`)
            return 0
        }

        if (options.action === 'approve' || options.action === 'deny') {
            const requestId = options.requestId as string
            const verdict: PermissionVerdict = options.action === 'approve'
                ? { kind: 'approve', forSession: options.forSession }
                : { kind: 'deny', reason: options.reason }
            let result: Awaited<ReturnType<typeof resolvePermissionRequest>>
            try {
                result = await resolvePermissionRequest(sessionId, requestId, verdict, {
                    // T-014: a rate refusal waits (bounded) before re-sending;
                    // say so on stderr so the wait does not look like a hang.
                    onRateLimited: ({ attempt, waitMs, serverError }) => {
                        console.error(chalk.yellow('Rate limited:'), `${serverError} — waiting ${Math.ceil(waitMs / 1000)}s before retry ${attempt}`)
                    },
                })
            } catch (error) {
                // Pre-check refusals (no local key / not pending / not found)
                // throw before any RPC. Like `stop`, a --json caller still gets
                // a record on stdout rather than an empty string + exit 1.
                if (options.json) console.log(JSON.stringify(permissionFailureRecord(sessionId, requestId, error)))
                throw error
            }
            if (result.outcome.status !== 'acknowledged') {
                if (options.json) console.log(JSON.stringify(result))
                const hint = result.outcome.status === 'rate-limited'
                    ? ` — the request is still pending; re-run in ~${Math.ceil(result.outcome.retryAfterMs / 1000)}s`
                    : ''
                console.error(chalk.red('Error:'), `${options.action} of ${requestId} on ${sessionId} was not delivered (${result.outcome.status}): ${result.outcome.message}${hint}`)
                return 1
            }
            if (options.json) {
                console.log(JSON.stringify(result))
            } else {
                const verb = options.action === 'approve' ? 'Approved' : 'Denied'
                console.log(`${verb} ${requestId} on ${sessionId} (${result.payload.decision})${result.settled ? '' : ' — wrapper acknowledged, but the request was still listed as pending when we stopped waiting'}`)
            }
            return 0
        }

        // B-933: the server audit tells scripted archives (GC, harvest) from people.
        const envSource = process.env.HAPPY_ARCHIVE_SOURCE
        await archiveSession(sessionId, { source: options.source ?? (envSource && ARCHIVE_SOURCE_RE.test(envSource) ? envSource : 'cli') })
        if (options.json) console.log(JSON.stringify({ sessionId, archived: true }))
        else console.log(`Archived ${sessionId}`)
        return 0
    } catch (error) {
        console.error(chalk.red('Error:'), error instanceof Error ? error.message : String(error))
        return 1
    }
}
