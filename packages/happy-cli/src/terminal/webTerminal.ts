import { codingAgentFromProcessTree } from './agentProcess';
import { piSessionNameFromTitle } from './terminalTitleSuggest';
import { classifyAgentPane, type CodingAgentKind } from './agentStatus';
/**
 * Web terminal manager (daemon side).
 *
 * ── Architecture (Stage 1: daemon-authoritative screen) ──────────────────────
 * Each web terminal is a long-lived daemon session object that owns the screen
 * state, so client reconnect/redraw no longer relies on tmux redrawing on
 * re-attach. A session holds:
 *   1. a node-pty attached to a BACKGROUND tmux session `vh-<id>` (the pty is
 *      just tmux's single stable client; the tmux session holds the process);
 *   2. an `@xterm/headless` Terminal — every pty output chunk is `.write()` into
 *      it, so the daemon always has the authoritative screen + scrollback;
 *   3. a monotonic output `seq` (incremented per emitted chunk);
 *   4. a bounded ring buffer of recent `{ seq, data }` chunks, used to replay
 *      only the gap after a brief client disconnect instead of a full snapshot.
 *
 * On (re)subscribe (`open`), the daemon returns either a REPLAY (the client's
 * `fromSeq..now` is still covered by the ring → send just the missing chunks) or
 * a SNAPSHOT (serialize the headless screen, bounded scrollback). The pty is NOT
 * recreated on re-subscribe — the browser connecting/disconnecting is pure
 * subscribe/unsubscribe against the daemon buffer. This is what kills the old
 * single-client redraw jitter: the daemon keeps exactly one steady tmux client;
 * it no longer creates/destroys a tmux client on every browser open/close.
 *
 * Cross-browser survival: closing the web view only marks the session as having
 * no subscribers; the pty (and headless buffer) live on. An idle reaper detaches
 * the pty only when it has no subscribers AND has been idle past the timeout
 * (tmux stays alive → reopening reattaches instantly). MAX_LIVE_SESSIONS still
 * LRU-evicts to protect the system PTY pool.
 *
 * Transport: raw bytes are relayed base64 over the (TLS) socket through the
 * server, consistent with the server-trusted model. open/input/resize/close are
 * driven from apiMachine; live output is pushed via the injected emit callback.
 * If tmux isn't installed we fall back to the login shell directly (no local
 * attach / no background survival, but the terminal still works).
 *
 * ── List push (Stage 2: daemon-driven terminal list) ─────────────────────────
 * The manager also runs ONE internal list-tracking loop (startListTracking):
 * every tick it rebuilds the cross-device list (tmux membership + @vh_title
 * follow + agent classification + activity) and fires the callback only when
 * the list SIGNATURE changed (terminalListSignature — activityAt quantized so
 * raw output alone can't turn it into a metronome). Event kicks (open / kill /
 * exit / rename / live OSC title via headless onTitleChange) refresh within
 * LIST_KICK_DEBOUNCE_MS instead of waiting for the tick. apiMachine writes each
 * changed list into daemonState.webTerminals, which the server persists and
 * broadcasts — clients consume the push instead of polling `list-terminals`
 * (the RPC remains for old clients; both return the same item shape).
 *
 * ── Realtime activity (Stage 3: ephemeral `terminal-activity`) ───────────────
 * The list push above is the DURABLE lane and is deliberately coarse: one push
 * costs a full daemonState encrypt + CAS + DB write + broadcast, so activity
 * only participates in its signature at 60s granularity — which meant a
 * terminal that was merely PRINTING could take up to a minute to float to the
 * top of the sidebar. Stage 3 adds a second, ephemeral lane for exactly that
 * one number: `terminal-activity` frames carrying `[{ id, activityAt }]`,
 * relayed by the server to the account's web clients and stored nowhere. Fed
 * by the live pty stream (leading-edge throttled to ~1s) and by the tracking
 * tick (which is the only observer of COLD sessions' tmux activity). Emitted
 * only when a value actually moved, so an idle machine sends nothing at all.
 * The 60s bucket stays exactly as it is — the two lanes have different jobs.
 */
import * as pty from 'node-pty';
import { planTerminalRestore, TERMINAL_ID_RE } from './terminalRestore';
import { USER_SESSIONS_FORMAT, parseUserSessions, attachStartupCommand, isSafeTmuxSessionName, isVhSessionName, TMUX_SESSION_ID_RE, type UserTmuxSession } from './userTmuxSessions';
import { VH_TMUX_SOCKET_ENV } from './tmuxSocket';
import { locateClaudeConversation } from '@/agentHome';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
// Headless xterm: a DOM-free Terminal that accumulates the authoritative screen
// + scrollback from the pty stream. addon-serialize reads that buffer back out
// as a replayable escape sequence for snapshots (works headless — buffer only).
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';
import { logger } from '@/ui/logger';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync, existsSync, statSync, accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { ControlClient } from './controlClient';
import {
    buildCaptureBatch,
    parsePaneState,
    assembleRestore,
    type CaptureKey,
    type PaneState,
} from './captureAssembly';
import { SnapshotStore } from './snapshotStore';
import { createOutputCoalescer, type OutputCoalescer } from './outputCoalescer';
import { unescapeOctal } from './controlModeDecoder';
import { encodeTerminalWrite, buildPastePlan, toControlStdin } from './sendKeysEncoding';
import { configuration } from '@/configuration';
import { TerminalNotifyTracker, type TerminalNotification } from './terminalNotify';
import { TerminalAgentHookStore } from './agentHookStore';
import { INTERRUPT_CHECK_DELAYS_MS } from './agentHookStatus';
import { ClaudeVersionCache, removeTerminalHookSettings, sweepStaleTerminalHookSettings, withTerminalHooks } from './terminalHookSettings';
import type { AgentObservation } from './agentStatus';
import {
    sanitizeLiveSnapshot,
    serializeLiveSnapshot,
    liveSnapshotChanged,
    pickMirrorForTerminal,
    type LiveTerminalInfo,
    type MirrorLookupSession,
} from './liveTerminals';
import { readPersistedSessions, readSettings } from '@/persistence';
import {
    selectAutoRestore,
    resolveAutoRestoreConfig,
    autoRestoreSummary,
    markAutoRestored,
    type AutoRestoreCandidate,
    type AutoRestorePlan,
} from './autoRestore';
import {
    appendClosedTerminal,
    pruneClosedAgainstLive,
    sanitizeClosedTerminals,
    type ClosedTerminalRecord,
} from './closedTerminals';
import { scrubTmuxClientEnv, tmuxArgs } from './tmuxSocket';
import { directTerminalItems, type DirectTerminalInfo } from './directTerminals';
import { ScrollbackCheckpointer } from './scrollbackCheckpoint';
import { withArchivedScrollback } from './scrollbackArchive';

// ── Kill tombstones ──────────────────────────────────────────────────────────
// A deleted terminal's id is remembered here so that a STALE CLIENT (an old
// bundle in a forgotten tab/PWA speaking the legacy create-or-attach dialect)
// can never resurrect it: terminal ids are randomly generated at creation, so
// a "create" request for a previously-killed id can only come from a stale
// client replaying history — refuse it. (Field incident 2026-08-13: a phone
// PWA resurrected a deleted terminal twice; the web-side stale-bundle reload
// only helps clients new enough to carry it.)
export const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function tmuxKillVerified(
    kill: { error?: unknown },
    probe: { status: number | null, error?: unknown },
): boolean {
    return !kill.error && !probe.error && typeof probe.status === 'number' && probe.status !== 0;
}

/** Prune expired entries (pure; exported for tests). */
export function pruneTombstones(
    map: Record<string, number>,
    now: number,
    ttlMs: number = TOMBSTONE_TTL_MS,
): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, at] of Object.entries(map)) {
        if (typeof at === 'number' && now - at < ttlMs) out[id] = at;
    }
    return out;
}

function tombstoneFile(): string {
    return join(configuration.happyHomeDir, 'terminal-tombstones.json');
}

function loadTombstones(): Record<string, number> {
    try {
        const raw = JSON.parse(readFileSync(tombstoneFile(), 'utf8'));
        return pruneTombstones(raw && typeof raw === 'object' ? raw : {}, Date.now());
    } catch {
        return {};
    }
}

function saveTombstones(map: Record<string, number>): void {
    try {
        mkdirSync(configuration.happyHomeDir, { recursive: true });
        writeFileSync(tombstoneFile(), JSON.stringify(pruneTombstones(map, Date.now())));
    } catch (e) {
        logger.debug(`[WEB TERMINAL] tombstone save failed: ${e}`);
    }
}

// ── Closed-terminal records (B-084) ─────────────────────────────────────────
// Persisted next to the tombstones with the same storage manners. Pure list
// rules (newest-first / dedupe / cap 20 / prune-against-live) live in
// closedTerminals.ts; here is only the file I/O.
function closedTerminalsFile(): string {
    return join(configuration.happyHomeDir, 'closed-terminals.json');
}

function loadClosedTerminals(): ClosedTerminalRecord[] {
    try {
        return sanitizeClosedTerminals(JSON.parse(readFileSync(closedTerminalsFile(), 'utf8')));
    } catch {
        return [];
    }
}

function saveClosedTerminals(list: ClosedTerminalRecord[]): void {
    try {
        mkdirSync(configuration.happyHomeDir, { recursive: true });
        writeFileSync(closedTerminalsFile(), JSON.stringify(list));
    } catch (e) {
        logger.debug(`[WEB TERMINAL] closed-terminals save failed: ${e}`);
    }
}

// ── Live-terminal snapshot (B-149) ───────────────────────────────────────────
// The {title,cwd} cache that closure detection diffs against, mirrored to disk
// so a daemon restart (or a reboot, which kills the tmux server too) can still
// tell what was running. Pure rules in liveTerminals.ts; here only file I/O.
function liveTerminalsFile(): string {
    return join(configuration.happyHomeDir, 'live-terminals.json');
}

function loadLiveSnapshot(): Map<string, LiveTerminalInfo> {
    try {
        return sanitizeLiveSnapshot(JSON.parse(readFileSync(liveTerminalsFile(), 'utf8')), Date.now());
    } catch {
        return new Map();
    }
}

function saveLiveSnapshot(map: ReadonlyMap<string, LiveTerminalInfo>): void {
    try {
        mkdirSync(configuration.happyHomeDir, { recursive: true });
        writeFileSync(liveTerminalsFile(), JSON.stringify(serializeLiveSnapshot(map)));
    } catch (e) {
        logger.debug(`[WEB TERMINAL] live-terminals save failed: ${e}`);
    }
}

export interface OpenTerminalOptions {
    /** Client-owned id → tmux session `vh-<id>`. Reusing it re-subscribes to the
     *  same live session (state survives). Omitted → a fresh random id. */
    terminalId?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
    /** Reconnect hint: the last output seq the client already applied. If the
     *  ring buffer still covers `fromSeq..now`, we replay just the gap instead
     *  of a full snapshot. */
    fromSeq?: number;
    /** One-shot command to run ONLY when this open genuinely CREATES the
     *  terminal (a fresh tmux session / fresh shell) — never on re-attach or
     *  re-subscribe. Injected as literal keys (`send-keys -l`) + a separate
     *  Enter, so tmux never parses the command's content. Empty/absent → run
     *  nothing (old clients simply don't send the field). */
    startupCommand?: string;
    /** Catch-up from a viewer that already holds a subscription (visibility /
     *  reconnect refresh) — do NOT count it as a new subscriber. Old clients
     *  never send it (legacy = every open counts, conservative). Implies
     *  `attachOnly`. */
    resub?: boolean;
    /** B-121 capability declaration: the client understands the LINES channel
     *  (content byte stream + paged history + its own scrollback). Absent →
     *  the client is an old web/app and gets the v1 response shape verbatim.
     *  The daemon's OUTPUT side is one stream either way — only the shape of
     *  this response and of the history transport differ. */
    streamMode?: 'lines';
    /** Attach to an EXISTING terminal only — never create the tmux session.
     *  Sent by every new-web open except the fresh-create navigation, so a
     *  deleted terminal can't be resurrected by a lingering screen's catch-up
     *  or a refresh on its URL (`open` throws 'terminal-gone' instead). Old
     *  clients never send it (legacy = create-or-attach). */
    attachOnly?: boolean;
    /** B-273: open this NEW terminal attached to the user's own tmux session
     *  (`id` = tmux `#{session_id}` like `$3`, `name` for the cross-check and
     *  the title). Validated BEFORE the vh session is created; on failure the
     *  open throws 'tmux-session-gone' and nothing is created. Ignored on
     *  re-attach/resub (like startupCommand); takes precedence over
     *  `startupCommand`. Old daemons ignore the field (web gates on the
     *  daemonState.tmuxSessions flag anyway). */
    attachTmux?: { id: string; name: string };
    /** B-868: put the NEW terminal in this Very Happy project (`@vh_project`).
     *  Create-only like startupCommand; an invalid id is ignored. Old daemons
     *  ignore the field (the web gates on daemonState.terminalProjects). */
    projectId?: string;
    /** B-878: a VIEW-ONLY share viewer (sent only by the server's share
     *  broker). Implies `attachOnly`, and the open must never change the
     *  pane's size: an already-open terminal keeps its geometry (no
     *  `refresh-client -C`), a cold attach declares the tmux window's CURRENT
     *  size instead of the requested one. Old daemons ignore the field (the
     *  broker gates on daemonState.terminalViewOnly). */
    viewOnly?: boolean;
    /** B-878: the share grant this open came through (server broker only). A
     *  view-only grant is remembered per terminal so input / resize the broker
     *  tags with it are dropped here too — a second layer behind the server. */
    shareGrantId?: string;
}

/** Result of (re)subscribing to a terminal.
 *  - `snapshot`: full screen restore — client does `reset()` + `write(data)`.
 *  - `replay`:   only the chunks after `fromSeq` — client applies each in seq
 *                order (dedup by seq), no reset. */
export type OpenTerminalResult = {
    terminalId: string;
    tmuxSession?: string;
    /** Current output seq at the moment of subscribe; the client's new baseline. */
    seq: number;
    /** Echoed capability (B-121). Present ⇒ this response is a LINES response
     *  and the daemon is streaming pane content, so the client owns scrollback.
     *  Absent ⇒ v1 shape, byte-for-byte what an old web expects. The client
     *  latches this per mount: a daemon that changes generation mid-session
     *  (vh-update, rollback) forces a full remount rather than a hot switch. */
    streamMode?: 'lines';
    /** Lines + snapshot only: handle for pulling the DEEP history through
     *  `terminal-history`. The inline `data` is just the shallow screen. */
    snapshotId?: string;
    /** Lines + snapshot only: how many pages the deep history has (0 = none). */
    totalPages?: number;
    /** Lines + snapshot only: was the pane on its alternate screen? The client
     *  needs this BEFORE the deep rebuild lands to pick the right scroll lane. */
    alternateOn?: boolean;
    /** Lines only: the pane's AUTHORITATIVE geometry at capture time (B-124).
     *  A lines client wraps lines itself, so it must render at the width the
     *  application inside the pane believes it has — otherwise a TUI's
     *  "erase N rows and repaint" lands on the wrong row and leaves a duplicate
     *  status line behind. Live changes arrive in-band (OSC 6121); this field
     *  is the value a freshly mounting client starts from. */
    paneCols?: number;
    paneRows?: number;
    /** B-273: echoed when this open created the terminal attached to a user
     *  tmux session — the web treats its absence on an attach request as
     *  "this daemon does not support attach" (daemon downgraded under a
     *  cached capability flag). */
    attachedTmux?: { id: string; name: string };
    /** B-878: echoed when the open honoured `viewOnly` (the pane was not
     *  resized; `paneCols`/`paneRows` carry the size the viewer renders at). */
    viewOnly?: boolean;
} & (
    | { mode: 'snapshot'; data: string }
    | { mode: 'replay'; chunks: Array<{ seq: number; data: string }> }
);

/** One page of a held history snapshot, or the single failure the client
 *  handles (`expired` → keep the shallow screen, retry the open once). */
export type TerminalHistoryPage =
    | { page: number; totalPages: number; data: string }
    | { expired: true };

/** Contract string the web matches on when a capture batch never answered —
 *  same convention as `terminal-gone`. Never fail silently into a terminal
 *  that stays "connecting" forever. */
export const TERMINAL_OPEN_TIMEOUT = 'terminal-open-timeout';

type EmitFn = (event: string, payload: any) => void;

interface OutputChunk {
    seq: number;
    /** base64 of the raw pty bytes, ready to relay as-is. */
    data: string;
}

// A web-terminal pty is just tmux's single stable client; the tmux SESSION holds
// the real process, so a pty is disposable (reopening reattaches). We bound live
// ptys so orphaned ones — sessions no browser is watching — can't accumulate and
// exhaust the system PTY pool (kern.tty.ptmx_max ~511 → node-pty
// `posix_spawnp failed` → black screen).
// B-121: the tmux path no longer holds a pty at all — a control-mode client is
// a plain pipe child, so kern.tty.ptmx_max stopped being the binding constraint
// and the cap rose 24 → 48. It did NOT go away: every live terminal still costs
// one tmux child + a headless xterm (HEADLESS_SCROLLBACK lines) + a 2MB ring, so
// unbounded growth remains unacceptable. The no-tmux fallback still spawns a
// real pty and is bounded by the same number.
const MAX_LIVE_SESSIONS = 48;          // hard cap; LRU-evict oldest-touched beyond this
const SESSION_IDLE_MS = 20 * 60 * 1000; // reap clients with no subscriber + idle 20 min
const REAP_INTERVAL_MS = 5 * 60 * 1000;

/** Ring-buffer cap per terminal. Bounds memory for reconnect replay; once the
 *  gap exceeds this we fall back to a full snapshot instead. 2MB lets a longer /
 *  higher-throughput blip still replay the delta (cheap) instead of resending a
 *  full snapshot, at a bounded per-session cost. */
const RING_MAX_BYTES = 2 * 1024 * 1024;

/** Scrollback lines included in a snapshot serialize(). Bounds snapshot size so
 *  a huge accumulated history can't blow up the transport / the client's main
 *  thread on restore. 300 aligns with VS Code's restore depth — the headless
 *  buffer keeps far more (HEADLESS_SCROLLBACK); we just don't ship it all on a
 *  cold restore. */
const SNAPSHOT_SCROLLBACK = 300;

/** Headless scrollback retained in the daemon's authoritative buffer. Larger than
 *  the snapshot cap so recent history survives, but still bounded per session. */
const HEADLESS_SCROLLBACK = 5000;

/** Per-probe tmux subprocess timeout — a wedged tmux must never stall the
 *  sidebar's periodic `list-terminals` poll. */
const TMUX_PROBE_TIMEOUT_MS = 1500;

/**
 * ── List tracking (daemon-side push) ─────────────────────────────────────────
 * Cadence of the ONE internal list refresh: tmux membership + titles + agent
 * classification, computed once per tick regardless of how many clients are
 * connected (the old model re-probed per client per 10s poll). 10s keeps the
 * needs_input notification latency of the old poll while making the cost
 * client-count-independent; event kicks (title change, open/kill/exit,
 * rename) refresh sooner.
 */
const LIST_TRACK_INTERVAL_MS = 10_000;

/** Debounce for event kicks so a burst (e.g. several OSC title updates in one
 *  claude turn) coalesces into one refresh+push. */
const LIST_KICK_DEBOUNCE_MS = 250;

/**
 * activityAt granularity inside the list SIGNATURE. Continuous pty output
 * would otherwise change the snapshot every tick and turn the "push only on
 * change" contract into a 10s metronome of daemonState writes. Quantized to
 * 60s buckets: a busy terminal pushes at most once a minute for activity
 * alone; any real change (title/agent/membership) still pushes immediately —
 * and carries the EXACT activityAt (only the signature is quantized).
 *
 * ⚠️ This bucket protects the PERSISTED lane and must stay coarse — one
 * daemonState write is a full-state encrypt + CAS(expectedVersion) RPC + a
 * server DB write + a broadcast; making it 1s would turn every busy machine
 * into a metronome hammering the database. Sub-second freshness is NOT its
 * job: that belongs to the ephemeral `terminal-activity` channel below, which
 * costs one tiny un-persisted socket frame. Division of labour:
 *   • daemonState.webTerminals = the durable snapshot (membership, titles,
 *     cwd, agentState, coarse activity) — survives offline machines, reload,
 *     and cold clients;
 *   • terminal-activity = "this id moved, now" — fire-and-forget, never
 *     stored, only ever used to float a row in the sidebar.
 */
export const ACTIVITY_SIGNATURE_BUCKET_MS = 60_000;

/**
 * ── Realtime activity channel (ephemeral) ────────────────────────────────────
 * Throttle for the `terminal-activity` event on the PTY feeder. LEADING edge:
 * the first pty chunk after an idle gap emits immediately (that's the "I just
 * talked to it" case the whole channel exists for), then at most one frame per
 * window while output keeps flowing. No output ⇒ no timer, no frame — an idle
 * machine costs exactly zero.
 *
 * NOTE this bounds the pty feeder, not the total: the tracking tick's own
 * emitActivity (which is what covers COLD sessions) does not wait on this
 * window, it only resets it. So a program that both prints and rewrites its
 * OSC title — Claude Code's TUI does exactly that — can produce a few frames a
 * second via the 250ms kick debounce. That is fine and deliberate: the frames
 * are tiny, and the web coalesces them into at most ONE reorder per second,
 * which is the number that actually matters for the user.
 */
export const ACTIVITY_EVENT_THROTTLE_MS = 1_000;

/** One realtime activity increment. Deliberately the smallest possible shape:
 *  an id already visible in the terminal relay envelope, plus a clock
 *  reading. No title, no cwd, no bytes — nothing the durable (encrypted)
 *  daemonState lane is responsible for. */
export interface TerminalActivityUpdate {
    id: string;
    activityAt: number;
}

/**
 * Which ids moved FORWARD since the last emission. Only strictly-newer values
 * are reported (activity is monotonic per terminal — a tmux poll returning an
 * older `#{session_activity}` than the live pty's `lastOutputAt` must never
 * un-float a row), and an unchanged map yields an empty array so the caller
 * can skip the frame entirely. Pure; unit-tested.
 */
export function diffTerminalActivity(
    lastEmitted: Record<string, number>,
    current: Record<string, number>,
): TerminalActivityUpdate[] {
    const out: TerminalActivityUpdate[] = [];
    for (const [id, at] of Object.entries(current)) {
        if (!Number.isFinite(at) || at <= 0) continue;
        if (at > (lastEmitted[id] ?? 0)) out.push({ id, activityAt: at });
    }
    return out;
}

/**
 * Deadline for a whole capture batch (spec D1: on expiry the open fails with
 * TERMINAL_OPEN_TIMEOUT rather than hanging the client on "connecting").
 * Generous on purpose — a busy tmux server answering a 5000-line capture on a
 * loaded machine is slow, not broken.
 */
const CAPTURE_TIMEOUT_MS = 10_000;

/**
 * Size of a `%layout-change` layout string: `@0 b25d,80x24,0,0,0 …`. The first
 * `<cols>x<rows>` in the layout is the window size. Pure; unit-tested.
 * Returns undefined for anything unparseable (the headless simply keeps its
 * current geometry — a wrong resize is worse than a missed one).
 */
export function parseLayoutSize(args: string): { cols: number; rows: number } | undefined {
    // `@0 b25d,80x24,0,0,0 …` — a single-pane window's layout starts with the
    // WINDOW size, which is also the pane's. A split window nests each pane's
    // own size inside `{…}` / `[…]`, and we follow the FIRST pane (spec D1
    // single-pane declaration), so take the first size after the brace when
    // there is one.
    const brace = /[{[]/.exec(args);
    const scope = brace ? args.slice(brace.index) : args;
    const m = /(\d+)x(\d+)/.exec(scope) ?? /(\d+)x(\d+)/.exec(args);
    if (!m) return undefined;
    const cols = Number(m[1]);
    const rows = Number(m[2]);
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 2 || rows < 2) return undefined;
    return { cols, rows };
}

/**
 * ── In-band geometry (B-124) ────────────────────────────────────────────────
 * The v2 channel ships the pane's own bytes, so the CLIENT decides where lines
 * wrap. A TUI that repaints by "move up N rows and erase" (ink — Claude Code's
 * renderer) computes N from the width IT sees, i.e. the tmux PANE width. The
 * moment the browser's width differs, N is wrong and the previous status line
 * survives the erase — the user sees the spinner twice. Measured: replaying one
 * real Claude stream captured at a 100-column pane shows one footer at 100
 * columns and TWO at 80 or 60.
 *
 * So the pane's geometry is authoritative and the client must adopt it — and it
 * must adopt it AT THE RIGHT POINT IN THE STREAM, or the bytes produced around
 * a resize get wrapped at the wrong width anyway (that is the "it happens while
 * I resize the window" half of the bug). An out-of-band event cannot express
 * that ordering; a marker inside the byte stream can, and it rides the existing
 * seq/ring/replay machinery for free.
 *
 * Private OSC 6121 (= B-121, the batch that introduced the channel):
 *   ESC ] 6121 ; <cols> ; <rows> BEL
 * Unknown OSC codes are ignored by every terminal that does not know them, so
 * an old web (or the daemon's own headless) just drops it.
 */
export const GEOMETRY_OSC_CODE = 6121;

export function geometryMarker(cols: number, rows: number): Buffer {
    return Buffer.from(`\x1b]${GEOMETRY_OSC_CODE};${Math.max(2, Math.floor(cols))};${Math.max(2, Math.floor(rows))}\x07`, 'ascii');
}

/** Timeout for the synchronous `tmux new-session -d` in open(). More generous
 *  than the probe timeout: the very first session may also have to boot the
 *  tmux server. On timeout we just fall back to the pty script's `-A` create
 *  (terminal still works; startup injection is skipped). */
const TMUX_CREATE_TIMEOUT_MS = 5000;

/** Max accepted startup-command length; anything longer is dropped (it's a
 *  one-liner setting, not a script hose). */
const STARTUP_COMMAND_MAX_LEN = 2000;

/**
 * Validate/normalize a client-supplied startup command. Returns undefined for
 * anything that must NOT be injected: non-strings (old/foreign clients),
 * blank strings (the "disabled" setting value), or absurd lengths. Embedded
 * newlines are collapsed to spaces — the setting is a single command line, and
 * a literal \n key would otherwise execute each fragment separately.
 * Pure function (unit-tested without tmux).
 */
export function normalizeStartupCommand(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const cmd = raw.replace(/[\r\n]+/g, ' ').trim();
    if (cmd.length === 0 || cmd.length > STARTUP_COMMAND_MAX_LEN) return undefined;
    return cmd;
}

/**
 * The exact tmux argv vectors (no shell involved anywhere) that inject a
 * startup command into a just-created session:
 *  1. `send-keys -l -- <cmd>`: `-l` sends the argument LITERALLY — tmux does
 *     not interpret key names, `;` command separators, or format expansion —
 *     and `--` guards a command starting with `-`. The whole command is one
 *     argv element, so the shell's own quoting/escaping is out of the picture
 *     too (we spawn tmux directly, not via `sh -c`).
 *  2. a separate `send-keys Enter` (key name, NOT literal) to run it.
 * Target is `=<session>:` — `=` forces an exact session-name match (a bare
 * name is a prefix match: `vh-abc` could hit `vh-abc1`) and the trailing `:`
 * selects the session's current pane. NOTE the colon is required: tmux (3.6)
 * rejects a bare `=name` when the command expects a pane target
 * ("can't find pane") — verified empirically.
 * Pure function (unit-tested without tmux).
 */
/** Gap between two auto-restores (B-150): six claude TUIs starting at once
 *  fight over CPU/IO and the first one's node startup dominates. Serial with a
 *  breather is slower in wall-clock and much kinder to a just-booted machine. */
export const AUTO_RESTORE_STAGGER_MS = 2000;

export function startupInjectionArgs(tmuxSession: string, command: string): string[][] {
    return [
        ['send-keys', '-t', `=${tmuxSession}:`, '-l', '--', command],
        ['send-keys', '-t', `=${tmuxSession}:`, 'Enter'],
    ];
}

/**
 * Coarse state of the agent (Claude Code) inside a web terminal, surfaced in
 * the sidebar. Optional everywhere: probing is best-effort and the field is
 * simply omitted when detection fails or times out.
 *  - working:     Claude Code is actively running a turn.
 *  - needs_input: a permission / choice / plan-approval dialog is waiting.
 *  - idle:        Claude Code is up but sitting at its input box.
 *  - shell:       plain shell, no agent TUI detected.
 */
export type AgentState = 'working' | 'needs_input' | 'idle' | 'shell';

/** One terminal in the cross-device list — the shape `list-terminals` returns
 *  AND the shape pushed through daemonState.webTerminals (identical on
 *  purpose: poll and push describe the same thing). */
export interface TerminalListItem {
    id: string;
    title?: string;
    /** Always present in new daemon output; optional for old persisted state. */
    tags?: string[];
    /** B-868: the Very Happy project (`@vh_project`); new daemons always send
     *  it, null = none. Ownership and display only — nothing is injected. */
    projectId?: string | null;
    cwd?: string;
    createdAt?: number;
    activityAt?: number;
    agentState?: AgentState;
    agentKind?: CodingAgentKind;
    agentObservedAt?: number;
    /** Mirror reconcile (design v3): stricter "claude is really here" gate (its
     *  own TUI footer/dialog present) — daemon-internal, NOT pushed to web and
     *  NOT part of the list signature. Only this may trigger mirror adopt (which
     *  re-opens the B-107 input gate); `agentState` alone would false-positive
     *  on a bare `node` process. */
    claudeConfident?: boolean;
    /** Terminal mirror (B-105): shadow session id of the hand-typed claude
     *  running inside this terminal (set via the daemon's mirror resolver).
     *  The web shows the xterm ↔ structured toggle when present. */
    mirrorSessionId?: string;
    /** B-150: this terminal was AUTO-RESTORED after a restart (ms epoch) — the
     *  tmux session and the processes inside it are new, only the directory and
     *  the claude conversation carried over. The web badges it until the user
     *  opens it once; the mark is daemon-local and never persisted. */
    restoredAt?: number;
    /** B-265: `@vh_title_manual` is set — carried into close records so a
     *  restore can put the flag back (old webs ignore it). */
    manual?: boolean;
    /** B-273: this terminal was opened to attach the user's tmux session of
     *  this NAME (`@vh_attach`). Carried into close records so a manual
     *  restore re-attaches; old webs ignore it. */
    attachTmux?: string;
    /** B-287: the pane's real geometry from the same list-sessions read.
     *  Daemon-internal (not in the signature): it feeds the persisted snapshot
     *  and close records so a cold restore recreates the session at the size
     *  it last had. */
    paneCols?: number;
    paneRows?: number;
    /** B-486: a direct-pty shell (no tmux). Listed from the daemon's own
     *  session map; dies with the daemon, so the web marks it non-restorable.
     *  Old webs ignore it. */
    direct?: boolean;
}

/** What the close/gap bookkeeping remembers per live terminal (B-084/B-265). */
type SeenTerminalInfo = { title?: string; cwd?: string; tags?: string[]; manual?: boolean; attachTmux?: string; projectId?: string; cols?: number; rows?: number };
function seenInfoOf(t: TerminalListItem): SeenTerminalInfo {
    return { title: t.title, cwd: t.cwd, tags: t.tags, manual: t.manual, attachTmux: t.attachTmux, ...(t.projectId ? { projectId: t.projectId } : {}), ...seenGeometry(t.paneCols, t.paneRows) };
}
/** `{cols, rows}` when both are known, else nothing — keeps records free of
 *  `undefined` keys (they are persisted verbatim and diffed by field). */
function seenGeometry(cols: number | undefined, rows: number | undefined): { cols: number; rows: number } | Record<string, never> {
    return cols !== undefined && rows !== undefined ? { cols, rows } : {};
}

/**
 * Canonical change signature of a terminal list. Two lists with the same
 * signature must not trigger a push. Order-insensitive (sorted by id);
 * `activityAt` participates only at ACTIVITY_SIGNATURE_BUCKET_MS granularity
 * (see that constant). Pure; unit-tested.
 */
export function terminalListSignature(items: TerminalListItem[]): string {
    const canon = [...items]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((t) => [
            t.id,
            t.title ?? '',
            t.tags ?? [],
            t.cwd ?? '',
            t.createdAt ?? 0,
            Math.floor((t.activityAt ?? 0) / ACTIVITY_SIGNATURE_BUCKET_MS),
            t.agentState ?? '',
            t.agentKind ?? '',
            Math.floor((t.agentObservedAt ?? 0) / 10_000),
            // B-105: a mirror binding appearing/disappearing MUST push the
            // list, or the web never learns the toggle became available.
            t.mirrorSessionId ?? '',
            t.attachTmux ?? '',
            t.direct ? 1 : 0,
            // B-868: moving a terminal between projects must push at once.
            t.projectId ?? '',
        ]);
    return JSON.stringify(canon);
}

/** The list signature plus the host's tmux availability (B-486): the push
 *  carries `terminalHost`, so a flip must count as a change. */
function hostListSignature(items: TerminalListItem[]): string {
    return `${isTmuxAvailable() ? 'tmux' : 'no-tmux'}|${terminalListSignature(items)}`;
}

// B-512: pure list-sessions format/parsers live in ./sessionListFormat (see there).
import {
    LIST_FIELD_SEP,
    LIST_SESSIONS_FORMAT,
    SHELL_COMMANDS,
    TERMINAL_TAGS_MAX_BYTES,
    TERMINAL_TAG_MAX_COUNT,
    TERMINAL_TAG_MAX_LENGTH,
    deriveAutoTitle,
    parseSessionListLine,
    parseTerminalTags,
    validateTerminalTags,
} from './sessionListFormat';
import { validateTerminalProjectId } from './terminalProject';
export {
    LIST_FIELD_SEP,
    LIST_SESSIONS_FORMAT,
    TERMINAL_TAGS_MAX_BYTES,
    TERMINAL_TAG_MAX_COUNT,
    TERMINAL_TAG_MAX_LENGTH,
    deriveAutoTitle,
    parseSessionListLine,
    parseTerminalTags,
    validateTerminalTags,
} from './sessionListFormat';
export type { SessionListLine } from './sessionListFormat';

/**
 * Classify a tmux pane into an AgentState from its current foreground command
 * (`#{pane_current_command}`) and the tail of its visible text (capture-pane).
 * Pure function so the heuristics are unit-testable without tmux.
 *
 * Priority: needs_input > working > idle > shell. Dialog markers only count
 * inside the last 15 non-blank-trimmed lines so a "Do you want" merely quoted
 * in scrolled-by output doesn't misfire. Returns undefined when nothing is
 * recognizable (e.g. vim/htop in the pane) — callers omit the field then.
 */
export function classifyPane(currentCommand: string, tail: string): AgentState | undefined {
    return classifyAgentPane(currentCommand, tail).agentState;
}

/** B-547: a probe result as the hook-fusion input — undefined when the
 *  probe itself failed (no observation stamp), so a live hook record is not
 *  overruled by "nothing recognizable". */
function screenObservation(probe: { agentState?: AgentState; agentKind?: CodingAgentKind; agentObservedAt?: number }): AgentObservation | undefined {
    if (probe.agentObservedAt === undefined) return undefined;
    return { agentKind: probe.agentKind, agentState: probe.agentState };
}

/**
 * Does a `#{pane_current_command}` (or node-pty foreground name) look like the
 * Claude Code process? Real-world quirk: Claude Code's pane_current_command
 * shows up as its bare VERSION string (argv0 is versioned, e.g. "2.1.228"),
 * not "claude"/"node" — so a version-like command counts too. "node" is
 * included for the bundled CLI. Pure; unit-tested.
 */
export function looksLikeClaudeCommand(currentCommand: string): boolean {
    const cmd = (currentCommand || '').trim().replace(/^-/, '').toLowerCase();
    return cmd === 'claude' || cmd === 'node' || /^\d+\.\d+(\.\d+)?$/.test(cmd);
}

/**
 * Mirror reconcile (design v3): a STRICTER "claude is really here" signal than
 * `agentState !== 'shell'`. Used only to gate mirror ADOPT/REACTIVATE, which
 * re-opens the B-107 paste-input gate — so it must not fire on a bare `node`
 * script (which `looksLikeClaudeCommand` matches) or a generic `(y/n)` prompt
 * from some other CLI. True ONLY for Claude Code's own TUI strings:
 * permission/choice dialogs, the running footer, and the idle input-box footer.
 * An idle claude at its prompt always shows an idle footer, so a genuinely
 * stuck-but-live terminal still self-heals; a non-claude foreground never does.
 * Pure; unit-tested.
 */
export function isClaudeConfident(tail: string): boolean {
    const lines = tail.replace(/\r/g, '').split('\n').map((l) => l.trimEnd());
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const text = lines.join('\n');
    const last15 = lines.slice(-15).join('\n');
    return (
        last15.includes('Do you want')
        || last15.includes('Would you like to proceed')
        || /^[\s│]*[❯>]\s*1\.\s/m.test(last15)
        || text.includes('esc to interrupt')
        || text.includes('? for shortcuts')
        || text.includes('bypass permissions on')
        || text.includes('⏵⏵')
    );
}

/**
 * Decide how to scroll a tmux pane for a client wheel gesture, mirroring the
 * semantics tmux itself applies to mouse wheels:
 *  - pane already in copy-mode → keep scrolling copy-mode;
 *  - inner app is fullscreen AND asked for mouse reporting (`alternate_on` +
 *    `mouse_any_flag`, e.g. the Claude Code TUI ≥2.1.226) → synthesize SGR
 *    wheel events straight into the pane. Arrow keys are WRONG for these
 *    apps: in Claude's input box Up/Down walk history / move the cursor —
 *    the wheel is the only "scroll" input they understand. (The web client
 *    filters mouse-tracking from its own xterm, so the app never gets wheel
 *    events any other way.) Verified on claude 2.1.228: wheel events scroll
 *    the transcript regardless of coordinates (input-box row included).
 *  - inner app is fullscreen WITHOUT mouse reporting but looks like Claude
 *    Code (older TUI versions / CLAUDE_CODE_DISABLE_MOUSE) → PageUp/PageDown,
 *    its documented fullscreen scroll keys (half a screen per press — count
 *    is converted lines→pages). Arrow keys are the trap here: they open the
 *    input box's history browser ("History n/n"), the exact "wheel edits my
 *    prompt history" complaint. Verified on 2.1.228 with mouse disabled.
 *  - inner app is fullscreen without mouse reporting (vim/less default) →
 *    forward arrow keys so the APP scrolls (content isn't in pane history);
 *  - otherwise scrolling UP enters copy-mode (with -e: auto-exits when
 *    scrolled back to the bottom); scrolling DOWN at the bottom is a no-op.
 *    This is also the path a classic-renderer Claude Code takes (alt off →
 *    its transcript lives in tmux history; see CLAUDE_CLASSIC_RENDERER_ENV).
 * Pure so the decision table is unit-testable without tmux.
 * `lines > 0` = scroll up (into history), `lines < 0` = scroll down.
 */
export function planScrollAction(
    paneInMode: boolean,
    alternateOn: boolean,
    paneWantsMouse: boolean,
    lines: number,
    claudeLike = false,
    paneRows = 24,
    /** B-273: the pane runs a nested `tmux` client (an attached user
     *  session). Wheel events must go to THAT tmux as SGR mouse: with its
     *  `mouse on` it scrolls its own copy-mode; with `mouse off` it swallows
     *  them silently (verified) — whereas arrow keys would land in whatever
     *  runs inside (the B-121 bug class). */
    nestedTmux = false,
):
    | { kind: 'copy-scroll'; dir: 'up' | 'down'; count: number }
    | { kind: 'mouse-wheel'; dir: 'up' | 'down'; count: number }
    | { kind: 'page-keys'; key: 'PPage' | 'NPage'; count: number }
    | { kind: 'keys'; key: 'Up' | 'Down'; count: number }
    | { kind: 'none' } {
    // Bound a single step so a burst can't wedge tmux with a huge -N.
    const count = Math.min(Math.abs(Math.trunc(lines)), 200);
    if (count === 0) return { kind: 'none' };
    const up = lines > 0;
    if (paneInMode) return { kind: 'copy-scroll', dir: up ? 'up' : 'down', count };
    if (alternateOn && (paneWantsMouse || nestedTmux)) return { kind: 'mouse-wheel', dir: up ? 'up' : 'down', count };
    if (alternateOn && claudeLike) {
        // PageUp/PageDown scroll half the viewport per press → convert lines
        // to pages, always at least one so a small flick still moves.
        const halfPage = Math.max(1, Math.floor(paneRows / 2));
        const pages = Math.max(1, Math.round(count / halfPage));
        return { kind: 'page-keys', key: up ? 'PPage' : 'NPage', count: pages };
    }
    if (alternateOn) return { kind: 'keys', key: up ? 'Up' : 'Down', count };
    if (up) return { kind: 'copy-scroll', dir: 'up', count };
    return { kind: 'none' }; // down at the live bottom — nowhere to go
}

/**
 * Hex byte arguments for `tmux send-keys -H`: `count` SGR mouse-wheel events
 * (WheelUp = `CSI < 64;x;y M`, WheelDown = 65) aimed at the pane's center
 * cell (SGR coordinates are 1-based). One flat byte list → ONE send-keys
 * invocation delivers the whole burst. `-H` bypasses tmux key-name parsing,
 * so the pane receives the raw escape bytes exactly as a terminal would send
 * them. Pure; unit-tested.
 */
export function sgrWheelHexBytes(dir: 'up' | 'down', count: number, paneWidth: number, paneHeight: number): string[] {
    const x = Math.max(1, Math.floor(paneWidth / 2));
    const y = Math.max(1, Math.floor(paneHeight / 2));
    const seq = `\x1b[<${dir === 'up' ? 64 : 65};${x};${y}M`;
    const bytes: string[] = [];
    for (let i = 0; i < count; i++) {
        for (const ch of seq) bytes.push(ch.charCodeAt(0).toString(16).padStart(2, '0'));
    }
    return bytes;
}

/**
 * ── Classic-renderer Claude Code in web terminals ────────────────────────────
 * Claude Code's fullscreen TUI (default since ~2.1.2xx) draws on the pane's
 * ALTERNATE screen: the transcript lives only inside the app, tmux history
 * never accumulates, and "scroll back to read earlier output" exists solely
 * as app-internal scrolling (synthetic SGR wheel / PageUp) — fragile across
 * claude versions (pre-mouse fullscreen builds turn wheel→arrow-keys into
 * input-history walking). Claude Code ships an official escape hatch:
 * CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1 selects the classic renderer
 * (https://code.claude.com/docs/en/fullscreen.md). Verified on 2.1.228 under
 * tmux 3.6b: alternate_on stays 0, the transcript flows CLEANLY into tmux
 * history (no repeated frames), pane_title/OSC auto-titles still work, and
 * the existing copy-mode wheel path (frozen view while reading, auto-exit at
 * bottom, browser-native selection) reviews the whole transcript.
 *
 * So every NEWLY CREATED web-terminal session gets this env var injected via
 * `new-session -e` (tmux ≥3.2; create-only — ignored on `-A` attach, verified).
 * It only sets the default: a user can still opt back into fullscreen with
 * `/tui fullscreen` inside claude, which lands on the SGR wheel path above.
 * NOTE the tmux window option `alternate-screen off` is NOT a substitute: the
 * fullscreen renderer then repaints in place and NOTHING ever enters history
 * (verified — history_size stays 0), which would break scrolling entirely.
 */
export const CLAUDE_CLASSIC_RENDERER_ENV = 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1';

/** Does this `tmux -V` output support `new-session -e VAR=value` (tmux ≥3.2)?
 *  Dev builds report "tmux next-X.Y" / "tmux master". Pure; unit-tested. */
export function tmuxSupportsNewSessionEnv(versionOutput: string): boolean {
    if (/master/i.test(versionOutput)) return true;
    const m = /(\d+)\.(\d+)/.exec(versionOutput);
    if (!m) return false;
    const maj = Number(m[1]);
    const min = Number(m[2]);
    return maj > 3 || (maj === 3 && min >= 2);
}

let tmuxAvailableCache: boolean | null = null;
/** B-486: when the NEGATIVE answer was cached. A found tmux stays cached for
 *  the daemon's lifetime; a missing one is re-probed after
 *  TMUX_MISSING_REPROBE_MS, so "install tmux, open a new terminal" works
 *  without restarting the daemon (which would kill every direct shell). */
let tmuxMissingSince = 0;
const TMUX_MISSING_REPROBE_MS = 30_000;
function isTmuxAvailable(): boolean {
    if (tmuxAvailableCache === true) return true;
    if (tmuxAvailableCache === false && Date.now() - tmuxMissingSince < TMUX_MISSING_REPROBE_MS) return false;
    try {
        const r = spawnSync('tmux', tmuxArgs(['-V']), { stdio: 'ignore', env: ptyEnv() });
        tmuxAvailableCache = r.status === 0;
    } catch {
        tmuxAvailableCache = false;
    }
    if (tmuxAvailableCache) {
        // The env-flag answer was probed against a missing binary — re-ask.
        tmuxEnvFlagCache = null;
        tmuxVersionCache = undefined;
    } else {
        tmuxMissingSince = Date.now();
    }
    return tmuxAvailableCache;
}

/** B-486: what the daemon reports as `daemonState.terminalHost` — whether web
 *  terminals on this machine can be durable (tmux) or fall back to a direct
 *  shell. Probed once per daemon run (same cache as isTmuxAvailable), so a
 *  tmux installed afterwards is picked up by the next daemon start. */
export function tmuxRuntimeInfo(): { tmuxAvailable: boolean; tmuxVersion?: string } {
    if (!isTmuxAvailable()) return { tmuxAvailable: false };
    if (tmuxVersionCache === undefined) {
        try {
            const r = spawnSync('tmux', tmuxArgs(['-V']), { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            tmuxVersionCache = (r.stdout || '').trim().slice(0, 64);
        } catch {
            tmuxVersionCache = '';
        }
    }
    return tmuxVersionCache ? { tmuxAvailable: true, tmuxVersion: tmuxVersionCache } : { tmuxAvailable: true };
}
let tmuxVersionCache: string | undefined;

let tmuxEnvFlagCache: boolean | null = null;
/** Runtime probe for the `-e` support above; a pre-3.2 tmux would reject the
 *  whole new-session on an unknown flag, so it must be gated, not assumed. */
function tmuxSupportsEnvFlag(): boolean {
    if (tmuxEnvFlagCache !== null) return tmuxEnvFlagCache;
    try {
        const r = spawnSync('tmux', tmuxArgs(['-V']), { encoding: 'utf8', env: ptyEnv() });
        tmuxEnvFlagCache = r.status === 0 && tmuxSupportsNewSessionEnv(r.stdout || '');
    } catch {
        tmuxEnvFlagCache = false;
    }
    return tmuxEnvFlagCache;
}

/** How long a paste spool file survives before it is unlinked. tmux reads it
 *  when `load-buffer` runs, which is ordered behind our stdin write but not
 *  synchronous with it — so the unlink is deferred rather than immediate. */
const PASTE_FILE_TTL_MS = 5000;

/**
 * Directory for paste spool files. Inside HAPPY_HOME_DIR rather than /tmp: the
 * pasted text is user content (it can be a password being pasted into a
 * prompt), so it stays in the daemon's own 0700 area with 0600 files, and dev
 * and stable daemons never share a spool.
 */
function pasteSpoolDir(): string {
    const dir = join(configuration.happyHomeDir, 'paste-spool');
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* exists */ }
    return dir;
}

export function resolveDefaultShell(
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv,
    isExecutable: (path: string) => boolean = (path) => {
        try {
            accessSync(path, constants.X_OK);
            return true;
        } catch {
            return false;
        }
    },
): string {
    if (platform === 'win32') return env.COMSPEC || 'powershell.exe';
    for (const candidate of [env.SHELL, '/bin/bash', '/bin/sh']) {
        if (candidate && isExecutable(candidate)) return candidate;
    }
    return '/bin/sh';
}

function defaultShell(): string {
    return resolveDefaultShell(process.platform, process.env);
}

/**
 * Per-session overrides for user tmux.conf settings that break or degrade a
 * web terminal (B-270 matrix, 2026-09-01 — every other common option passed):
 *  - `destroy-unattached on`: tmux destroys the detached `vh-*` session the
 *    instant `new-session -d` returns, so every open died as
 *    terminal-open-timeout. A separate set-option call is already too late
 *    (verified) — the override MUST ride in the same tmux invocation as the
 *    create, as a chained command.
 *  - `remain-on-exit on`: the dead pane lingers after `exit`; the terminal
 *    never closes.
 *  - `window-size manual`: the pane ignores the web viewport (stuck 80x24).
 *    (tmux 3.4/3.5a on Linux cannot even create a session under it — the
 *    server crashes — so there the user's own tmux is broken too; on 3.6+ the
 *    override is what keeps resize working.)
 *  - `pane-border-status top`: one row eaten by a border, geometry off by one.
 * Session/window scoped (`-t =name:`), so the user's global config and their
 * own sessions are untouched. `-q` keeps an older tmux that lacks an option
 * from failing the create (window-size is 2.9+, pane-border-status 2.3+).
 */
export const VH_SESSION_OPTION_OVERRIDES: ReadonlyArray<readonly [scope: 'session' | 'window', option: string, value: string]> = [
    ['session', 'destroy-unattached', 'off'],
    ['window', 'remain-on-exit', 'off'],
    ['window', 'window-size', 'latest'],
    ['window', 'pane-border-status', 'off'],
];

/** B-287: geometry for a cold (no web viewer yet) session create. */
export const COLD_CREATE_DEFAULT_GEOMETRY = { cols: 120, rows: 30 } as const;
export function coldCreateGeometry(plan: { cols?: number; rows?: number }): { cols: number; rows: number } {
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= 10_000;
    return ok(plan.cols) && ok(plan.rows) ? { cols: plan.cols, rows: plan.rows } : { ...COLD_CREATE_DEFAULT_GEOMETRY };
}

export function tmuxNewSessionArgs(
    session: string,
    cols: number,
    rows: number,
    cwd: string,
    envFlags: readonly string[],
    shell: string,
): string[] {
    // Explicitly provide the command. tmux otherwise caches `default-shell`
    // when its server starts; hosted containers can inherit a host-only SHELL
    // (for example /opt/homebrew/bin/zsh), making every new pane exit instantly.
    const args = ['new-session', '-d', ...envFlags, '-s', session, '-x', String(cols), '-y', String(rows), '-c', cwd, shell];
    // Chained (`;` argv separator) so the overrides land before tmux gets a
    // chance to act on the user's globals — see VH_SESSION_OPTION_OVERRIDES.
    // On a "duplicate session" create the chain still runs against the
    // existing session (idempotent) and the exit status stays non-zero, so
    // the "did WE create it" signal in open() is unchanged.
    for (const [scope, option, value] of VH_SESSION_OPTION_OVERRIDES) {
        args.push(';', 'set-option', ...(scope === 'window' ? ['-w'] : []), '-q', '-t', `=${session}:`, option, value);
    }
    return args;
}

/**
 * B-878: the geometry a view-only open declares. The live session's own size
 * when the daemon already holds one (so the resize below is a no-op), else the
 * tmux window's current size, else the requested size (only reachable when the
 * window could not be read — the attach then fails on the missing session).
 * Pure; unit-tested.
 */
export function viewOnlyGeometry(
    live: { cols: number; rows: number } | undefined,
    tmuxWindow: { cols: number; rows: number } | null,
    requested: { cols: number; rows: number },
): { cols: number; rows: number } {
    if (live) return { cols: live.cols, rows: live.rows };
    if (tmuxWindow) return tmuxWindow;
    return requested;
}

/** `#{window_width} #{window_height}` output → size, or null. Pure. */
export function parseTmuxWindowSize(out: string | null | undefined): { cols: number; rows: number } | null {
    const m = /^(\d+)\s+(\d+)\s*$/.exec((out ?? '').trim());
    if (!m) return null;
    const cols = Number(m[1]);
    const rows = Number(m[2]);
    return cols >= 2 && rows >= 2 && cols <= 10_000 && rows <= 10_000 ? { cols, rows } : null;
}

export function shouldUseDirectPtyFallback(attachOnly: boolean, createdNew: boolean, sessionAlive: boolean): boolean {
    return !attachOnly && !createdNew && !sessionAlive;
}

/** Ensure ~/.local/bin is on PATH so `claude` and friends are findable. */
function ptyEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') env[k] = v;
    }
    // Never let an inherited $TMUX steer our client at a foreign server (the
    // daemon may have been started from inside a tmux pane) — see tmuxSocket.ts.
    scrubTmuxClientEnv(env);
    const local = `${os.homedir()}/.local/bin`;
    if (!(env.PATH || '').split(':').includes(local)) {
        env.PATH = `${local}:${env.PATH || ''}`;
    }
    env.TERM = 'xterm-256color';
    // Ensure a UTF-8 locale so tmux + the shell treat CJK/emoji as wide chars
    // (see utf8LocaleEnv for the C-locale-overlap背景 + the two holes it closes).
    Object.assign(env, utf8LocaleEnv(env, process.platform));
    return env;
}

/**
 * The locale env that forces a UTF-8 CTYPE for the tmux server + shell, so CJK
 * and emoji are treated as WIDE (width-2) instead of width-1 (which makes "中文"
 * overwrite itself — the 叠字 bug). Pure + testable.
 *
 * Returns only the vars to SET (empty when a UTF-8 locale is already present, so
 * a user's own zh_CN.UTF-8 etc. is never clobbered). Closes two holes the first
 * cut missed (2026-09, V-067 / 风险 8):
 *  1. A non-UTF-8 `LC_ALL` (e.g. `LC_ALL=C` from a launchd/GUI daemon context)
 *     OUTRANKS LANG/LC_CTYPE by POSIX precedence, so setting only LANG/LC_CTYPE
 *     left tmux in the C locale and CJK still overlapped — we now also override
 *     an existing non-UTF-8 LC_ALL.
 *  2. `en_US.UTF-8` may be UNGENERATED on a minimal Linux/musl host → tmux falls
 *     back to C anyway. `C.UTF-8` is always present on glibc/musl; macOS lacks
 *     C.UTF-8 but always has en_US.UTF-8 — so pick by platform.
 */
export function utf8LocaleEnv(
    cur: { LANG?: string; LC_CTYPE?: string; LC_ALL?: string },
    platform: NodeJS.Platform,
): { LANG?: string; LC_CTYPE?: string; LC_ALL?: string } {
    const isUtf8 = (v?: string) => !!v && /utf-?8/i.test(v);
    if (isUtf8(cur.LC_ALL) || isUtf8(cur.LANG) || isUtf8(cur.LC_CTYPE)) return {};
    const locale = platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
    const patch: { LANG: string; LC_CTYPE: string; LC_ALL?: string } = { LANG: locale, LC_CTYPE: locale };
    if (cur.LC_ALL) patch.LC_ALL = locale; // only override an EXISTING (non-UTF-8) LC_ALL
    return patch;
}

/**
 * How a session is attached to its terminal (B-121).
 *  - `control`: tmux control-mode client — a pipe child that delivers the
 *    PANE's own bytes plus a command channel. The web gets a content stream and
 *    therefore its own scrollback.
 *  - `pty`: the no-tmux fallback (no tmux installed) — an actual login shell on
 *    a real pty, exactly as in v1. Everything about ptys (the ptmx pool, the
 *    cap, startup-command injection as raw input) still applies to it.
 */
export type SessionTransport =
    | { kind: 'control'; client: ControlClient }
    | { kind: 'pty'; pty: pty.IPty };

/**
 * One long-lived daemon-side terminal session. Owns the transport, the
 * authoritative headless screen, the output seq counter and the reconnect ring.
 */
class TerminalSession {
    readonly id: string;
    readonly tmuxSession?: string;
    transport: SessionTransport;
    /** B-486: set only for a direct-pty (no tmux) session — the list row's
     *  source, since tmux knows nothing about it. */
    direct?: DirectTerminalInfo;
    /** B-273: the user tmux session this terminal was created to attach —
     *  echoed to any later open of the same live session. */
    attachedTmux?: { id: string; name: string };
    /**
     * The pane this terminal follows, latched from the open capture's
     * `list-panes` (first pane of the window). `%output` from any OTHER pane is
     * dropped: a user who splits the window in a local `tmux attach` keeps his
     * split locally, but the web mirrors one pane — v1 mirrored tmux's composed
     * screen and therefore showed splits; this is a deliberate behaviour change
     * (spec D1, written into the acceptance list).
     */
    paneId?: string;
    /**
     * The geometry we have TOLD the clients about (B-124 follow-up). Dedupe must
     * be against this, never against `cols/rows` (what we last *asked tmux for*):
     * our own `refresh-client -C` produces a `%layout-change` that matches the
     * request exactly, so comparing against the request swallowed the very
     * announcement that corrects a client still rendering at another device's
     * size — the misaligned screen reported in production 2026-08-17.
     */
    announcedCols?: number;
    announcedRows?: number;
    /**
     * False between spawning a control client and its opening capture's anchor:
     * output produced in that window is ALREADY inside the capture, so ingesting
     * it would duplicate content. Only ever false for a FRESH spawn — for a
     * client that is already streaming, ingestion never stops (dropping a chunk
     * would punch a hole into every other subscriber's stream with no gap
     * signal to heal it).
     */
    ingesting = true;
    private readonly headless: HeadlessTerminal;
    private readonly serializer: SerializeAddon;
    /** Last emitted output seq. Starts at 0; first chunk is seq 1. */
    seq = 0;
    /** Bounded recent-output ring (oldest first) for gap replay on reconnect. */
    private ring: OutputChunk[] = [];
    private ringBytes = 0;
    /** How many web views are currently watching this terminal. 0 = orphaned
     *  (eligible for pty reap once idle), but the tmux session still survives. */
    subscribers = 0;
    lastTouch = Date.now();
    /** Last pty OUTPUT timestamp — the daemon-side activity truth for a live
     *  session (the pty stream passes through us anyway). tmux
     *  `#{session_activity}` remains the fallback for cold sessions. */
    lastOutputAt?: number;
    cols: number;
    rows: number;
    /**
     * B-334: `%output` arrives as one message per producer write — pi's startup
     * frame measured 1029 chunks of a median 9 bytes. Merging them before they
     * are given a seq is what keeps the wire (and the web's write chain) from
     * carrying a thousand frames for 12 KB. See outputCoalescer.ts.
     */
    private readonly coalescer: OutputCoalescer = createOutputCoalescer();
    private flushTimer: ReturnType<typeof setTimeout> | null = null;
    /** Set by the manager right after construction: how a merged chunk reaches
     *  the subscribers. Left undefined ⇒ the session buffers and drops nothing,
     *  it just has nobody to tell. */
    onOutputChunk?: (chunk: OutputChunk) => void;

    constructor(id: string, transport: SessionTransport, tmuxSession: string | undefined, cols: number, rows: number) {
        this.id = id;
        this.transport = transport;
        this.tmuxSession = tmuxSession;
        this.cols = cols;
        this.rows = rows;
        this.headless = new HeadlessTerminal({
            cols,
            rows,
            scrollback: HEADLESS_SCROLLBACK,
            allowProposedApi: true,
        });
        this.serializer = new SerializeAddon();
        this.headless.loadAddon(this.serializer);
    }

    /** Fires when the inner app's OSC title reaches the authoritative screen
     *  (requires tmux `set-titles on` for the session — see the open() options
     *  — so tmux re-emits the pane title to its attach client). Zero-cost
     *  event: no subprocess, the bytes were flowing through us anyway. */
    onTitleChange(cb: (title: string) => void): void {
        this.headless.onTitleChange(cb);
    }

    /**
     * Record one output chunk: bump seq, feed the authoritative screen, push to
     * the ring. Returns the assigned seq so the caller can emit it.
     *
     * Bytes, not a string: a `%output` payload is whatever the pane printed and
     * is not guaranteed to be valid UTF-8 (`cat /dev/urandom`), and a chunk
     * boundary can fall inside a multi-byte character — xterm's decoder is
     * stateful across writes and handles that, a JS string round-trip would
     * replace the bytes with U+FFFD.
     */
    ingest(data: Buffer): OutputChunk {
        this.lastOutputAt = Date.now();
        this.headless.write(new Uint8Array(data));
        const dataBase64 = data.toString('base64');
        this.seq += 1;
        const chunk: OutputChunk = { seq: this.seq, data: dataBase64 };
        this.ring.push(chunk);
        this.ringBytes += dataBase64.length;
        // Trim from the oldest end until back under the byte cap. A single chunk
        // larger than the cap is still kept alone (it'd just never fit).
        while (this.ring.length > 1 && this.ringBytes > RING_MAX_BYTES) {
            const dropped = this.ring.shift()!;
            this.ringBytes -= dropped.data.length;
        }
        return chunk;
    }

    /**
     * The live-output entry point (B-334). Every `%output` / pty chunk goes
     * through here instead of straight to `ingest`: the coalescer decides
     * whether this byte run is emitted now (the common interactive case — an
     * echo after an idle window pays zero extra latency) or merged into the
     * frame currently forming. Merging is byte-exact concatenation, so one seq
     * covering the merged run is indistinguishable from tmux having handed us
     * one bigger read — the ring/replay/gap protocol is untouched.
     */
    pushOutput(data: Buffer): void {
        const ready = this.coalescer.push(data, Date.now());
        if (ready) {
            this.clearFlushTimer();
            this.emitOutput(ready);
        }
        this.armFlushTimer();
    }

    /**
     * Emit whatever is buffered right now. MUST be called before anything that
     * reads or changes the screen's identity, because buffered bytes have not
     * been ingested yet and therefore own no seq:
     *  - the capture anchor (`runCaptureBatch`) — pre-anchor output is already
     *    inside the capture, so it has to own a seq <= `seqAtAnchor` or the
     *    client applies it a second time on top of the restore;
     *  - `resizeHeadless` — those bytes were produced at the OLD size;
     *  - transport exit — otherwise the last frame before a shell dies is lost.
     */
    flushOutput(): void {
        this.clearFlushTimer();
        const ready = this.coalescer.flush(Date.now());
        if (ready) this.emitOutput(ready);
    }

    private emitOutput(data: Buffer): void {
        const chunk = this.ingest(data);
        this.onOutputChunk?.(chunk);
    }

    private armFlushTimer(): void {
        const due = this.coalescer.dueAt();
        if (due === null) { this.clearFlushTimer(); return; }
        if (this.flushTimer) return; // already armed for the window that is forming
        const timer = setTimeout(() => { this.flushTimer = null; this.flushOutput(); }, Math.max(0, due - Date.now()));
        // A 16ms coalescing window must never be a reason for the daemon
        // process to stay alive.
        timer.unref?.();
        this.flushTimer = timer;
    }

    private clearFlushTimer(): void {
        if (!this.flushTimer) return;
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
    }

    /**
     * Write a RESTORE payload (the open capture) into the authoritative screen
     * WITHOUT giving it a seq: it is not a live chunk, so it must not enter the
     * ring, must not be broadcast, and must not move any client's baseline.
     *
     * Why the daemon replays the capture into its own headless at all: after a
     * client restart (reaper, daemon restart) the headless is empty while the
     * pane has a long history. agentState's zero-subprocess fast path reads the
     * headless tail, so without this the sidebar would report nothing until the
     * pane happened to print again — and an old web's snapshot (serialize) would
     * come back blank.
     */
    restoreHeadless(data: Buffer): void {
        if (data.length === 0) return;
        this.headless.write(new Uint8Array(data));
    }

    /** Keep the authoritative screen's dimensions in lockstep with the terminal
     *  so a later snapshot serialize() reflects the real geometry. */
    resizeHeadless(cols: number, rows: number) {
        // B-334: buffered bytes were produced at the OLD geometry — they must
        // reach the screen (and the clients) before it changes under them.
        this.flushOutput();
        this.cols = cols;
        this.rows = rows;
        try { this.headless.resize(cols, rows); } catch { /* invalid dims — ignore */ }
    }

    /** Inputs for classifyPane, read straight from the authoritative in-process
     *  state — no tmux subprocess. `tail` is the plain text of the last `maxLines`
     *  buffer lines (≈ `tmux capture-pane -p -S -N`); `command` is node-pty's
     *  best-effort foreground process name (≈ `#{pane_current_command}`). */
    agentProbeInput(maxLines = 40): { command: string; tail: string } {
        const buf = this.headless.buffer.active;
        const total = buf.length;
        const start = Math.max(0, total - maxLines);
        const lines: string[] = [];
        for (let y = start; y < total; y++) {
            const l = buf.getLine(y);
            lines.push(l ? l.translateToString(true) : '');
        }
        // A control-mode session has no pty and therefore no live foreground
        // name; the caller passes `#{pane_current_command}` from the tracking
        // tick's list-sessions read instead (see probeAgentState).
        let command = '';
        if (this.transport.kind === 'pty') {
            try { command = this.transport.pty.process || ''; } catch { /* platform quirk */ }
        }
        return { command, tail: lines.join('\n') };
    }

    /** Does the ring still cover a client sitting at `fromSeq`? */
    ringCovers(fromSeq: number): boolean {
        const oldest = this.ring.length > 0 ? this.ring[0].seq : this.seq + 1;
        return fromSeq <= this.seq && fromSeq + 1 >= oldest;
    }

    /** Ring chunks strictly newer than `fromSeq` (the replay payload). */
    chunksAfter(fromSeq: number): OutputChunk[] {
        return this.ring.filter((c) => c.seq > fromSeq);
    }

    /**
     * Decide how to bring a (re)subscribing client up to date.
     *  - `fromSeq` still covered by the ring → REPLAY just the newer chunks.
     *  - otherwise (fresh open, or the gap scrolled out of the ring) → SNAPSHOT
     *    the current screen (bounded scrollback).
     * The returned `seq` is always the current seq — the client's new baseline.
     */
    subscribeState(fromSeq?: number): { seq: number } & (
        | { mode: 'snapshot'; data: string }
        | { mode: 'replay'; chunks: OutputChunk[] }
    ) {
        // Ring covers fromSeq iff the oldest retained chunk is <= fromSeq+1, i.e.
        // there is no hole between what the client has and what the ring holds.
        const oldest = this.ring.length > 0 ? this.ring[0].seq : this.seq + 1;
        if (fromSeq !== undefined && fromSeq <= this.seq && fromSeq + 1 >= oldest) {
            const chunks = this.ring.filter((c) => c.seq > fromSeq);
            return { mode: 'replay', seq: this.seq, chunks };
        }
        return {
            mode: 'snapshot',
            seq: this.seq,
            // Match the OutputChunk.data contract: base64 of raw bytes. serialize()
            // returns a raw ANSI *string*; live/replay chunks are base64 (see the
            // pty 'data' handler) and the client uniformly does decrypt→b64decode.
            // Sending the snapshot un-base64'd made the client atob() an ANSI string
            // → InvalidCharacterError → blank terminal on cold load / hard refresh.
            data: Buffer.from(this.serializer.serialize({ scrollback: SNAPSHOT_SCROLLBACK }), 'utf8').toString('base64'),
        };
    }

    /**
     * Tear the transport down. For a control client this is SIGTERM → grace →
     * SIGKILL (tmux 3.6b can hang a control client that still has queued pane
     * data; the kill fallback is version-independent insurance). Fire-and-
     * forget: the caller has already removed the session from the map, and a
     * hung child must not stall the reaper.
     */
    dispose() {
        if (this.transport.kind === 'control') {
            void this.transport.client.stop().catch(() => { /* already gone */ });
        } else {
            try { this.transport.pty.kill(); } catch { /* already gone */ }
        }
        this.clearFlushTimer();
        try { this.headless.dispose(); } catch { /* already disposed */ }
        this.ring = [];
        this.ringBytes = 0;
    }
}

/** What one capture batch produced (payloads + the anchor's seq). */
interface RestoreOutcome {
    full: Buffer;
    small: Buffer;
    alternateOn: boolean;
    /** The session's output seq at the anchor — the client's new baseline. */
    seqAtAnchor: number;
    paneState?: PaneState;
    /**
     * The geometry in effect for everything the client will render FROM NOW —
     * i.e. after the batch's closing `refresh-client -C`, not the `list-panes`
     * reading (which runs earlier in the batch and reports whatever size the
     * previous client left behind). The capture itself is width-agnostic: `-J`
     * returns logical lines and the client re-wraps them.
     */
    paneCols: number;
    paneRows: number;
    /**
     * The held-snapshot handle, created ONCE per capture. It must not be minted
     * per caller: a `put()` invalidates the terminal's previous snapshot, so two
     * clients sharing one single-flight capture would hand the first client an
     * id that the second one just expired — its history pull would fail and
     * restart the whole open for no reason.
     */
    snapshotId: string;
    totalPages: number;
}

export class WebTerminalManager {
    private terminals = new Map<string, TerminalSession>();
    /** Deep history snapshots held for `terminal-history` paging (B-121). */
    private snapshots = new SnapshotStore();
    /** Per-terminal capture single-flight: concurrent opens/catch-ups share ONE
     *  capture, so every client of a terminal restores from the same instant. */
    private captureInFlight = new Map<string, Promise<RestoreOutcome>>();
    /** killed terminal ids → killedAt; blocks stale-client resurrection. */
    private tombstones: Record<string, number> = loadTombstones();
    // ── Closed-terminal records (B-084) ─────────────────────────────────────
    /** Recently ended terminals (newest first, capped) — pushed inside
     *  daemonState.closedTerminals so the web's archive view can show them. */
    private closedTerminals: ClosedTerminalRecord[] = loadClosedTerminals();
    /** Last observed {title, cwd} per live terminal id — what a close record
     *  is built from, since a dead tmux session can no longer be asked.
     *  Updated by every tracking tick (and seeded by the connect snapshot);
     *  the tick's disappearance diff against it is ALSO how tmux-side natural
     *  exits (shell `exit`, `tmux kill-session` on the machine) get recorded,
     *  not just web-initiated kills. */
    private lastSeenInfo = new Map<string, SeenTerminalInfo>();
    /** B-149: what the PREVIOUS daemon life left on disk. Reconciled exactly
     *  once, against the first observed list, then dropped (null = done). */
    private restoredSnapshot: Map<string, LiveTerminalInfo> | null = loadLiveSnapshot();
    /** Change guard for the persisted copy: a tick where membership, titles and
     *  cwds are unchanged must not touch the disk (5s cadence otherwise = churn). */
    private lastPersistedSnapshot: Map<string, LiveTerminalInfo> = new Map(this.restoredSnapshot ?? []);
    /** B-150: ids this daemon auto-restored, until the user opens each once.
     *  In-memory on purpose — a badge is a "since you were away" hint, and a
     *  restarted daemon has nothing to apologise for. */
    private autoRestoredIds = new Map<string, number>();
    /** Set once per daemon life, so a later tick can never re-run the restore. */
    private autoRestoreDone = false;
    /** Flipped by stopListTracking: the daemon is going away, so an in-flight
     *  auto-restore must stop between terminals instead of pushing list
     *  refreshes and notifications into a process that is exiting. */
    private shuttingDown = false;
    private onAutoRestoreSummaryCb: ((line: string) => void) | null = null;
    /** B-550: scrollback checkpoints across rebuilds (scrollbackCheckpoint.ts). */
    private scrollback = new ScrollbackCheckpointer({ homeDir: () => configuration.happyHomeDir, env: ptyEnv });

    /** Report line for the account notification (wired by apiMachine). */
    setOnAutoRestoreSummary(fn: (line: string) => void): void {
        this.onAutoRestoreSummaryCb = fn;
    }
    private emit: EmitFn;
    private reaper: ReturnType<typeof setInterval>;

    // ── List tracking (daemon-side push) ────────────────────────────────────
    // ONE internal refresh loop owns the cross-device terminal list: tmux
    // membership + title follow + agent classification, computed once per
    // LIST_TRACK_INTERVAL_MS tick — never multiplied by client count. Event
    // kicks (open/kill/exit/rename/OSC title) refresh sooner via a short
    // debounce. The callback fires ONLY when the list signature changes.
    private listChangedCb: ((terminals: TerminalListItem[]) => void) | null = null;
    private listTrackTimer: ReturnType<typeof setInterval> | null = null;
    private listKickTimer: ReturnType<typeof setTimeout> | null = null;
    private lastListSignature: string | null = null;

    // ── Realtime activity channel ───────────────────────────────────────────
    // Sits BESIDE the list push, not inside it: `terminal-activity` frames are
    // ephemeral (server relays, nobody stores them), so they can be a hundred
    // times cheaper and a hundred times fresher than a daemonState write. Two
    // feeders, one emitter:
    //   • pty output  → noteActivity() on every chunk, throttled (leading edge)
    //   • tmux poll   → the list track tick, which also covers COLD sessions
    //                   whose pty we already detached.
    // `lastActivityEmitted` is the de-dup table: a value that didn't move
    // produces no frame at all.
    private lastActivityEmitted: Record<string, number> = {};
    private activityFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private lastActivityFlushAt = 0;

    // ── Agent-transition notifications ──────────────────────────────────────
    // Every tick's agentState observations also feed a transition tracker
    // (terminalNotify.ts): working→idle / working|idle→needs_input transitions
    // — debounced, cooled down, eligibility-gated — surface through `onNotify`
    // so the daemon can push a webhook notification for bare-tmux claude runs
    // (the web-terminal counterpart of the session path's push-event). No
    // callback ⇒ tracking is skipped entirely.
    private readonly onNotify: ((n: TerminalNotification) => void) | null;
    private notifyTracker = new TerminalNotifyTracker();

    // ── Hook-driven agent status (B-547) ────────────────────────────────────
    // `claude` commands the daemon types into a terminal get `--settings`
    // with managed hooks (terminalHookSettings.ts); the forwarded events land
    // in `agentHooks` and are fused with the screen classifier in
    // probeAgentState. The screen stays the fallback for everything else.
    private agentHooks = new TerminalAgentHookStore();
    private claudeVersion = new ClaudeVersionCache(ptyEnv);
    /** Terminals whose LAST probe was decided by a hook record — their
     *  transitions skip the screen debounce in the notification tracker.
     *  Daemon-internal: never pushed (wire shape unchanged). */
    private hookSourced = new Set<string>();
    /** Last `#{pane_current_command}` identity seen per terminal, so an
     *  interrupt re-check can classify the screen without a list read. */
    private lastPolledIdentity = new Map<string, string>();
    private interruptTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
    private hookSettingsSwept = false;

    // ── Terminal mirror integration (B-105) ─────────────────────────────────
    /** terminalId → shadow session id (daemon's mirror manager). Feeds the
     *  list push (toggle availability) and closed-terminal records. */
    private mirrorResolver: ((terminalId: string) => string | undefined) | null = null;
    private mirrorTickObserver: ((terminals: TerminalListItem[]) => void) | null = null;
    /** Fired once per terminal whose close was just recorded — the mirror
     *  manager archives + tears down that terminal's binding. */
    private onTerminalClosedCb: ((terminalId: string) => void) | null = null;

    /** Mirror reconcile (design v3): fired every list-track tick, BEFORE the
     *  signature short-circuit, so a claude-running terminal whose binding was
     *  lost self-heals even when nothing about the list changed. */
    setMirrorTickObserver(fn: (terminals: TerminalListItem[]) => void): void {
        this.mirrorTickObserver = fn;
    }

    setMirrorSessionResolver(fn: (terminalId: string) => string | undefined): void {
        this.mirrorResolver = fn;
        this.kickListRefresh();
    }

    setOnTerminalClosed(fn: (terminalId: string) => void): void {
        this.onTerminalClosedCb = fn;
    }

    /** External nudge (mirror bind/unbind changed a list-relevant field) —
     *  same debounced path the internal event kicks use. */
    requestListRefresh(): void {
        this.kickListRefresh();
    }

    /** B-547: one forwarded status hook (control server /terminal-agent-hook).
     *  A list-relevant change pushes within the kick debounce instead of
     *  waiting for the 10 s tick. Never throws. */
    ingestAgentHook(body: unknown): void {
        try {
            const result = this.agentHooks.applyHook(body, Date.now());
            if (result?.changed) this.kickListRefresh();
        } catch (e) {
            logger.debug(`[WEB TERMINAL] agent hook ingest failed: ${e}`);
        }
    }

    /** B-547: test/diagnostic view — does this terminal hold a hook record? */
    hasAgentHookRecord(terminalId: string): boolean {
        return this.agentHooks.has(terminalId);
    }

    /** B-547: once per daemon, drop settings files of terminals whose tmux
     *  session is gone. Per-id `has-session` (not a list read, whose transient
     *  failure would look like "no terminals") decides liveness. */
    private sweepHookSettingsOnce(): void {
        if (this.hookSettingsSwept || !isTmuxAvailable()) return;
        this.hookSettingsSwept = true;
        try {
            const env = ptyEnv();
            const removed = sweepStaleTerminalHookSettings((id) => this.terminals.has(id)
                || spawnSync('tmux', tmuxArgs(['has-session', '-t', `=vh-${id}:`]), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status !== 1);
            if (removed.length > 0) logger.debug(`[WEB TERMINAL] removed ${removed.length} stale terminal hook settings file(s)`);
        } catch (e) {
            logger.debug(`[WEB TERMINAL] hook settings sweep failed: ${e}`);
        }
    }

    /** B-547: a terminal is gone — drop its hook record, timers and file. */
    private forgetAgentHooks(terminalId: string): void {
        this.agentHooks.forget(terminalId);
        this.hookSourced.delete(terminalId);
        this.lastPolledIdentity.delete(terminalId);
        for (const t of this.interruptTimers.get(terminalId) ?? []) clearTimeout(t);
        this.interruptTimers.delete(terminalId);
        removeTerminalHookSettings(terminalId);
    }

    /** B-547: re-check an armed Esc/Ctrl+C at the spec's delays. A later
     *  keypress re-arms (fresh baseline, fresh timers). */
    private scheduleInterruptChecks(terminalId: string): void {
        for (const t of this.interruptTimers.get(terminalId) ?? []) clearTimeout(t);
        const timers = INTERRUPT_CHECK_DELAYS_MS.map((delay) => {
            const t = setTimeout(() => this.runInterruptCheck(terminalId), delay);
            t.unref?.();
            return t;
        });
        this.interruptTimers.set(terminalId, timers);
    }

    private runInterruptCheck(terminalId: string): void {
        try {
            const screen = this.probeScreenState(`vh-${terminalId}`, this.lastPolledIdentity.get(terminalId));
            const verdict = this.agentHooks.checkInterrupt(terminalId, screenObservation(screen), Date.now());
            if (verdict === 'wait') return;
            for (const t of this.interruptTimers.get(terminalId) ?? []) clearTimeout(t);
            this.interruptTimers.delete(terminalId);
            if (verdict === 'synthesized') {
                logger.debug(`[WEB TERMINAL] ${terminalId}: inferred interrupt (Esc/Ctrl+C, no Stop hook)`);
                this.kickListRefresh();
            }
        } catch (e) {
            logger.debug(`[WEB TERMINAL] interrupt check failed: ${e}`);
        }
    }

    hasSubscribers(id: string): boolean {
        return (this.terminals.get(id)?.subscribers ?? 0) > 0;
    }

    constructor(emit: EmitFn, onNotify?: (n: TerminalNotification) => void, private readonly onDetach?: (id: string) => void) {
        this.emit = emit;
        this.onNotify = onNotify ?? null;
        // Periodically detach orphaned+idle ptys (detach only — tmux session lives).
        this.reaper = setInterval(() => this.reapIdle(), REAP_INTERVAL_MS);
        this.reaper.unref?.();
    }

    /**
     * Start (or re-target) list tracking. `cb` receives the full list whenever
     * the tracked signature changes. Idempotent: calling again just swaps the
     * callback (used on socket reconnect). The caller typically pairs this
     * with primeListSignature() after shipping an initial snapshot itself.
     */
    startListTracking(cb: (terminals: TerminalListItem[]) => void, intervalMs = LIST_TRACK_INTERVAL_MS): void {
        this.listChangedCb = cb;
        // B-547: resolve `claude --version` in the background so the first
        // daemon-typed claude command can already carry hooks.
        this.claudeVersion.start();
        this.sweepHookSettingsOnce();
        // The daemon re-calls this on every socket connect, so this doubles as
        // "forget what we told the PREVIOUS connection". Frames emitted while
        // the socket was down went nowhere, and their ids would otherwise stay
        // marked as already-reported and never be re-sent; clearing makes the
        // first tick after a reconnect re-seed the clients' overlay.
        this.lastActivityEmitted = {};
        if (!this.listTrackTimer) {
            this.listTrackTimer = setInterval(() => this.listTrackTick(), intervalMs);
            this.listTrackTimer.unref?.();
        }
    }

    /** Stop tracking (tests / shutdown). */
    stopListTracking(): void {
        // Teardown has begun — see `shuttingDown` (B-150).
        this.shuttingDown = true;
        this.listChangedCb = null;
        if (this.listTrackTimer) { clearInterval(this.listTrackTimer); this.listTrackTimer = null; }
        if (this.listKickTimer) { clearTimeout(this.listKickTimer); this.listKickTimer = null; }
        if (this.activityFlushTimer) { clearTimeout(this.activityFlushTimer); this.activityFlushTimer = null; }
        for (const timers of this.interruptTimers.values()) for (const t of timers) clearTimeout(t);
        this.interruptTimers.clear();
    }

    /** B-550: last scrollback checkpoint before the daemon exits (async, ~300ms, never throws). */
    flushScrollbackForShutdown(): Promise<void> {
        return this.scrollback.flushOnShutdown();
    }

    /**
     * One pty chunk arrived → make sure a realtime activity frame goes out
     * soon. Leading edge (emit NOW when the last frame is older than the
     * throttle window) so the very first byte after an idle gap floats the row
     * immediately; otherwise coalesce into the already-pending flush.
     *
     * Gated on list tracking, which the daemon starts on socket connect. That
     * gate is NOT a liveness check — tracking stays on across a disconnect —
     * so the emit side additionally refuses to queue frames on a down socket
     * (see the emit closure in apiMachine).
     *
     * Called on EVERY output chunk, so the common path is two field reads and
     * an early return (the base64 + headless VT write on the same path already
     * cost orders of magnitude more).
     */
    private noteActivity(): void {
        if (!this.listChangedCb) return;
        if (this.activityFlushTimer) return; // a flush is already queued
        const wait = ACTIVITY_EVENT_THROTTLE_MS - (Date.now() - this.lastActivityFlushAt);
        if (wait <= 0) { this.flushLiveActivity(); return; }
        this.activityFlushTimer = setTimeout(() => {
            this.activityFlushTimer = null;
            this.flushLiveActivity();
        }, wait);
        this.activityFlushTimer.unref?.();
    }

    /** Emit the live ptys' output timestamps (in-memory only — no tmux, no
     *  subprocess, so this is safe to run every throttle window). */
    private flushLiveActivity(): void {
        this.lastActivityFlushAt = Date.now();
        const current: Record<string, number> = {};
        for (const [id, s] of this.terminals) {
            if (s.lastOutputAt) current[id] = s.lastOutputAt;
        }
        this.emitActivity(current);
    }

    /** Diff against what we already told the clients and emit only the moves.
     *  Never throws (a broken socket must not take down the pty stream). */
    private emitActivity(current: Record<string, number>): void {
        const updates = diffTerminalActivity(this.lastActivityEmitted, current);
        if (updates.length === 0) return; // nothing moved ⇒ zero traffic
        for (const u of updates) this.lastActivityEmitted[u.id] = u.activityAt;
        // ONE accounting point for both feeders: a tick-driven frame also opens
        // a fresh throttle window, so it can't land on top of a pty frame that
        // was about to go out anyway.
        this.lastActivityFlushAt = Date.now();
        try {
            this.emit('terminal-activity', { terminals: updates });
        } catch (e) {
            logger.debug(`[WEB TERMINAL] activity emit failed: ${e}`);
        }
    }

    /** Seed the change signature from a list the caller already delivered by
     *  other means (the connect-time daemonState write carries the initial
     *  snapshot), so the first tick doesn't re-push an identical list. */
    primeListSignature(list: TerminalListItem[]): void {
        this.lastListSignature = hostListSignature(list);
        // Also seed the close-record info cache, so a terminal that ends
        // before the first tracking tick still gets a titled/cwd'd record.
        this.noteSeen(list);
    }

    /** The retained closed-terminal records (newest first) — shipped by
     *  apiMachine inside every daemonState write, next to webTerminals. */
    getClosedTerminals(): ClosedTerminalRecord[] {
        return this.closedTerminals;
    }

    /** B-150: stamp auto-restored marks onto a list.
     *
     * Do not delete a mark merely because one tmux list probe omits the row:
     * a transient probe failure immediately after `new-session` used to erase
     * the badge before the next successful poll. This map is bounded by the
     * once-per-daemon auto-restore selection and is cleared when the user opens
     * a terminal, so keeping an absent mark for this daemon lifetime is safe. */
    private markRestored(list: TerminalListItem[]): TerminalListItem[] {
        return markAutoRestored(list, this.autoRestoredIds);
    }

    /** The user looked at it — the "restored while you were away" badge has done
     *  its job (called from the open path). */
    private clearRestoredMark(terminalId: string): void {
        if (this.autoRestoredIds.delete(terminalId)) this.requestListRefresh();
    }

    /** Refresh the per-id {title, cwd} cache from an observed live list. */
    private noteSeen(list: TerminalListItem[]): void {
        this.lastSeenInfo = new Map(list.map((t) => [t.id, seenInfoOf(t)]));
    }

    /** Record one terminal as closed (dedupe/cap in the pure module) and
     *  persist. The confirming daemonState push rides the list refresh that
     *  every close also triggers. */
    private recordClosed(record: ClosedTerminalRecord): void {
        this.closedTerminals = appendClosedTerminal(this.closedTerminals, record);
        saveClosedTerminals(this.closedTerminals);
    }

    /**
     * The current cross-device list: tmux truth (membership, cwd, titles,
     * cold-session activity, agent states — see listSessions) overlaid with
     * what only the live pty stream knows (fresher activityAt).
     */
    buildTerminalList(): TerminalListItem[] {
        const list: TerminalListItem[] = this.listSessions();
        // B-486: direct-pty shells are invisible to tmux; without this they
        // never reach the pushed list and vanish from every sidebar.
        list.push(...directTerminalItems(this.terminals.values(), new Set(list.map((t) => t.id))));
        for (const item of list) {
            const live = this.terminals.get(item.id);
            if (live?.lastOutputAt) {
                item.activityAt = Math.max(item.activityAt ?? 0, live.lastOutputAt);
            }
            const mirrorSessionId = this.mirrorResolver?.(item.id);
            if (mirrorSessionId) item.mirrorSessionId = mirrorSessionId;
        }
        // B-150: last, so the badge rides every push (and stale marks get GC'd).
        return this.markRestored(list);
    }

    /** Event kick: schedule a near-immediate refresh (debounced so bursts —
     *  e.g. several OSC title updates in one claude turn — coalesce). No-op
     *  without a tracking callback. */
    private kickListRefresh(): void {
        if (!this.listChangedCb || this.listKickTimer) return;
        this.listKickTimer = setTimeout(() => {
            this.listKickTimer = null;
            this.listTrackTick();
        }, LIST_KICK_DEBOUNCE_MS);
        this.listKickTimer.unref?.();
    }

    /** One tracking tick: rebuild the list, feed the notification tracker,
     *  compare signatures, fire on change. The tracker is fed BEFORE the
     *  signature short-circuit: stability confirmation needs the repeat
     *  observations of an UNCHANGED list too. */
    private listTrackTick(): void {
        const cb = this.listChangedCb;
        if (!cb) return;
        try {
            const list = this.buildTerminalList();
            this.trackClosures(list);
            // B-547: records of terminals that no longer exist. An empty list is
            // indistinguishable from a failed tmux read — skip rather than wipe.
            if (list.length > 0) this.agentHooks.prune([...list.map((t) => t.id), ...this.terminals.keys()]);
            this.scrollback.tick(this.closedTerminals.map((r) => r.id)); // B-550
            this.trackNotifications(list);
            // Realtime lane, BEFORE the signature short-circuit: this tick is
            // the only place a COLD session's tmux `#{session_activity}` is
            // observed (its pty was detached by the reaper, so noteActivity()
            // never fires for it). Without this, a background terminal that
            // starts printing again would stay frozen in the sidebar until the
            // 60s activity bucket happens to flip.
            this.pruneActivityTable(list);
            this.emitActivity(Object.fromEntries(
                list.filter((t) => t.activityAt).map((t) => [t.id, t.activityAt!]),
            ));
            // Mirror reconcile (design v3), BEFORE the signature short-circuit:
            // a terminal running claude with a lost/ended binding has an
            // UNCHANGED signature, so a signature-gated push would never fire —
            // the reconciler must see every tick to self-heal it (~10s).
            this.mirrorTickObserver?.(list);
            // B-486: the host part makes an installed (or removed) tmux push
            // a fresh daemonState.terminalHost even when no row changed.
            const sig = hostListSignature(list);
            if (sig === this.lastListSignature) return;
            this.lastListSignature = sig;
            cb(list);
        } catch (e) {
            logger.debug(`[WEB TERMINAL] list track tick failed: ${e}`);
        }
    }

    /** Closed-record diff (B-084): a terminal id that was in the last observed
     *  list but is gone from this one has ENDED — record it with the cached
     *  title/cwd. This one diff covers every close path uniformly: web kill
     *  (already recorded by killSession — the dedupe makes the second append a
     *  no-op replace), shell `exit` (live pty or reaped/cold session alike),
     *  and a machine-side `tmux kill-session`. A still-live pty vetoes the
     *  record (the pty's tmux client would have died with the session, so its
     *  presence means the disappearance was a transient list glitch); the
     *  prune-against-live self-heals any false record that still slips
     *  through once the id reappears. */
    private trackClosures(list: TerminalListItem[]): void {
        const liveIds = new Set(list.map((t) => t.id));
        // Before diffing this life's cache: settle the previous life's leftovers.
        this.reconcileRestoredSnapshot(liveIds);
        const next = new Map<string, SeenTerminalInfo>(
            list.map((t) => [t.id, seenInfoOf(t)]),
        );
        let changed = false;
        const now = Date.now();
        // Resolved lazily and at most once per tick: reading the persisted
        // sessions parses a sizeable JSON, and the common tick records nothing.
        let persisted: Record<string, MirrorLookupSession> | null = null;
        for (const [id, info] of this.lastSeenInfo) {
            if (liveIds.has(id)) continue;
            if (this.terminals.has(id)) {
                // Absent from tmux but its pty is still live — either a
                // transient list glitch or a death the pty hasn't reported
                // yet (its exit handler removes it from the map). Don't
                // record, but KEEP the cached info so the tick after the pty
                // exit can still write the record.
                next.set(id, info);
                continue;
            }
            persisted ??= readPersistedSessions();
            const mirror = pickMirrorForTerminal(persisted, id);
            this.closedTerminals = appendClosedTerminal(this.closedTerminals, {
                id, title: info.title, cwd: info.cwd, tags: info.tags, manual: info.manual,
                ...(info.attachTmux ? { attachTmux: info.attachTmux } : {}),
                ...(info.projectId ? { projectId: info.projectId } : {}),
                ...seenGeometry(info.cols, info.rows),
                // Live binding first (authoritative while it exists), persisted
                // metadata as the fallback once the mirror has been torn down.
                mirrorSessionId: this.mirrorResolver?.(id) ?? mirror?.sessionId,
                claudeSessionId: mirror?.claudeSessionId,
                reason: 'closed',
                closedAt: now,
            });
            changed = true;
            this.forgetAgentHooks(id);
            logger.debug(`[WEB TERMINAL] recorded closed terminal ${id}`);
            // Notify AFTER the record captured the mirror id — the callback
            // tears the binding down and the resolver would return undefined.
            try {
                this.onTerminalClosedCb?.(id);
            } catch (e) {
                logger.debug(`[WEB TERMINAL] terminal-closed callback failed: ${e}`);
            }
        }
        const pruned = pruneClosedAgainstLive(this.closedTerminals, liveIds);
        if (pruned !== this.closedTerminals) {
            this.closedTerminals = pruned;
            changed = true;
        }
        this.lastSeenInfo = next;
        if (changed) saveClosedTerminals(this.closedTerminals);
        this.persistLiveSnapshot(next, now);
    }

    /** B-149: turn what the previous daemon life left behind into archive
     *  records. Runs ONCE, on the first observed list: a snapshot entry that is
     *  no longer a tmux session can only have died while nothing was watching
     *  (daemon crash, `kill -9`, machine reboot) — precisely the case that used
     *  to leave no trace in either the live list or the archive.
     *
     *  A transient `list-sessions` failure (which reads as an empty list) would
     *  tombstone the whole set falsely; that is tolerable because the existing
     *  prune-against-live deletes any record whose id shows up again, and this
     *  reconcile never runs a second time to re-add it. */
    private reconcileRestoredSnapshot(liveIds: ReadonlySet<string>): void {
        const snapshot = this.restoredSnapshot;
        this.restoredSnapshot = null;
        if (!snapshot || snapshot.size === 0) return;
        let persisted: Record<string, MirrorLookupSession> | null = null;
        let recorded = 0;
        // B-150 candidates: built from the SAME pass, so the resume id a row
        // gets in the archive is exactly the one auto-restore would use.
        const candidates: AutoRestoreCandidate[] = [];
        for (const [id, info] of snapshot) {
            if (liveIds.has(id)) continue;
            // Already archived by the daemon that watched it die — an ordinary
            // close record must never be downgraded to a daemon-gap one.
            if (this.closedTerminals.some((r) => r.id === id)) continue;
            persisted ??= readPersistedSessions();
            const mirror = pickMirrorForTerminal(persisted, id);
            this.closedTerminals = appendClosedTerminal(this.closedTerminals, {
                id,
                title: info.title,
                cwd: info.cwd,
                tags: info.tags,
                manual: info.manual,
                ...(info.attachTmux ? { attachTmux: info.attachTmux } : {}),
                ...(info.projectId ? { projectId: info.projectId } : {}),
                ...seenGeometry(info.cols, info.rows),
                mirrorSessionId: mirror?.sessionId,
                claudeSessionId: mirror?.claudeSessionId,
                reason: 'daemon-gap',
                closedAt: info.seenAt,
            });
            recorded++;
            candidates.push({
                id,
                title: info.title,
                cwd: info.cwd,
                tags: info.tags,
                manual: info.manual,
                ...(info.projectId ? { projectId: info.projectId } : {}),
                ...seenGeometry(info.cols, info.rows),
                seenAt: info.seenAt,
                claudeSessionId: mirror?.claudeSessionId,
            });
        }
        if (recorded > 0) {
            saveClosedTerminals(this.closedTerminals);
            logger.debug(`[WEB TERMINAL] daemon gap: archived ${recorded} terminal(s) from the persisted snapshot`);
        }
        // Fire-and-forget: reading settings is async and the tracking tick must
        // not wait on it (nor on six claude processes booting).
        if (candidates.length > 0) void this.autoRestore(candidates, liveIds);
    }

    /**
     * B-150: bring the last working set back without anyone clicking.
     *
     * Selection (pure, terminal/autoRestore.ts) is deliberately stingy — the
     * only real hazard here is resource blast: one idle claude ≈ 400MB, and the
     * 2026-08-23 working set of 22 measured 9.1GB on a 24GB machine. Anything
     * beyond the cap keeps its one-click ↻ in the archive (B-149), and the
     * summary says what was skipped: a silent cap reads as "all restored".
     */
    private async autoRestore(candidates: AutoRestoreCandidate[], liveIds: ReadonlySet<string>): Promise<void> {
        if (this.autoRestoreDone || this.shuttingDown) return;
        this.autoRestoreDone = true;
        try {
            if (!isTmuxAvailable()) return;   // no tmux → nothing survives anyway
            const settings = await readSettings();
            const config = resolveAutoRestoreConfig(settings as unknown as Record<string, unknown>);
            // B-547: the restored `claude --resume` should carry hooks; the
            // version probe started with tracking moments ago.
            await this.claudeVersion.settled(3_000);
            const selection = selectAutoRestore(candidates, {
                now: Date.now(),
                config,
                liveIds,
                cwdExists: (cwd) => {
                    try { return existsSync(cwd) && statSync(cwd).isDirectory(); } catch { return false; }
                },
            });
            for (const plan of selection.plans) {
                if (this.shuttingDown) {
                    logger.debug('[WEB TERMINAL] auto-restore aborted: daemon shutting down');
                    return;
                }
                const ok = this.restoreOneTerminal(plan);
                if (!ok) continue;
                this.autoRestoredIds.set(plan.terminalId, Date.now());
                this.requestListRefresh();
                if (plan !== selection.plans[selection.plans.length - 1]) {
                    await new Promise((r) => setTimeout(r, AUTO_RESTORE_STAGGER_MS));
                }
            }
            const line = autoRestoreSummary(selection);
            if (line) {
                logger.info(`[WEB TERMINAL] auto-restore: ${line}`);
                try { this.onAutoRestoreSummaryCb?.(line); } catch (e) {
                    logger.debug(`[WEB TERMINAL] auto-restore report failed: ${e}`);
                }
            }
        } catch (e) {
            // Never let a restore failure take the tracking loop with it.
            logger.debug(`[WEB TERMINAL] auto-restore failed: ${e}`);
        }
    }

    /**
     * Recreate ONE terminal cold: the original id (so the web reattaches to the
     * same row and the archive dedupes), the original cwd and title, the same
     * create-only env markers the interactive path sets — VH_TERMINAL_ID above
     * all, or the resumed claude could not re-bind its mirror (B-105) and the
     * NEXT restart would find no conversation to resume.
     *
     * No pty is attached: the session stays cold until a web client opens it,
     * exactly like a terminal whose pty was reaped.
     */
    private restoreOneTerminal(plan: AutoRestorePlan): boolean {
        return this.createDetachedTerminal(plan);
    }

    /**
     * B-265: `restore-terminal` — bring ONE closed terminal back with its
     * original id / cwd / title (+ manual flag) / tags and, when the record
     * knows a claude conversation whose JSONL is still on disk, `claude
     * --resume` injected. Idempotent: an id whose tmux session already exists
     * is a success. The closed record is left to `pruneClosedAgainstLive` (the
     * next tick sees the id live again); the tombstone is deliberately kept —
     * a live tmux session attaches regardless, and dropping it would re-open
     * the stale-client resurrection hole B-149 closed.
     */
    restoreClosedTerminal(terminalId: unknown): { type: 'success'; terminalId: string } | { type: 'error'; reason: 'invalid-id' | 'no-record' | 'missing-cwd' | 'create-failed' | 'no-tmux' | 'tmux-session-gone' } {
        if (typeof terminalId !== 'string' || !TERMINAL_ID_RE.test(terminalId)) return { type: 'error', reason: 'invalid-id' };
        if (!isTmuxAvailable()) return { type: 'error', reason: 'no-tmux' };
        const record = this.closedTerminals.find((r) => r.id === terminalId);
        if (!record) return { type: 'error', reason: 'no-record' };
        const env = ptyEnv();
        const alive = spawnSync('tmux', tmuxArgs(['has-session', '-t', `=vh-${terminalId}:`]),
            { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
        const plan = planTerminalRestore(record, {
            tmuxAlive: alive,
            cwdExists: (cwd) => {
                try { return existsSync(cwd) && statSync(cwd).isDirectory(); } catch { return false; }
            },
            // B-478: every Claude config dir the user might have pointed a shell at.
            conversationExists: (cwd, claudeSessionId) => locateClaudeConversation(cwd, claudeSessionId) !== null,
            // B-273: only consulted for records that were attach terminals.
            // Unbounded: the panel's 50-row cap must not hide a restore target.
            userSessions: record.attachTmux ? this.listUserTmuxSessions(Infinity) : [],
            attachSocket: process.env[VH_TMUX_SOCKET_ENV],
            homeDir: os.homedir(),
        });
        if (plan.kind === 'already-live') return { type: 'success', terminalId };
        if (plan.kind === 'error') return { type: 'error', reason: plan.reason };
        if (!this.createDetachedTerminal(plan)) return { type: 'error', reason: 'create-failed' };
        logger.info(`[WEB TERMINAL] restored closed terminal ${terminalId} in ${plan.cwd}${plan.attachTmux ? ` (attached tmux session ${plan.attachTmux})` : plan.command ? ' (conversation resumed)' : ''}`);
        this.kickListRefresh();
        return { type: 'success', terminalId };
    }

    /** Shared cold-create for auto-restore (B-150) and restore-terminal
     *  (B-265): same create-only env as the interactive path, title/tags
     *  written back, optional startup command injected. */
    private createDetachedTerminal(plan: { terminalId: string; cwd: string; title?: string; manual?: boolean; tags?: string[]; projectId?: string; command?: string; attachTmux?: string; cols?: number; rows?: number }): boolean {
        const env = ptyEnv();
        const name = `vh-${plan.terminalId}`;
        // Idempotence guard #2 (after the live-set filter): if it exists, leave
        // it alone. Two daemons racing must not double-create.
        const exists = spawnSync('tmux', tmuxArgs(['has-session', '-t', `=${name}:`]),
            { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
        if (exists) return false;
        // B-550: the life that ended becomes the archive replayed above the
        // rebuilt session — before new-session, so no checkpoint slips between.
        const undoPromote = plan.attachTmux ? undefined : this.scrollback.promote(plan.terminalId);
        const envFlags = tmuxSupportsEnvFlag() ? [
            '-e', CLAUDE_CLASSIC_RENDERER_ENV,
            '-e', `VH_TERMINAL_ID=${plan.terminalId}`,
            '-e', `VH_HAPPY_HOME_DIR=${configuration.happyHomeDir}`,
        ] : [];
        // B-287: recreate at the size the pane last had (persisted from the
        // list-sessions read), so the device that used it last opens it with
        // no resize — claude's one-shot welcome banner is printed once and
        // never repainted, so any later reflow leaves it torn. Unknown → the
        // historical default; the first web open still resizes as before.
        const { cols, rows } = coldCreateGeometry(plan);
        const created = spawnSync('tmux', tmuxArgs(tmuxNewSessionArgs(name, cols, rows, plan.cwd, envFlags, defaultShell())),
            { stdio: 'ignore', timeout: TMUX_CREATE_TIMEOUT_MS, env });
        // Some tmux builds have returned status 0 even when the server socket
        // could not be created. Verify the durable session itself before
        // recording a restore or reporting success.
        const live = created.status === 0 && spawnSync('tmux', tmuxArgs(['has-session', '-t', `=${name}:`]),
            { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
        if (!live) {
            undoPromote?.(); // B-550: not rebuilt (e.g. duplicate after a has-session timeout) → no archive
            logger.debug(`[WEB TERMINAL] auto-restore: tmux create failed for ${plan.terminalId}`);
            return false;
        }
        if (plan.title) {
            spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${name}:`, '@vh_title', plan.title]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
            // A user-renamed title stays pinned; otherwise no manual flag, so
            // the normal auto-follow takes over as soon as claude sets its
            // own pane title.
            if (plan.manual) {
                spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${name}:`, '@vh_title_manual', '1']),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
            }
        }
        const tags = plan.tags !== undefined ? validateTerminalTags(plan.tags) : undefined;
        if (tags && tags.length > 0) {
            spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${name}:`, '@vh_tags', JSON.stringify(tags)]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
        }
        if (plan.attachTmux) {
            spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${name}:`, '@vh_attach', plan.attachTmux]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
        }
        const projectId = validateTerminalProjectId(plan.projectId);
        if (projectId) {
            spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${name}:`, '@vh_project', projectId]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
        }
        if (plan.command) {
            // B-547: a daemon-typed `claude …` carries the status hooks.
            const command = withTerminalHooks(plan.command, plan.terminalId, this.claudeVersion.current());
            for (const argv of startupInjectionArgs(name, command)) {
                spawnSync('tmux', tmuxArgs(argv), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
            }
        }
        logger.info(`[WEB TERMINAL] cold-created ${plan.terminalId} in ${plan.cwd}`);
        return true;
    }

    /** Mirror the in-memory cache to disk, but only when something a restart
     *  would care about changed (see liveSnapshotChanged). */
    private persistLiveSnapshot(live: ReadonlyMap<string, SeenTerminalInfo>, now: number): void {
        const candidate = new Map<string, LiveTerminalInfo>();
        for (const [id, info] of live) candidate.set(id, { title: info.title, cwd: info.cwd, tags: info.tags, manual: info.manual, ...(info.attachTmux ? { attachTmux: info.attachTmux } : {}), ...(info.projectId ? { projectId: info.projectId } : {}), ...seenGeometry(info.cols, info.rows), seenAt: now });
        if (!liveSnapshotChanged(this.lastPersistedSnapshot, candidate)) return;
        this.lastPersistedSnapshot = candidate;
        saveLiveSnapshot(candidate);
    }

    /** Drop de-dup entries for terminals that no longer exist, so a long-lived
     *  daemon can't accumulate one number per terminal ever created. */
    private pruneActivityTable(list: TerminalListItem[]): void {
        const alive = new Set(list.map((t) => t.id));
        for (const id of this.terminals.keys()) alive.add(id);
        for (const id of Object.keys(this.lastActivityEmitted)) {
            if (!alive.has(id)) delete this.lastActivityEmitted[id];
        }
    }

    /** Feed this tick's agentState observations into the transition tracker
     *  and surface any resulting notification events. Disappeared terminals
     *  are pruned so per-terminal state can't leak. Never throws. */
    private trackNotifications(list: TerminalListItem[]): void {
        if (!this.onNotify) return;
        const now = Date.now();
        this.notifyTracker.prune(list.map((t) => t.id));
        for (const item of list) {
            const event = this.notifyTracker.observe(item.id, item.agentState, now, item.agentKind,
                { authoritative: this.hookSourced.has(item.id) });
            if (!event) continue;
            try {
                this.onNotify({ terminalId: item.id, title: item.title || 'Terminal', event });
            } catch (e) {
                logger.debug(`[WEB TERMINAL] notify callback failed: ${e}`);
            }
        }
    }

    /** Detach ptys that have NO subscribers and have been idle past the timeout.
     *  WHY the subscriber gate: a watched terminal must stay live even when
     *  quiet (the user is reading, not typing); only genuinely orphaned sessions
     *  are reaped. The tmux `vh-<id>` session survives, so reopening reattaches
     *  instantly with a fresh snapshot. */
    private reapIdle() {
        const now = Date.now();
        // Held history snapshots expire on the same tick — no separate timer,
        // and the store stays a pure state machine (B-121).
        this.snapshots.sweep(now);
        for (const [id, session] of [...this.terminals]) {
            // B-486: detaching a direct pty KILLS its shell (there is no tmux
            // session to survive it). Those are listed and closable now, so an
            // unwatched one stays until the user closes it or the cap evicts.
            if (session.direct) continue;
            if (session.subscribers === 0 && now - session.lastTouch > SESSION_IDLE_MS) {
                logger.debug(`[WEB TERMINAL] reaping orphaned idle session ${id} (idle ${Math.round((now - session.lastTouch) / 60000)}m)`);
                this.detach(id);
            }
        }
    }

    /** Enforce the live-pty cap by detaching the least-recently-touched sessions
     *  that currently have no subscribers (their tmux sessions survive). Never
     *  evicts a session someone is actively watching. */
    private enforceCap() {
        while (this.terminals.size >= MAX_LIVE_SESSIONS) {
            // Prefer the least-recently-touched UNWATCHED session. But the cap is a
            // HARD safety limit against exhausting the system PTY pool
            // (kern.tty.ptmx_max ~511 → spawn failures → black screens), so if
            // every live pty claims a watcher — e.g. a crashed tab that never sent
            // terminal-close, inflating its subscriber count — we must still make
            // progress: fall back to force-evicting the global LRU. Its tmux
            // session survives; a genuine watcher just gets a reconnect snapshot.
            let unwatchedVictim: string | null = null; let unwatchedOldest = Infinity;
            let anyVictim: string | null = null; let anyOldest = Infinity;
            for (const [id, s] of this.terminals) {
                if (s.lastTouch < anyOldest) { anyOldest = s.lastTouch; anyVictim = id; }
                if (s.subscribers === 0 && s.lastTouch < unwatchedOldest) { unwatchedOldest = s.lastTouch; unwatchedVictim = id; }
            }
            const victimId = unwatchedVictim ?? anyVictim;
            if (!victimId) break; // no sessions at all
            if (!unwatchedVictim) logger.debug(`[WEB TERMINAL] pty cap reached with all sessions claiming watchers; force-evicting LRU ${victimId}`);
            else logger.debug(`[WEB TERMINAL] pty cap reached (${this.terminals.size}); evicting LRU ${victimId}`);
            this.detach(victimId);
        }
    }

    /** All web views become unreachable the instant the daemon's own socket to
     *  the server drops, so no terminal can still be watched. Reset every
     *  subscriber count to 0 — a view that never got to send terminal-close
     *  (socket blip, tab crash) would otherwise leave its count inflated and
     *  wedge the pty permanently un-reapable. Views re-subscribe (++ from 0) on
     *  reconnect. Called from the socket 'disconnect' handler. */
    resetSubscribers() {
        for (const s of this.terminals.values()) s.subscribers = 0;
    }

    /** B-878: share grants that attached a terminal view-only, by terminal id. */
    private viewOnlyShares = new Map<string, Set<string>>();

    private noteShareAttach(terminalId: string, grantId: string | undefined, viewOnly: boolean): void {
        if (typeof grantId !== 'string' || !grantId) return;
        const set = this.viewOnlyShares.get(terminalId) ?? new Set<string>();
        if (viewOnly) set.add(grantId); else set.delete(grantId);
        if (set.size > 0) this.viewOnlyShares.set(terminalId, set); else this.viewOnlyShares.delete(terminalId);
    }

    /**
     * B-878 second layer: input / resize tagged with a grant that attached this
     * terminal view-only is dropped (the broker should never forward it). Logs
     * the fact only — never the bytes.
     */
    dropViewOnlyShareEvent(kind: 'input' | 'resize', terminalId: unknown, grantId: unknown): boolean {
        if (typeof terminalId !== 'string' || typeof grantId !== 'string') return false;
        if (!this.viewOnlyShares.get(terminalId)?.has(grantId)) return false;
        logger.debug(`[WEB TERMINAL] dropped ${kind} from a view-only share on ${terminalId}`);
        return true;
    }

    /** B-878: the tmux window's current size for `vh-<id>`, or null. */
    private readTmuxWindowSize(id: string): { cols: number; rows: number } | null {
        if (!isTmuxAvailable()) return null;
        try {
            const r = spawnSync('tmux', tmuxArgs(['display-message', '-p', '-t', `=vh-${id}:`, '#{window_width} #{window_height}']),
                { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            return r.status === 0 ? parseTmuxWindowSize(r.stdout) : null;
        } catch {
            return null;
        }
    }

    /** Update the emitter when the socket reconnects. */
    setEmit(emit: EmitFn) {
        this.emit = emit;
    }

    /**
     * Subscribe to a terminal, creating the pty+headless session if it doesn't
     * exist yet. Reopening an existing id does NOT recreate the pty — it just
     * re-subscribes and returns a snapshot or a seq-based replay of the gap.
     */
    async open(opts: OpenTerminalOptions, onSubscribed?: () => void): Promise<OpenTerminalResult> {
        const cols = Math.max(2, Math.floor(opts.cols ?? 80));
        const rows = Math.max(2, Math.floor(opts.rows ?? 24));
        const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : os.homedir();
        const id = opts.terminalId && /^[a-zA-Z0-9_-]{1,64}$/.test(opts.terminalId)
            ? opts.terminalId
            : randomBytes(5).toString('hex');
        const lines = opts.streamMode === 'lines';

        const existing = this.terminals.get(id);
        // An operator attach of the same grant (tier raised) lifts the view-only mark.
        if (!opts.viewOnly) this.noteShareAttach(id, opts.shareGrantId, false);
        if (opts.viewOnly) {
            // B-878: a share viewer never resizes the owner's pane and never
            // creates. Re-enter as a plain attach declaring the pane's OWN size
            // (applyResize then sees no change), and echo that size so the
            // viewer renders at the owner's width.
            const geometry = viewOnlyGeometry(existing ? { cols: existing.cols, rows: existing.rows } : undefined, existing ? null : this.readTmuxWindowSize(id), { cols, rows });
            const result = await this.open({
                ...opts, viewOnly: false, attachOnly: true, shareGrantId: undefined,
                startupCommand: undefined, attachTmux: undefined, projectId: undefined,
                cols: geometry.cols, rows: geometry.rows,
            });
            this.noteShareAttach(result.terminalId, opts.shareGrantId, true);
            return { ...result, viewOnly: true, paneCols: result.paneCols ?? geometry.cols, paneRows: result.paneRows ?? geometry.rows };
        }
        if (existing) {
            // B-273: a repeated create-open (StrictMode double effect, lost
            // reply replayed with fresh=1) must echo the attach fact of the
            // LIVE session, or the web reports "attach unsupported" wrongly.
            const echo = opts.attachTmux && !(opts.attachOnly || opts.resub) && existing.attachedTmux?.name === opts.attachTmux.name
                ? { attachedTmux: existing.attachedTmux } : {};
            // Re-subscribe to the live session. The transport stays; we only
            // bump the subscriber count and resize to the (possibly new) client
            // geometry.
            //
            // `resub` marks a catch-up from a viewer that ALREADY holds a
            // subscription (visibility/reconnect refresh): it must not inflate
            // the count — each catchUp used to +1 while terminal-close only
            // ever -1'd once, permanently pinning the pty past the idle reaper
            // (subs=2→3→4 observed in the field). Old webs never send the flag
            // and keep the (conservative) legacy behavior.
            if (!opts.resub || existing.subscribers === 0) {
                existing.subscribers += 1;
                // A CLI lease must own its count before the async snapshot:
                // both a failed capture and a racing detach can release it.
                onSubscribed?.();
            }
            existing.lastTouch = Date.now();
            this.applyResize(existing, cols, rows);
            // Ring hit → replay, identical to v1 apart from the echoed
            // capability (the client latches streamMode per mount, so EVERY
            // response has to carry it).
            if (opts.fromSeq !== undefined && existing.ringCovers(opts.fromSeq)) {
                const chunks = existing.chunksAfter(opts.fromSeq);
                logger.debug(`[WEB TERMINAL] re-subscribed ${id} (subs=${existing.subscribers}, mode=replay, seq=${existing.seq})`);
                return {
                    terminalId: id, tmuxSession: existing.tmuxSession, seq: existing.seq,
                    mode: 'replay', chunks,
                    // B-287: a replay carries no restore, so without this the
                    // adopting client had no authoritative width and fell back
                    // to its own guess — the door through which a stale device
                    // width leaked in. Announced = what we last told clients.
                    ...(lines ? { streamMode: 'lines' as const, paneCols: existing.announcedCols ?? existing.cols, paneRows: existing.announcedRows ?? existing.rows } : {}),
                    ...echo,
                };
            }
            if (lines && existing.transport.kind === 'control') {
                // RUNNING client: ingestion never pauses (a dropped chunk would
                // be an invisible content hole for every other subscriber). The
                // capture only READS the seq at its anchor; chunks at or below
                // it dedup client-side against the snapshot baseline.
                return { ...(await this.linesSnapshotResponse(id, existing)), ...echo };
            }
            const state = existing.subscribeState(opts.fromSeq);
            logger.debug(`[WEB TERMINAL] re-subscribed ${id} (subs=${existing.subscribers}, mode=${state.mode}, seq=${state.seq})`);
            return { terminalId: id, tmuxSession: existing.tmuxSession, ...state, ...echo };
        }

        // Attach-only opens (viewer catch-ups via `resub`, and every new-web
        // open except the fresh-create one) must NEVER create a session: with
        // create-or-attach semantics, a terminal deleted from the sidebar was
        // resurrected by its own still-mounted screen (kill → catch-up open →
        // `new-session -A` recreated `vh-<id>` → the list push re-adopted it
        // everywhere — the "terminal won't delete" bug), or by refreshing its
        // URL. No live pty and no tmux session ⇒ the terminal is gone; fail
        // honestly and let the client drop the row. ('terminal-gone' is the
        // contract string the web matches on — see machineOpenTerminal.)
        if (opts.attachOnly || opts.resub) {
            const alive = isTmuxAvailable() && spawnSync('tmux', tmuxArgs(['has-session', '-t', `=vh-${id}:`]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() },
            ).status === 0;
            if (!alive) throw new Error('terminal-gone');
        } else if (this.tombstones[id]) {
            // A CREATE request for a previously-killed id = a stale client
            // replaying legacy create-or-attach (fresh creates use random
            // ids). If the tmux session somehow exists (resurrected before
            // this guard shipped) attach honestly; otherwise refuse — the
            // terminal stays deleted no matter how old the client is.
            const alive = isTmuxAvailable() && spawnSync('tmux', tmuxArgs(['has-session', '-t', `=vh-${id}:`]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() },
            ).status === 0;
            if (!alive) {
                logger.debug(`[WEB TERMINAL] refused stale-client resurrection of tombstoned ${id}`);
                throw new Error('terminal-gone');
            }
        }

        // B-150: opening it IS the acknowledgement — drop the restored badge.
        this.clearRestoredMark(id);

        const env = ptyEnv();
        // Only the no-tmux fallback spawns a process of its own; the tmux path
        // attaches a control client instead (which needs no argv here).
        let file = defaultShell();
        let args: string[] = [];
        let tmuxSession: string | undefined;
        let attachedTmux: { id: string; name: string } | undefined;
        if (opts.attachTmux && !(opts.attachOnly || opts.resub) && !isTmuxAvailable()) {
            // B-273: attach needs tmux; never fall through to the pty shell.
            throw new Error('tmux-unavailable');
        }

        if (isTmuxAvailable()) {
            tmuxSession = `vh-${id}`;
            // ── NEW vs ATTACH ─────────────────────────────────────────────────
            // Create the session HERE, synchronously: `new-session -d` exits
            // non-zero ("duplicate session") when the session already exists, so
            // its exit status is an ATOMIC "did WE just create it" signal — no
            // separate has-session probe whose answer could go stale between
            // probe and create (two devices opening the same id concurrently
            // can't both observe "new"). Only a genuinely-created session gets
            // the startup command; every re-attach (daemon restart, reaped pty,
            // another device) sees "duplicate" and injects nothing.
            let createdNew = false;
            // Classic-renderer default for claude launched inside this session
            // (see CLAUDE_CLASSIC_RENDERER_ENV). `-e` is create-only: it sets
            // the initial pane's environment on creation and is ignored when
            // `-A` attaches to an existing session. Gated on tmux ≥3.2 — an
            // older tmux rejects the unknown flag and would fail the create.
            // B-105: VH_TERMINAL_ID marks every shell in this terminal so the
            // global claude hook forwarder can bind hand-typed claude sessions
            // to this terminal's mirror; VH_HAPPY_HOME_DIR routes the forwarder
            // to THIS daemon variant's daemon.state.json (dev/stable twins must
            // not cross-bind). Create-only like the renderer env — pre-existing
            // terminals honestly lack the marker (spec: no retro-injection).
            const envFlags = tmuxSupportsEnvFlag() ? [
                '-e', CLAUDE_CLASSIC_RENDERER_ENV,
                '-e', `VH_TERMINAL_ID=${id}`,
                '-e', `VH_HAPPY_HOME_DIR=${configuration.happyHomeDir}`,
            ] : [];
            // Attach-only opens skip BOTH creation paths (this pre-create and
            // the pty script's `new-session -A` below): the has-session gate
            // above said the session exists, and racing a concurrent kill must
            // fail the attach, not quietly recreate the session.
            const attachOnly = !!(opts.attachOnly || opts.resub);
            // B-273: resolve the attach target BEFORE creating anything, so a
            // stale/foreign target never leaves an orphan vh session behind.
            const attachTarget = !attachOnly && opts.attachTmux ? this.resolveAttachTarget(opts.attachTmux) : undefined;
            if (!attachOnly) {
                try {
                    // env: THIS call may boot the tmux server, which pins its
                    // environment for the life of the server — without ptyEnv() a
                    // daemon launched from launchd/GUI would hand every session a
                    // PATH missing ~/.local/bin and a C locale (CJK width breakage).
                    // The pty's attach script (below) gets the same env via
                    // pty.spawn, so both creation paths agree. Later tmux calls
                    // pass it too — harmless once the server runs (env doesn't
                    // re-stick), correct when one of them is the first to boot it.
                    const created = spawnSync('tmux', tmuxArgs(tmuxNewSessionArgs(tmuxSession, cols, rows, cwd, envFlags, defaultShell())),
                        { stdio: 'ignore', timeout: TMUX_CREATE_TIMEOUT_MS, env });
                    createdNew = created.status === 0;
                } catch {
                    // tmux hiccup — the pty script's `new-session -A` below still
                    // covers creation; we just lose startup injection this once.
                }
            }
            // Session-scoped options (mouse off / history-limit — see the
            // setOpts comment below for rationale) plus the idempotent
            // server-scoped clipboard ones. Applied on EVERY open — create AND
            // reattach: the copies kept in the pty script only ever run when
            // `-A` itself creates the session; with the session pre-existing
            // the script's exec attach blocks first, so a reattach through the
            // script alone never (re)applies them (observed in the wild: a
            // session with `mouse` unset after the pre-create landed). All
            // idempotent, so re-running on every open is free; if the session
            // doesn't exist yet because the pre-create failed, these fail
            // best-effort and the script fallback still covers it.
            // (`=name:` = exact-match target, see startupInjectionArgs.)
            const optArgs = [
                ['set-option', '-t', `=${tmuxSession}:`, 'mouse', 'off'],
                ['set-option', '-t', `=${tmuxSession}:`, 'history-limit', '5000'],
                // Native-terminal feel: hide tmux's green status bar. The web
                // header already shows the session title, so the bar is pure
                // tmux noise there. Session-scoped ⇒ a LOCAL `tmux attach -t
                // vh-*` for debugging also loses the bar — accepted trade-off
                // (`tmux set -t <sess> status on` brings it back if needed).
                // tmux reflows the pane to reclaim the row by itself; the
                // copy-mode position indicator ([0/1234], top-right) lives in
                // the pane, not the bar, so scrollback review keeps its signal.
                ['set-option', '-t', `=${tmuxSession}:`, 'status', 'off'],
                // Re-emit the pane's title to the attach client (OSC 0), with
                // the raw pane_title as the string. This is what makes the
                // headless Terminal's onTitleChange fire for LIVE sessions —
                // a zero-subprocess title event feeding the list tracker —
                // instead of waiting for the next tmux poll. Session-scoped;
                // the web xterm also sees the OSC, which is inert there.
                ['set-option', '-t', `=${tmuxSession}:`, 'set-titles', 'on'],
                ['set-option', '-t', `=${tmuxSession}:`, 'set-titles-string', '#{pane_title}'],
                // B-287: re-assert on EVERY open, not just at create. A session
                // made before the create-time override (pre-0.2.96) or under a
                // user `window-size manual`/`smallest` silently refuses
                // `refresh-client -C`, so the pane freezes at whatever width the
                // first viewer set and no later device can widen it. `-w -q` so
                // an older tmux without the option does not fail the open.
                ['set-option', '-w', '-q', '-t', `=${tmuxSession}:`, 'window-size', 'latest'],
                ['set-option', '-g', 'set-clipboard', 'on'],
                ['set-option', '-ga', 'terminal-features', ',xterm-256color:clipboard'],
            ];
            for (const a of optArgs) {
                try { spawnSync('tmux', tmuxArgs(a), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }); } catch { /* best-effort */ }
            }
            if (createdNew) {
                attachedTmux = this.injectIntoCreated(tmuxSession, attachTarget, opts.startupCommand, env, opts.projectId);
            } else if (opts.attachTmux && !attachOnly) {
                // B-273: the session already existed (duplicate create — a
                // lost RPC reply replayed with fresh=1, StrictMode's double
                // effect). Echo from session TRUTH, not from "did we create":
                // otherwise the web would wrongly report "attach unsupported".
                const stored = spawnSync('tmux', tmuxArgs(['show-options', '-qv', '-t', `=${tmuxSession}:`, '@vh_attach']),
                    { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env });
                const name = stored.status === 0 && typeof stored.stdout === 'string' ? stored.stdout.replace(/\r?\n$/, '') : '';
                if (name && name === opts.attachTmux.name) attachedTmux = { id: opts.attachTmux.id, name };
            }
            // Create-or-noop the tmux session detached in the background, then
            // this pty becomes its single stable client. We keep the one-time
            // `attach -d` so that if the user ALSO ran a local `tmux attach`, the
            // local client is bumped and the session size follows THIS pty (two
            // clients clamp the session to the smaller size and garble redraws).
            // Unlike the old model we no longer pre-`detach-client` on every open
            // and we no longer recreate the pty on re-subscribe: the daemon keeps
            // exactly one steady client for the session's whole life, so there is
            // no client churn to jitter against. id is validated to [A-Za-z0-9_-],
            // cols/rows are ints → safe to inline.
            // B-121: the session-scoped options are applied ONCE, above, by the
            // optArgs spawnSync loop — the v1 copies inlined into the pty's
            // `/bin/sh -c` script are gone with the pty itself. Kept here as the
            // record of WHY each option exists:
            //  Session-scoped (`-t`, touch only THIS vh- session):
            //   - mouse OFF: with mouse on, tmux swallows drag as its own mouse
            //     events so the browser never gets a selection → copy broke (esp.
            //     on Mac). Off ⇒ plain drag makes a normal browser selection
            //     (copy-on-select handles the rest). Wheel scrolls xterm's own
            //     scrollback; the deep tmux history is still reachable via
            //     keyboard copy-mode (prefix + [).
            //   - history-limit: deep scrollback for panes in the session.
            //     B-121 raised it 2000 → 5000 to match HEADLESS_SCROLLBACK and
            //     the web xterm's own scrollback: in the lines-mode channel the
            //     open-time `capture-pane -S -N` reads THIS history to backfill
            //     the browser's scrollback, so tmux's depth is now the ceiling
            //     on how far a user can scroll back after a reconnect (it used
            //     to be pure copy-mode review depth). NOTE it only affects panes
            //     created AFTER it's set — pre-B-121 sessions keep 2000, an
            //     honest degradation rather than a retro-fix.
            //   - status OFF: native-terminal feel — the web renders these
            //     sessions as plain terminals, so tmux's green status bar is
            //     noise (the web header owns the title). tmux reclaims the row
            //     and reflows on its own. See the optArgs copy above for the
            //     local-attach trade-off.
            //  Server-scoped (`-g`, no session-scoped equivalent exists):
            //   - set-clipboard on + terminal-features …:clipboard: make tmux
            //     emit an OSC 52 escape when copying (keyboard copy-mode yank), so
            //     the web xterm (with @xterm/addon-clipboard) mirrors it into the
            //     browser clipboard. Benign + desirable globally.
            // The v1 pty script also carried a `new-session -A` fallback for the
            // case where the pre-create above failed. A control client cannot
            // create anything, so the fallback moves here — one honest retry,
            // and only for opens that are ALLOWED to create (an attach-only
            // open racing a kill must fail, not resurrect).
            if (!attachOnly && !createdNew) {
                const alive = spawnSync('tmux', tmuxArgs(['has-session', '-t', `=${tmuxSession}:`]),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
                if (shouldUseDirectPtyFallback(attachOnly, createdNew, alive)) {
                    const retry = spawnSync('tmux', tmuxArgs(tmuxNewSessionArgs(tmuxSession, cols, rows, cwd, envFlags, defaultShell())),
                        { stdio: 'ignore', timeout: TMUX_CREATE_TIMEOUT_MS, env });
                    createdNew = retry.status === 0;
                    // Same post-create work as the primary path (B-273: an
                    // attach request must never end up as a bare shell here).
                    if (createdNew) attachedTmux = this.injectIntoCreated(tmuxSession, attachTarget, opts.startupCommand, env, opts.projectId);
                }
            }
            // A hosted notebook can expose a tmux binary but still reject
            // session creation. Fall back to a direct PTY instead of opening a
            // control client for a session that never existed.
            if (!attachOnly && !createdNew) {
                const alive = spawnSync('tmux', tmuxArgs(['has-session', '-t', `=${tmuxSession}:`]),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
                if (!alive) {
                    // B-273: an attach request has no meaning in a bare PTY.
                    if (attachTarget) throw new Error('tmux-unavailable');
                    logger.info(`[WEB TERMINAL] tmux session creation unavailable; using direct PTY for ${id}`);
                    tmuxSession = undefined;
                }
            }
        } else {
            file = defaultShell();
            args = [];
        }

        // Bound live sessions before spawning another transport.
        this.enforceCap();

        let session: TerminalSession;
        if (tmuxSession) {
            // ── Control-mode transport ───────────────────────────────────────
            // No pty, no `-d`: a control client that never calls
            // `refresh-client -C` does not even take part in the window size,
            // so there is no client to kick. (`refresh-client -C` IS sent — in
            // the capture batch and on every resize — so geometry still follows
            // the last client to speak, exactly like v1.)
            const created = new TerminalSession(id, {
                kind: 'control',
                client: undefined as unknown as ControlClient, // replaced below
            }, tmuxSession, cols, rows);
            created.onOutputChunk = (chunk) => {
                this.emit('terminal-output', { terminalId: id, data: chunk.data, seq: chunk.seq });
                this.noteActivity();
            };
            const client = new ControlClient(tmuxSession, env, {
                onOutput: (pane, data) => {
                    if (this.terminals.get(id) !== created) return;
                    // Pre-anchor output on a FRESH spawn is already inside the
                    // capture we are about to send — ingesting it would double
                    // the content. (Never true for a running client.)
                    if (!created.ingesting) return;
                    // Single-pane declaration: a split the user made locally is
                    // not mirrored (spec D1).
                    if (created.paneId && pane !== created.paneId) return;
                    created.pushOutput(data);
                },
                onNotification: (name, args2) => {
                    if (this.terminals.get(id) !== created) return;
                    if (name === 'layout-change') {
                        // v2 no longer kicks other clients, so a LOCAL
                        // `tmux attach` can resize the window under us. The
                        // headless screen has to follow or serialize()/the agent
                        // probe drift out of alignment with the real pane.
                        const size = parseLayoutSize(args2);
                        if (!size) return;
                        if (size.cols === created.announcedCols && size.rows === created.announcedRows) return;
                        // resizeHeadless flushes any coalesced pre-resize output
                        // first (B-334), so the marker below can never be given a
                        // seq ahead of bytes that were printed before it.
                        created.resizeHeadless(size.cols, size.rows);
                        created.announcedCols = size.cols;
                        created.announcedRows = size.rows;
                        // B-124: tell the clients WHERE in the stream the pane
                        // changed width. Injected through ingest() on purpose —
                        // it gets a seq, enters the ring and replays on catch-up
                        // exactly like content, because for a client that wraps
                        // lines itself the width IS part of the content.
                        const marker = created.ingest(geometryMarker(size.cols, size.rows));
                        this.emit('terminal-output', { terminalId: id, data: marker.data, seq: marker.seq });
                        logger.debug(`[WEB TERMINAL] ${id} pane geometry → ${size.cols}x${size.rows} (seq=${marker.seq})`);
                        return;
                    }
                    if (name === 'exit') {
                        logger.debug(`[WEB TERMINAL] control client for ${id} got %exit (${args2})`);
                    }
                },
                onExit: (code) => {
                    if (this.terminals.get(id) !== created) return;
                    // The last frame a dying shell printed is still in the
                    // coalescer — deliver it before the session goes away.
                    created.flushOutput();
                    this.terminals.delete(id);
                    this.snapshots.drop(id);
                    created.dispose();
                    this.emit('terminal-exit', { terminalId: id, exitCode: code ?? 0 });
                    // The tmux session usually died with its shell — refresh the
                    // tracked list so the terminal vanishes everywhere.
                    this.kickListRefresh();
                },
            });
            created.transport = { kind: 'control', client };
            // Fresh spawn: everything the pane printed before the anchor is
            // covered by the capture (spec D1 fresh/running split).
            created.ingesting = false;
            session = created;
        } else {
            // ── No-tmux fallback: unchanged v1 pty path ──────────────────────
            const proc = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd, env });
            // There IS no attach path here — reaching this point always means a
            // brand-new shell, so injecting the startup command as pty input is
            // safe (the kernel pty buffers it until the shell reads). '\r' = Enter.
            const startup = normalizeStartupCommand(opts.startupCommand);
            if (startup) {
                try { proc.write(startup + '\r'); } catch { /* best-effort */ }
            }
            const created = new TerminalSession(id, { kind: 'pty', pty: proc }, undefined, cols, rows);
            const createProject = validateTerminalProjectId(opts.projectId);
            created.direct = { cwd, createdAt: Date.now(), ...(createProject ? { projectId: createProject } : {}) };
            // tmux follows pane_title into @vh_title for durable terminals; a
            // direct shell only has the headless screen's OSC title.
            // Same filter as the tmux pane_title follow (hostname / shell names are not titles).
            created.onTitleChange((title) => {
                if (created.direct && !created.direct.manual) created.direct.title = deriveAutoTitle(title, os.hostname(), created.direct.cwd);
            });
            created.onOutputChunk = (chunk) => {
                this.emit('terminal-output', { terminalId: id, data: chunk.data, seq: chunk.seq });
                this.noteActivity();
            };
            proc.onData((data) => {
                if (this.terminals.get(id) !== created) return;
                created.pushOutput(Buffer.from(data, 'utf8'));
            });
            proc.onExit(({ exitCode }) => {
                if (this.terminals.get(id) !== created) return;
                created.flushOutput();
                this.terminals.delete(id);
                this.snapshots.drop(id);
                created.dispose();
                this.emit('terminal-exit', { terminalId: id, exitCode });
                this.kickListRefresh();
            });
            session = created;
        }

        session.subscribers = 1;
        if (attachedTmux) session.attachedTmux = attachedTmux;
        this.terminals.set(id, session);
        onSubscribed?.();

        // Live title events: the inner app's OSC title (re-emitted by tmux —
        // `set-titles` above) reaches the headless screen with zero subprocess
        // cost. The kick's refresh does the actual pane_title→@vh_title follow
        // through the ONE existing listSessions path, so there's no second
        // title-writing code path to keep consistent.
        session.onTitleChange(() => this.kickListRefresh());

        logger.debug(`[WEB TERMINAL] opened ${id} (${tmuxSession ? 'control' : 'pty'}) ${cols}x${rows} cwd=${cwd}`);
        // Membership may have changed (a genuinely new tmux session) — let the
        // tracker see it now instead of at the next tick.
        this.kickListRefresh();

        const echo = attachedTmux ? { attachedTmux } : {};
        if (session.transport.kind !== 'control') {
            // Fallback shell: nothing to capture, the screen starts empty.
            const state = session.subscribeState(undefined);
            return { terminalId: id, tmuxSession, ...state, ...(lines ? { streamMode: 'lines' as const } : {}), ...echo };
        }
        // The opening capture doubles as the ingest anchor, so it runs for BOTH
        // client generations — an old web still needs the headless primed (its
        // snapshot is a serialize() of it).
        const restored = await this.captureRestore(session, true);
        if (!lines) {
            const state = session.subscribeState(undefined);
            return { terminalId: id, tmuxSession, ...state, ...echo };
        }
        return { ...this.linesResponse(id, session, restored), ...echo };
    }

    /**
     * Post-create injection shared by BOTH creation sites in open(): an attach
     * request (B-273) pins the title to the user session's name (the inner
     * tmux's pane title is not reliable), stores `@vh_attach` for close
     * records / restore and types the attach line; otherwise the ordinary
     * startup command runs. Returns what to echo as `attachedTmux`.
     */
    private injectIntoCreated(
        tmuxSession: string,
        attachTarget: { id: string; name: string } | undefined,
        startupCommand: unknown,
        env: Record<string, string>,
        projectId?: unknown,
    ): { id: string; name: string } | undefined {
        // B-868: the project the create asked for — before the attach early return.
        const project = validateTerminalProjectId(projectId);
        if (project) {
            try { spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${tmuxSession}:`, '@vh_project', project]), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }); } catch { /* best-effort */ }
        }
        if (attachTarget) {
            for (const a of [
                ['set-option', '-t', `=${tmuxSession}:`, '@vh_title', attachTarget.name],
                ['set-option', '-t', `=${tmuxSession}:`, '@vh_title_manual', '1'],
                ['set-option', '-t', `=${tmuxSession}:`, '@vh_attach', attachTarget.name],
                ...startupInjectionArgs(tmuxSession, attachStartupCommand(attachTarget.id, process.env[VH_TMUX_SOCKET_ENV])),
            ]) {
                try { spawnSync('tmux', tmuxArgs(a), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }); } catch { /* best-effort */ }
            }
            logger.debug(`[WEB TERMINAL] ${tmuxSession} attaches user tmux session ${attachTarget.id} (${attachTarget.name})`);
            return { id: attachTarget.id, name: attachTarget.name };
        }
        // Startup command — ONLY into the session we just created. tmux
        // buffers pane input, so it's fine that the pane's shell may not
        // have finished starting; it runs the command once it reads.
        const normalized = normalizeStartupCommand(startupCommand);
        // B-547: `claude …` startup / resume commands carry the status hooks.
        const startup = normalized && tmuxSession.startsWith('vh-')
            ? withTerminalHooks(normalized, tmuxSession.slice(3), this.claudeVersion.current())
            : normalized;
        if (startup) {
            try {
                for (const a of startupInjectionArgs(tmuxSession, startup)) {
                    spawnSync('tmux', tmuxArgs(a), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
                }
                logger.debug(`[WEB TERMINAL] injected startup command into new session ${tmuxSession}`);
            } catch { /* injection is best-effort, never blocks the open */ }
        }
        return undefined;
    }

    /**
     * B-273: check an attach request against the live tmux server. The id
     * must be a real `$N` (session ids only reset when the tmux server
     * restarts, so a stale id from an older list simply does not exist)
     * whose CURRENT name equals the name the web saw — the name cross-check
     * is what refuses a target that was killed and re-created in between —
     * and must not be a vh-* web terminal. Throws the 'tmux-session-gone'
     * contract string. Note `display-message -t '$N'` exits 0 with an EMPTY
     * line for an unknown id (its target lookup may fail silently), which is
     * why existence is probed with `has-session` first.
     */
    private resolveAttachTarget(req: { id: string; name: string }): { id: string; name: string } {
        const id = typeof req?.id === 'string' ? req.id : '';
        const name = typeof req?.name === 'string' ? req.name : '';
        if (!TMUX_SESSION_ID_RE.test(id) || !isSafeTmuxSessionName(name) || isVhSessionName(name)) throw new Error('tmux-session-gone');
        const env = ptyEnv();
        const exists = spawnSync('tmux', tmuxArgs(['has-session', '-t', id]), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env }).status === 0;
        if (!exists) throw new Error('tmux-session-gone');
        const r = spawnSync('tmux', tmuxArgs(['display-message', '-p', '-t', id, '#{session_name}']),
            { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env });
        // Only the line terminator comes off: tmux allows leading/trailing
        // spaces in a name, and every other reader keeps them verbatim.
        const current = r.status === 0 && typeof r.stdout === 'string' ? r.stdout.replace(/\r?\n$/, '') : undefined;
        if (current !== name) throw new Error('tmux-session-gone');
        return { id, name };
    }

    /** B-273: the user's own tmux sessions (never vh-*), newest activity
     *  first. Empty when tmux is missing or no server runs. */
    /** Last raw outcome of the list-tmux-sessions spawn (diagnostics only). */
    lastUserSessionsProbe?: { status: number | null; error?: string; stderr?: string; stdoutBytes: number };

    listUserTmuxSessions(max?: number): UserTmuxSession[] {
        if (!isTmuxAvailable()) { this.lastUserSessionsProbe = { status: null, error: 'tmux-unavailable', stdoutBytes: 0 }; return []; }
        try {
            // Not latency-critical (the web waits 10 s): give a loaded box the
            // create-class budget rather than the 1.5 s probe budget — a timed
            // out listing would silently hide every session.
            const r = spawnSync('tmux', tmuxArgs(['list-sessions', '-F', USER_SESSIONS_FORMAT]),
                { encoding: 'utf8', timeout: TMUX_CREATE_TIMEOUT_MS, env: ptyEnv() });
            this.lastUserSessionsProbe = { status: r.status, error: r.error?.message, stderr: (r.stderr || '').toString().trim() || undefined, stdoutBytes: typeof r.stdout === 'string' ? r.stdout.length : 0 };
            if (r.status !== 0 || typeof r.stdout !== 'string') {
                logger.debug(`[WEB TERMINAL] list-tmux-sessions failed: ${JSON.stringify(this.lastUserSessionsProbe)}`);
                return [];
            }
            return parseUserSessions(r.stdout, max);
        } catch (e) {
            this.lastUserSessionsProbe = { status: null, error: e instanceof Error ? e.message : String(e), stdoutBytes: 0 };
            return [];
        }
    }

    /**
     * Run the opening/catch-up capture for a control session and prime the
     * daemon's own screen with it. SINGLE-FLIGHT per terminal: concurrent opens
     * and catch-ups share one capture, so two clients can never be handed
     * snapshots taken at different instants (which would duplicate scrollback
     * and reorder history — R3's推演).
     */
    private captureRestore(session: TerminalSession, fresh: boolean): Promise<RestoreOutcome> {
        const inFlight = this.captureInFlight.get(session.id);
        if (inFlight) return inFlight;
        const run = this.runCaptureBatch(session, fresh)
            .finally(() => this.captureInFlight.delete(session.id));
        this.captureInFlight.set(session.id, run);
        return run;
    }

    private async runCaptureBatch(session: TerminalSession, fresh: boolean): Promise<RestoreOutcome> {
        if (session.transport.kind !== 'control') throw new Error('capture requires a control client');
        const { client } = session.transport;
        // `=<session>:` = the ACTIVE pane of the session's current window — the
        // pane this terminal follows (single-pane declaration). Never address
        // it by index: a user's tmux.conf may set `pane-base-index 1` /
        // `base-index 1`, and `:.0` then fails with "can't find pane: 0"
        // (2026-09-01, colleague's ECS — every open died as terminal-open-timeout).
        const batch = buildCaptureBatch({
            paneTarget: `=${session.tmuxSession}:`,
            historyLines: HEADLESS_SCROLLBACK,
            smallLines: SNAPSHOT_SCROLLBACK,
            cols: session.cols,
            rows: session.rows,
        });
        // Read at the ANCHOR, synchronously (see ControlClient.onBlock): every
        // %output after this point is NOT in the capture, and everything before
        // it is.
        let seqAtAnchor = session.seq;
        const requests = batch.map((c) => ({
            command: c.command,
            label: c.key,
            onBlock: c.key === 'anchor'
                ? () => {
                    // B-334: output printed BEFORE the anchor is inside the
                    // capture. Anything still sitting in the coalescer owns no
                    // seq yet, so without this flush it would be re-delivered
                    // above `seqAtAnchor` and the client would paint it twice.
                    session.flushOutput();
                    seqAtAnchor = session.seq;
                    // A fresh client starts ingesting exactly here.
                    if (fresh) session.ingesting = true;
                }
                : undefined,
        }));
        let bodies: Buffer[];
        try {
            bodies = await client.send(requests, CAPTURE_TIMEOUT_MS);
        } catch (e) {
            // Never leave the client half-alive on a wedged capture: kill it so
            // the next open starts from a clean transport, and hand the client
            // a contract error instead of an eternal "connecting".
            logger.debug(`[WEB TERMINAL] capture batch failed for ${session.id}: ${e}`);
            if (fresh) {
                this.terminals.delete(session.id);
                session.dispose();
            }
            throw new Error(TERMINAL_OPEN_TIMEOUT);
        }
        const byKey: Partial<Record<CaptureKey, Buffer>> = {};
        batch.forEach((c, i) => { byKey[c.key] = bodies[i]; });
        const paneState = parsePaneState((byKey.panes ?? Buffer.alloc(0)).toString('utf8'));
        if (paneState) session.paneId = paneState.paneId;
        // `-C` octal-escapes the unfinished-escape tail; the decoder owns that
        // primitive, this is its only other consumer.
        // B-550: a rebuilt terminal's earlier output goes ABOVE the capture (display only, never stdin).
        const payload = withArchivedScrollback(
            assembleRestore({ ...byKey, tail: unescapeOctal(byKey.tail ?? Buffer.alloc(0)) }, paneState),
            this.scrollback.replayFor(session.id),
        );
        if (fresh) {
            // Prime the daemon's authoritative screen: agentState's zero-
            // subprocess path and an old web's serialize() snapshot both read it.
            session.restoreHeadless(payload.full);
        }
        // ONE handle per capture (see RestoreOutcome.snapshotId).
        const handle = this.snapshots.put(session.id, payload.full);
        // The anchor just set the pane to OUR geometry; that is what the client
        // must render at, and it is now the announced value.
        session.announcedCols = session.cols;
        session.announcedRows = session.rows;
        return { ...payload, seqAtAnchor, paneState, paneCols: session.cols, paneRows: session.rows, ...handle };
    }

    /** Build the lines-mode open response from a completed capture. */
    private linesResponse(id: string, session: TerminalSession, restored: RestoreOutcome): OpenTerminalResult {
        logger.debug(`[WEB TERMINAL] lines open ${id}: seq=${restored.seqAtAnchor} small=${restored.small.length}B full=${restored.full.length}B pages=${restored.totalPages} alt=${restored.alternateOn}`);
        return {
            terminalId: id,
            tmuxSession: session.tmuxSession,
            seq: restored.seqAtAnchor,
            mode: 'snapshot',
            data: restored.small.toString('base64'),
            streamMode: 'lines',
            snapshotId: restored.snapshotId,
            totalPages: restored.totalPages,
            alternateOn: restored.alternateOn,
            paneCols: restored.paneCols,
            paneRows: restored.paneRows,
        };
    }

    /** Catch-up on a RUNNING control client (ring miss / forced snapshot). */
    private async linesSnapshotResponse(id: string, session: TerminalSession): Promise<OpenTerminalResult> {
        const restored = await this.captureRestore(session, false);
        return this.linesResponse(id, session, restored);
    }

    /**
     * One page of a terminal's held history snapshot. Pages never touch the
     * ring, the headless screen or the seq counter — the deep history is a
     * completely separate transport from the live stream.
     */
    getHistoryPage(terminalId: string, snapshotId: string, page: number): TerminalHistoryPage {
        const session = this.terminals.get(terminalId);
        if (session) session.lastTouch = Date.now();
        return this.snapshots.getPage(terminalId, snapshotId, page);
    }

    /**
     * Client keystrokes → the pane. With no pty to write into, a control
     * session encodes the bytes as tmux `send-keys` commands (three channels:
     * literal ASCII / Unicode code points / `-H` hex for C0) and pushes them
     * down the SAME stdin FIFO the capture uses, so ordering against paste and
     * everything else is free.
     *
     * The encoder also drops the terminal's own AUTO-REPLIES (DA/DSR/OSC 10-11):
     * tmux answers those queries itself and passes the query through to us, so
     * the browser's xterm dutifully answers a second time — in v1 tmux's input
     * parser ate that echo, in v2 send-keys would deliver it straight into the
     * application's stdin as garbage input.
     */
    write(terminalId: string, dataBase64: string) {
        const session = this.terminals.get(terminalId);
        if (!session) return;
        session.lastTouch = Date.now();
        const text = Buffer.from(dataBase64, 'base64').toString('utf8');
        // B-547: Esc / Ctrl+C never fire Stop — arm a guarded re-check.
        if (this.agentHooks.noteInput(terminalId, text, Date.now())) this.scheduleInterruptChecks(terminalId);
        if (session.transport.kind === 'pty') {
            session.transport.pty.write(text);
            return;
        }
        const target = session.paneId ?? `=${session.tmuxSession}:`;
        // `normalizeKeyNames` ON (spec D1b says three channels; this is the one
        // deviation, taken because the spec's own hard gate demands it). The
        // v1 attach client was never a byte pipe: it DECODED bytes into keys and
        // re-encoded them with the pane's terminfo, and Home/End are exactly
        // where xterm's encoding (ESC[H / ESC[F) and tmux's (ESC[1~ / ESC[4~)
        // disagree. Injecting raw bytes made 4 of the 142 harness cases differ
        // from v1; sending the tmux KEY NAME for those four restores 142/142.
        const { commands, dropped } = encodeTerminalWrite(text, target, { normalizeKeyNames: true });
        if (dropped) {
            logger.debug(`[WEB TERMINAL] dropped terminal auto-reply for ${terminalId}`);
            return;
        }
        if (commands.length === 0) return;
        session.transport.client.sendFireAndForget(commands.map((c) => c.line));
    }

    /**
     * Paste text into the pane (B-013 presets, the mirror input bar, and the
     * web's own paste in lines mode). NOT send-keys: when the application has
     * bracketed paste (2004) enabled — Claude Code does — synthesized keystrokes
     * arrive unwrapped and a multi-line paste executes line by line. tmux's
     * `paste-buffer -p` wraps according to the pane's REAL 2004 state.
     *
     * The buffer is loaded from a temp file, not stdin: in control mode stdin IS
     * the command channel, and `load-buffer -` fails with "Bad file descriptor"
     * (measured). Same FIFO as send-keys ⇒ "paste, then Enter" cannot land out
     * of order, which the v1 two-executor path could not guarantee.
     */
    async paste(terminalId: string, text: string): Promise<void> {
        const session = this.terminals.get(terminalId);
        if (!session) throw new Error('terminal-gone');
        session.lastTouch = Date.now();
        if (session.transport.kind === 'pty') {
            // Fallback shell: there is no tmux buffer to paste through. Writing
            // the text as input is exactly what v1 did for this path.
            session.transport.pty.write(text);
            return;
        }
        const target = session.paneId ?? `=${session.tmuxSession}:`;
        const plan = buildPastePlan(text, target, { dir: pasteSpoolDir() });
        writeFileSync(plan.path, plan.bytes, { mode: 0o600 });
        try {
            // toControlStdin is the guard, not the transport: it throws on a
            // blank or newline-carrying line (= detach) before anything is sent.
            toControlStdin(plan.commands);
            session.transport.client.sendFireAndForget(plan.commands.map((c) => c.line));
        } finally {
            // tmux reads the file when it runs load-buffer, which is ordered
            // behind our write on the same FIFO — but the unlink races that
            // read, so it is deferred by a tick rather than done inline.
            setTimeout(() => {
                try { unlinkSync(plan.path); } catch { /* already gone */ }
            }, PASTE_FILE_TTL_MS).unref?.();
        }
    }

    resize(terminalId: string, cols: number, rows: number) {
        const session = this.terminals.get(terminalId);
        if (!session) return;
        session.lastTouch = Date.now();
        this.applyResize(session, cols, rows);
    }

    /** Resize the transport AND the authoritative headless screen together, so a
     *  later snapshot matches the real geometry. One tmux window = one size:
     *  we take the LAST resize we are handed (B-287: the web only sends one on a
     *  human-activity edge, so "last resize" == "most recently used viewer" ==
     *  tmux's own `window-size latest` semantics). The control-client
     *  declaration IS `refresh-client -C`, preceded by a `window-size latest`
     *  re-assert so a manual/smallest session cannot swallow it. */
    private applyResize(session: TerminalSession, cols: number, rows: number) {
        const c = Math.max(2, Math.floor(cols));
        const r = Math.max(2, Math.floor(rows));
        if (session.transport.kind === 'pty') {
            try {
                session.transport.pty.resize(c, r);
            } catch (e) {
                logger.debug(`[WEB TERMINAL] resize ${session.id} failed: ${e}`);
            }
        } else if (c !== session.cols || r !== session.rows) {
            // B-287: re-assert `window-size latest` on the SAME FIFO right
            // before the resize. A live session in manual/smallest mode (user
            // tmux.conf, or created before the 0.2.96 override) otherwise
            // silently ignores `refresh-client -C` and the pane stays stuck at
            // whatever width the first viewer set — no later device can widen
            // it. Idempotent and fire-and-forget; ordered ahead of the resize
            // by the single stdin FIFO. `-w -q` so an older tmux does not choke.
            session.transport.client.sendFireAndForget([
                `set-option -w -q -t =${session.tmuxSession}: window-size latest`,
                `refresh-client -C ${c}x${r}`,
            ]);
        }
        session.resizeHeadless(c, r);
    }

    /**
     * A web view stopped watching this terminal (tab closed / navigated away /
     * socket dropped). This is an UNSUBSCRIBE, not a kill: the pty and the
     * authoritative headless buffer survive so any device can reattach and get a
     * snapshot. The idle reaper detaches the pty later only if it stays orphaned.
     */
    unsubscribe(terminalId: string) {
        const session = this.terminals.get(terminalId);
        if (!session) return;
        session.subscribers = Math.max(0, session.subscribers - 1);
        session.lastTouch = Date.now();
        logger.debug(`[WEB TERMINAL] unsubscribed ${terminalId} (subs=${session.subscribers})`);
    }

    /** Detach the pty (its single tmux client) without killing the tmux session.
     *  Used by the reaper / cap eviction. Reopening the id respawns a pty and
     *  reattaches to the surviving `vh-<id>` session. */
    private detach(terminalId: string) {
        const session = this.terminals.get(terminalId);
        if (!session) return;
        this.terminals.delete(terminalId);
        this.onDetach?.(terminalId);
        this.snapshots.drop(terminalId);
        this.captureInFlight.delete(terminalId);
        session.dispose();
        logger.debug(`[WEB TERMINAL] detached ${terminalId} (tmux session survives)`);
    }

    /** Stop every live session (test teardown / daemon shutdown). Control
     *  clients get the SIGTERM→SIGKILL discipline, so no tmux child is left
     *  behind when the daemon goes away. */
    disposeAll(): void {
        for (const id of [...this.terminals.keys()]) this.detach(id);
    }

    /** How many terminals hold a live transport right now (cap/diagnostics). */
    liveSessionCount(): number {
        return this.terminals.size;
    }

    /** Permanently destroy the terminal: detach the pty AND kill the tmux
     *  session (so a local `tmux attach` won't find it either). Used when the
     *  user deletes the terminal from the sidebar. */
    killSession(terminalId: string, opts?: { alsoAttached?: boolean }): boolean {
        // B-486: a direct-pty shell has no tmux session to kill or verify —
        // the pty IS the terminal, and detaching disposes (kills) it.
        const liveDirect = this.terminals.get(terminalId);
        if (liveDirect?.direct) {
            this.recordClosed({
                id: terminalId,
                ...(liveDirect.direct.title?.trim() ? { title: liveDirect.direct.title.trim() } : {}),
                cwd: liveDirect.direct.cwd,
                tags: liveDirect.direct.tags ?? [],
                ...(liveDirect.direct.manual ? { manual: true } : {}),
                ...(liveDirect.direct.projectId ? { projectId: liveDirect.direct.projectId } : {}),
                reason: 'closed',
                closedAt: Date.now(),
            });
            this.lastSeenInfo.delete(terminalId);
            this.detach(terminalId);
            // Same stale-client guard as the tmux path below.
            this.tombstones[terminalId] = Date.now();
            saveTombstones(this.tombstones);
            this.notifyTracker.remove(terminalId);
            this.forgetAgentHooks(terminalId);
            logger.debug(`[WEB TERMINAL] killed direct pty ${terminalId}`);
            this.kickListRefresh();
            return true;
        }
        // Record the close BEFORE the kill, while title/cwd are still knowable
        // (B-084). Cache first (fed by every tracking tick), fresh tmux lookup
        // as fallback (kill can arrive before tracking ever observed this id).
        // No info found at all ⇒ the terminal never verifiably existed — don't
        // fabricate a record for a bogus/stale id.
        const info: SeenTerminalInfo | undefined = this.lastSeenInfo.get(terminalId)
            ?? (() => { const t = this.listSessions().find((x) => x.id === terminalId); return t ? seenInfoOf(t) : undefined; })();
        // The tmux process is the source of truth. Do not remove the UI/list
        // record until tmux itself confirms that the session no longer exists.
        // spawnSync returning is not enough: the old implementation ignored a
        // non-zero exit code and acknowledged kills that never happened.
        const target = `=vh-${terminalId}:`;
        this.scrollback.checkpointSync(terminalId); // B-550: keep its last output for a ↻ restore
        const killed = spawnSync('tmux', tmuxArgs(['kill-session', '-t', target]), { stdio: 'ignore', env: ptyEnv() });
        const verified = spawnSync('tmux', tmuxArgs(['has-session', '-t', target]), { stdio: 'ignore', env: ptyEnv() });
        if (!tmuxKillVerified(killed, verified)) {
            logger.debug(`[WEB TERMINAL] failed to verify tmux session removal ${target}`);
            return false;
        }

        // B-282: "close together with the attached tmux session" — only ever
        // on explicit request from a client that saw the killAttached
        // capability; the DEFAULT close always leaves the user's session (and
        // everything running inside it) alone. Resolved by unique name, same
        // rule as restore; a missing/ambiguous name is a silent no-op (the
        // web terminal itself is already gone, which is what was asked).
        if (opts?.alsoAttached && info?.attachTmux) {
            const matches = this.listUserTmuxSessions(Infinity).filter((s) => s.name === info.attachTmux);
            if (matches.length === 1) {
                spawnSync('tmux', tmuxArgs(['kill-session', '-t', matches[0].id]), { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
                logger.info(`[WEB TERMINAL] killed attached user tmux session ${matches[0].id} (${info.attachTmux}) with ${terminalId}`);
            } else {
                logger.debug(`[WEB TERMINAL] alsoAttached: no unique session named ${info.attachTmux} (${matches.length} matches)`);
            }
        }

        if (info) {
            // B-149/B-150: the resume id matters MORE here than in the gap path —
            // "I closed it and want it back" is the common case. Live mirror
            // binding first, persisted metadata as the fallback (the binding is
            // torn down by the callback a few lines below).
            const mirror = pickMirrorForTerminal(readPersistedSessions(), terminalId);
            this.recordClosed({
                id: terminalId, title: info.title, cwd: info.cwd, tags: info.tags, manual: info.manual,
                ...(info.attachTmux ? { attachTmux: info.attachTmux } : {}),
                ...(info.projectId ? { projectId: info.projectId } : {}),
                ...seenGeometry(info.cols, info.rows),
                mirrorSessionId: this.mirrorResolver?.(terminalId) ?? mirror?.sessionId,
                claudeSessionId: mirror?.claudeSessionId,
                reason: 'closed',
                closedAt: Date.now(),
            });
            this.lastSeenInfo.delete(terminalId);
        }
        try {
            this.onTerminalClosedCb?.(terminalId);
        } catch (e) {
            logger.debug(`[WEB TERMINAL] terminal-closed callback failed: ${e}`);
        }
        this.detach(terminalId);
        // Tombstone the id so stale clients can't legacy-create it back.
        this.tombstones[terminalId] = Date.now();
        saveTombstones(this.tombstones);
        // Drop its notification state — a killed terminal must never fire.
        this.notifyTracker.remove(terminalId);
        this.forgetAgentHooks(terminalId);
        logger.debug(`[WEB TERMINAL] killed session vh-${terminalId}`);
        // Deletion propagates by ABSENCE from the pushed list — refresh now so
        // every device converges without tombstone bookkeeping.
        this.kickListRefresh();
        return true;
    }

    /**
     * List the live `vh-*` tmux sessions on this machine. The machine is the
     * source of truth for the cross-device terminal list — any logged-in
     * device queries this (over the RPC relay) instead of a per-device cache,
     * so terminals are visible and reattachable from anywhere. [] if no tmux.
     *
     * Note: this queries tmux, not the daemon's live sessions map, so a terminal
     * whose pty was reaped (but whose tmux session survives) still shows up and
     * is reattachable — exactly the point of the daemon-authoritative model.
     *
     * `agentState` is a best-effort probe of what's running inside each
     * session (Claude Code working / waiting for input / idle, or plain
     * shell); it is omitted whenever the probe fails, times out, or nothing
     * is recognizable — never an error.
     *
     * Auto-title piggybacks here: the SAME list-sessions call carries each
     * session's `#{pane_title}` plus the current `@vh_title` and the manual
     * flag (user options expand in -F formats — one subprocess total, replacing
     * the old per-session `show-options` spawn). When the pane title is
     * meaningful (see deriveAutoTitle) and the terminal wasn't manually
     * renamed, it is written through to `@vh_title`, so the sidebar title
     * FOLLOWS Claude Code's live task summary at poll cadence. Works for cold
     * sessions too (reaped pty / daemon restart) — it's pure tmux state.
     */
    listSessions(): TerminalListItem[] {
        if (!isTmuxAvailable()) return [];
        try {
            const env = ptyEnv();
            const r = spawnSync('tmux', tmuxArgs(['list-sessions', '-F', LIST_SESSIONS_FORMAT]),
                { encoding: 'utf8', env });
            if (r.status !== 0 || !r.stdout) return [];
            const hostname = os.hostname();
            const out: TerminalListItem[] = [];
            let processSnapshot: string | undefined;
            for (const line of r.stdout.split('\n')) {
                const s = parseSessionListLine(line);
                if (!s || !s.name.startsWith('vh-')) continue;
                const id = s.name.slice(3);
                let title = s.vhTitle;
                const auto = deriveAutoTitle(s.paneTitle, hostname, s.cwd);
                if (auto && !s.manual && auto !== title) {
                    // Follow the pane title into the cross-device truth. Overwrites
                    // any previous AUTO title on purpose (the summary tracks the
                    // task); a manual rename (flag) is never touched. Best-effort:
                    // on failure we just report the stored title this round.
                    try {
                        const w = spawnSync('tmux', tmuxArgs(['set-option', '-t', `=${s.name}:`, '@vh_title', auto]),
                            { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env });
                        if (w.status === 0) title = auto;
                    } catch { /* keep the stored title */ }
                }
                let identity = s.paneCurrentCommand;
                if (identity === 'node' && s.panePid) {
                    if (processSnapshot === undefined) {
                        const ps = spawnSync('ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS });
                        processSnapshot = ps.status === 0 ? ps.stdout : '';
                    }
                    identity = codingAgentFromProcessTree(s.panePid, processSnapshot) ?? identity;
                }
                const probe = this.probeAgentState(s.name, identity);
                out.push({
                    id,
                    title,
                    // Always include [] so Web can feature-detect tag support.
                    tags: s.tags,
                    projectId: s.projectId,
                    cwd: s.cwd,
                    createdAt: s.created,
                    // tmux last-activity (epoch s) → ms; optional so old daemons
                    // simply omit it and web clients fall back to createdAt.
                    activityAt: s.activity,
                    agentState: probe.agentState,
                    agentKind: probe.agentKind,
                    agentObservedAt: probe.agentObservedAt,
                    // Daemon-internal (not pushed to web / not in the signature):
                    // the mirror reconciler's stricter "claude is really here" gate.
                    claudeConfident: probe.claudeConfident,
                    manual: s.manual,
                    ...(s.attachTmux ? { attachTmux: s.attachTmux } : {}),
                    ...(s.paneCols !== undefined && s.paneRows !== undefined ? { paneCols: s.paneCols, paneRows: s.paneRows } : {}),
                });
            }
            return out;
        } catch {
            return [];
        }
    }

    /** Best-effort agent-state probe for one session.
     *  Fast path (zero subprocess): if the daemon holds a live TerminalSession
     *  for this id, classify from its authoritative headless screen + pty
     *  foreground name. The sidebar polls this for every session on each refresh;
     *  the old path spawned 2 tmux procs EACH (2×N per refresh) — now a terminal
     *  you've opened this daemon lifetime costs nothing. Cold tmux-only sessions
     *  (pty reaped / never attached) fall back to the tmux probe. */
    private probeAgentState(sessionName: string, polledCommand?: string): { agentState?: AgentState; agentKind?: CodingAgentKind; agentObservedAt?: number; claudeConfident: boolean } {
        const id = sessionName.startsWith('vh-') ? sessionName.slice(3) : sessionName;
        if (polledCommand) this.lastPolledIdentity.set(id, polledCommand);
        const screen = this.probeScreenState(sessionName, polledCommand);
        // B-547: fuse with the hook record (if any). `claudeConfident` stays
        // the SCREEN's verdict — hooks never open the mirror input gate.
        const now = Date.now();
        const fused = this.agentHooks.fuse(id, screenObservation(screen), now);
        if (fused.source === 'screen') {
            this.hookSourced.delete(id);
            return screen;
        }
        this.hookSourced.add(id);
        return {
            agentState: fused.agentState,
            agentKind: fused.agentKind,
            agentObservedAt: screen.agentObservedAt ?? now,
            claudeConfident: screen.claudeConfident,
        };
    }

    /** The screen classifier alone (pre-B-547 probeAgentState). */
    private probeScreenState(sessionName: string, polledCommand?: string): { agentState?: AgentState; agentKind?: CodingAgentKind; agentObservedAt?: number; claudeConfident: boolean } {
        const id = sessionName.startsWith('vh-') ? sessionName.slice(3) : sessionName;
        const live = this.terminals.get(id);
        if (live) {
            try {
                const { command, tail } = live.agentProbeInput();
                // B-121: a control-mode session has no pty, so `command` is
                // empty — the same list-sessions read that produced this line
                // carries `#{pane_current_command}` instead (≤ one tick old).
                // The pty value still wins when there IS one (no-tmux fallback).
                const observation = classifyAgentPane(command === 'node' ? polledCommand || command : command || polledCommand || '', tail);
                return { ...observation, agentObservedAt: Date.now(), claudeConfident: observation.agentKind === 'claude' && isClaudeConfident(tail) };
            } catch { /* fall through to the tmux probe */ }
        }
        return this.probeAgentStateViaTmux(sessionName, polledCommand);
    }

    /** Fallback probe for sessions with no live headless: 2 short tmux calls
     *  (foreground command + pane tail) fed into classifyPane. Any failure or
     *  timeout → undefined (the field is omitted), never an error. */
    private probeAgentStateViaTmux(sessionName: string, polledCommand?: string): { agentState?: AgentState; agentKind?: CodingAgentKind; agentObservedAt?: number; claudeConfident: boolean } {
        try {
            const cmd = spawnSync('tmux', tmuxArgs(['display-message', '-p', '-t', sessionName, '#{pane_current_command}']),
                { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            if (cmd.status !== 0 || typeof cmd.stdout !== 'string') return { agentState: undefined, claudeConfident: false };
            const cap = spawnSync('tmux', tmuxArgs(['capture-pane', '-p', '-t', sessionName, '-S', '-40']),
                { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            if (cap.status !== 0 || typeof cap.stdout !== 'string') return { agentState: undefined, claudeConfident: false };
            const observation = classifyAgentPane(cmd.stdout.trim() === 'node' ? polledCommand || 'node' : cmd.stdout.trim(), cap.stdout);
            return { ...observation, agentObservedAt: Date.now(), claudeConfident: observation.agentKind === 'claude' && isClaudeConfident(cap.stdout) };
        } catch {
            return { agentState: undefined, claudeConfident: false };
        }
    }

    /**
     * Scroll a terminal's tmux history for a client wheel gesture. Needed
     * because the attach-client pty holds the OUTER terminal in the alternate
     * screen, so the web xterm has no scrollback of its own — history lives in
     * tmux (history-limit) and is reached via copy-mode. `lines > 0` scrolls up.
     * See planScrollAction for the decision table. Best-effort: any tmux
     * failure is swallowed (a scroll is never worth an error to the client).
     */
    scroll(terminalId: string, lines: number) {
        if (!isTmuxAvailable()) return;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(terminalId)) return;
        if (!Number.isFinite(lines)) return;
        const name = `vh-${terminalId}`;
        const session = this.terminals.get(terminalId);
        if (session) session.lastTouch = Date.now();
        try {
            // LIST_FIELD_SEP, not \t: tmux ≤3.2a turns control characters in
            // format output into `_` and 3.4/3.5 octal-escape them, which made
            // this probe unparseable there (scroll fell back to nothing).
            const probe = spawnSync('tmux', tmuxArgs(['display-message', '-p', '-t', name, ['#{pane_in_mode}', '#{alternate_on}', '#{mouse_any_flag}', '#{pane_width}', '#{pane_height}', '#{pane_current_command}'].join(LIST_FIELD_SEP)]),
                { encoding: 'utf8', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            if (probe.status !== 0 || typeof probe.stdout !== 'string') return;
            const [inMode, altOn, wantsMouse, paneW, paneH, paneCmd] = probe.stdout.trim().split(LIST_FIELD_SEP);
            const action = planScrollAction(
                inMode === '1', altOn === '1', wantsMouse === '1', lines,
                looksLikeClaudeCommand(paneCmd || ''), Number(paneH) || 24,
                (paneCmd || '').trim() === 'tmux');
            if (action.kind === 'none') return;
            if (action.kind === 'mouse-wheel') {
                // The pane's app asked for mouse reporting (Claude Code TUI):
                // hand it real SGR wheel events at the pane center — arrow keys
                // would edit its input box instead of scrolling. `-H` writes
                // the raw bytes; one call carries the whole burst.
                const hex = sgrWheelHexBytes(action.dir, action.count, Number(paneW) || 80, Number(paneH) || 24);
                spawnSync('tmux', tmuxArgs(['send-keys', '-t', name, '-H', ...hex]),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
                return;
            }
            if (action.kind === 'page-keys') {
                // Fullscreen Claude Code without mouse reporting: PageUp/PageDown
                // are its documented scroll keys; arrows would open the input
                // box's prompt-history browser instead of scrolling.
                spawnSync('tmux', tmuxArgs(['send-keys', '-t', name, '-N', String(action.count), action.key]),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
                return;
            }
            if (action.kind === 'keys') {
                spawnSync('tmux', tmuxArgs(['send-keys', '-t', name, '-N', String(action.count), action.key]),
                    { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
                return;
            }
            // copy-scroll: enter copy-mode idempotently (-e → auto-exit at the
            // bottom, so wheel-down naturally returns to the live view).
            spawnSync('tmux', tmuxArgs(['copy-mode', '-e', '-t', name]),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
            spawnSync('tmux', tmuxArgs(['send-keys', '-X', '-t', name, '-N', String(action.count),
                    action.dir === 'up' ? 'scroll-up' : 'scroll-down']),
                { stdio: 'ignore', timeout: TMUX_PROBE_TIMEOUT_MS, env: ptyEnv() });
        } catch {
            // tmux gone / session dead — nothing to scroll
        }
    }

    /** Persist a human title on the tmux session (`@vh_title`) so every device
     *  sees the same name.
     *
     *  `ifAbsent` (the web's first-command fallback auto-title) skips when a
     *  title already exists, so it never clobbers an existing name on reattach.
     *  It does NOT mark the title manual — a fallback title stays overridable
     *  by the pane-title auto-follow (listSessions), e.g. when claude starts
     *  later in that shell.
     *
     *  A direct set (`ifAbsent=false`) is a USER RENAME — sidebar rename or the
     *  web's pendingTitle re-push of one — and additionally stamps
     *  `@vh_title_manual`, which permanently stops the auto-follow for this
     *  terminal (a title the user chose must not drift with the task summary).
     *  The flag lives in tmux, not daemon memory, so it survives daemon
     *  restarts and is visible to the listSessions format read.
     *
     *  Returns whether the machine actually holds a title now: the web's
     *  `pendingTitle` mechanism treats the RPC's success as the machine's ack
     *  and clears the pending flag — an unconditional success (session gone,
     *  tmux missing, set-option failure) would clear it on a rename that never
     *  landed. `ifAbsent` finding an existing title counts as success (there IS
     *  a title; nothing to retry). */
    setTitle(terminalId: string, title: string, ifAbsent = false): boolean {
        // B-486: a direct shell keeps its title in the daemon (no tmux options).
        const direct = this.terminals.get(terminalId)?.direct;
        if (direct) {
            if (ifAbsent && (direct.manual || direct.title?.trim())) return true;
            direct.title = title;
            if (!ifAbsent) direct.manual = true;
            this.kickListRefresh();
            return true;
        }
        if (!isTmuxAvailable()) return false;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(terminalId)) return false;
        const name = `vh-${terminalId}`;
        try {
            if (ifAbsent) {
                const cur = spawnSync('tmux', tmuxArgs(['show-options', '-t', name, '-v', '@vh_title']), { encoding: 'utf8', env: ptyEnv() });
                if (cur.status === 0 && cur.stdout && cur.stdout.trim()) return true; // already titled
            }
            const r = spawnSync('tmux', tmuxArgs(['set-option', '-t', name, '@vh_title', title]), { stdio: 'ignore', env: ptyEnv() });
            if (r.status !== 0) return false;
            if (!ifAbsent) {
                try { spawnSync('tmux', tmuxArgs(['set-option', '-t', name, '@vh_title_manual', '1']), { stdio: 'ignore', env: ptyEnv() }); } catch { /* best-effort */ }
            }
            // A rename must reach other devices immediately, not at tick cadence.
            this.kickListRefresh();
            return true;
        } catch {
            return false; // session gone
        }
    }

    /** Persist terminal tags in tmux, parallel to @vh_title. */
    setTags(terminalId: string, tags: unknown): boolean {
        const direct = this.terminals.get(terminalId)?.direct;
        if (!direct && !isTmuxAvailable()) return false;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(terminalId)) return false;
        const valid = validateTerminalTags(tags);
        if (!valid) return false;
        if (direct) {
            // B-486: same as the title — daemon memory is the store.
            direct.tags = valid;
            this.kickListRefresh();
            return true;
        }
        const name = `vh-${terminalId}`;
        try {
            const r = spawnSync('tmux', tmuxArgs(['set-option', '-t', name, '@vh_tags', JSON.stringify(valid)]), {
                stdio: 'ignore', env: ptyEnv(),
            });
            if (r.status !== 0) return false;
            this.kickListRefresh();
            return true;
        } catch {
            return false;
        }
    }

    /** B-868: put the terminal in a Very Happy project, or take it out (null).
     *  Only the id is stored (`@vh_project`); the web resolves it against the
     *  account's projects. Nothing is ever injected into the terminal. */
    setProject(terminalId: string, projectId: unknown): boolean {
        const direct = this.terminals.get(terminalId)?.direct;
        if (!direct && !isTmuxAvailable()) return false;
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(terminalId)) return false;
        const valid = validateTerminalProjectId(projectId);
        if (valid === undefined) return false;
        if (direct) {
            if (valid) direct.projectId = valid;
            else delete direct.projectId;
            this.kickListRefresh();
            return true;
        }
        const target = `=vh-${terminalId}:`;
        try {
            const r = spawnSync('tmux', tmuxArgs(valid ? ['set-option', '-t', target, '@vh_project', valid] : ['set-option', '-u', '-t', target, '@vh_project']), {
                stdio: 'ignore', env: ptyEnv(),
            });
            if (r.status !== 0) return false;
            this.kickListRefresh();
            return true;
        } catch {
            return false;
        }
    }
}
