import { currentSpawnOrigin, type SpawnOrigin } from './spawnOrigin';
import { resolveSpawnModel } from './spawnModel';
/**
 * Session operations for remote procedure calls
 * Provides strictly typed functions for all session-related RPC operations
 */

import { apiSocket } from './apiSocket';
import { parseTmuxSessions, type UserTmuxSession } from '@/screens/sessions/newTerminalAttach';
import { daemonStateWithoutTerminal } from './terminalPushOps';
import { sync } from './sync';
import { storage } from './storage';
import { normalizeClaudeOutboundMode } from './permissionModeOutbound';
import type { MachineMetadata, Metadata } from './storageTypes';
import { applyTitleTagsChanges, type TitleTagsChanges } from './sessionTitle';
import { ClaudeAuthStateSchema, type ClaudeAuthState } from './claudeAuth';
import { commitSessionResume } from './sessionResumeFlow';
import { parseClaudeHistory, parseCodexHistory, type ClaudeHistoryEntry, type CodexHistoryEntry } from '@/screens/sessions/claudeHistoryImport';
import { parseHistorySearch, type HistorySearchPayload } from '@/screens/sessions/historySearch';

// Strict type definitions for all operations

// Permission operation types
interface SessionPermissionRequest {
    id: string;
    approved: boolean;
    reason?: string;
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
    allowTools?: string[];
    updatedInput?: Record<string, unknown>;
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
}

// Mode change operation types
interface SessionModeChangeRequest {
    to: 'remote' | 'local';
}

export type ClaudePermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';

interface SessionPermissionModeChangeResponse {
    mode: ClaudePermissionMode;
}

// Bash operation types
interface SessionBashRequest {
    command: string;
    cwd?: string;
    timeout?: number;
}

interface SessionBashResponse {
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    error?: string;
}

// Read file operation types
interface SessionReadFileRequest {
    path: string;
}

interface SessionReadFileResponse {
    success: boolean;
    content?: string; // base64 encoded
    error?: string;
}

// Write file operation types
interface SessionWriteFileRequest {
    path: string;
    content: string; // base64 encoded
    expectedHash?: string | null;
}

interface SessionWriteFileResponse {
    success: boolean;
    hash?: string;
    error?: string;
}

// List directory operation types
interface SessionListDirectoryRequest {
    path: string;
}

interface DirectoryEntry {
    name: string;
    type: 'file' | 'directory' | 'other';
    size?: number;
    modified?: number;
}

interface SessionListDirectoryResponse {
    success: boolean;
    entries?: DirectoryEntry[];
    error?: string;
}

// Directory tree operation types
interface SessionGetDirectoryTreeRequest {
    path: string;
    maxDepth: number;
}

interface TreeNode {
    name: string;
    path: string;
    type: 'file' | 'directory';
    size?: number;
    modified?: number;
    children?: TreeNode[];
}

interface SessionGetDirectoryTreeResponse {
    success: boolean;
    tree?: TreeNode;
    error?: string;
}

// Ripgrep operation types
interface SessionRipgrepRequest {
    args: string[];
    cwd?: string;
}

interface SessionRipgrepResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

// Kill session operation types

interface SessionKillResponse {
    success: boolean;
    message: string;
}

// Response types for spawn session
export type SpawnSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    /** `transport`: the RPC itself failed (timeout / relay) — the daemon may
     *  still have created the session (B-516 lost-ack adoption). */
    | { type: 'error'; errorMessage: string; transport?: boolean };

// Options for spawning a session
export interface SpawnSessionOptions {
    /** B-723: the entry point that asked for this spawn (diagnostic, see spawnOrigin.ts). */
    source?: string;
    /** Initial agent model; older daemons ignore this optional field. */
    model?: string;
    machineId: string;
    directory: string;
    approvedNewDirectoryCreation?: boolean;
    token?: string;
    agent?: 'codex' | 'claude' | 'gemini' | 'openclaw' | 'pi' | 'dsh' | 'agy';
    /**
     * If set, the daemon spawns the agent with `--resume <id>` so the new
     * Happy session attaches to a pre-existing on-disk Claude conversation
     * file. Used by the session fork / duplicate flow.
     */
    resumeClaudeSessionId?: string;
    /**
     * If set, the daemon spawns Codex with `--resume <id>` so the new Happy
     * session attaches to an app-server thread created by fork / duplicate.
     */
    resumeCodexThreadId?: string;
    resumeAgySessionId?: string;
    /** Happy session id this fork was branched from (lineage). */
    parentSessionId?: string;
    /** Happy message id used as the rewind point (only set for "duplicate"). */
    forkedFromMessageId?: string;
    /**
     * B-290: source Claude conversation id when `resumeClaudeSessionId` is a
     * copy made by the import flow. Recorded in session metadata by the CLI
     * so the import picker hides the original. Old daemons ignore it.
     */
    importedFromClaudeSessionId?: string;
    /**
     * Session variant tag forwarded to the daemon (e.g. 'assistant' for the
     * meta-agent voice session). New daemons use it to pick their own cwd and
     * dedupe the singleton — for `agent: 'claude'`. For any other agent the
     * daemon only sets HAPPY_SESSION_VARIANT=assistant on the session (the
     * new-session dialog's "meta agent" option; directory honoured, no
     * singleton). Old daemons ignore the unknown field (bidirectional
     * compatibility is a design requirement).
     */
    variant?: string;
    mainAgent?: boolean;
    mainAgentMoveVersion?: number;
    /**
     * Skip the daemon-side variant-singleton dedupe: stop any existing process
     * for this variant and spawn a brand-new one ("new conversation"). Old
     * daemons ignore the unknown field and may return the existing session.
     */
    forceNew?: boolean;
    /**
     * Permission mode the daemon forwards to the spawned CLI as
     * `--permission-mode <v>` (daemon-side allowlist; invalid values ignored).
     * Used by the assistant "skip permission approvals" setting: off → send
     * 'default' so tool use requires approval. Absent → daemon default
     * (the fork's yolo). Old daemons ignore the unknown field.
     */
    permissionMode?: string;
    /**
     * B-850c: the account to start on (B-850a). Absent = the machine's default
     * for the agent; null = the machine login. Only sent to a daemon that
     * publishes `agentProfiles` with accounts for the agent (Claude; Codex since
     * B-850b — see spawnAgentProfileParam).
     */
    agentProfileId?: string | null;
}

// Options for forking a Claude session on a machine
export interface ClaudeForkSessionOptions {
    machineId: string;
    /** Working directory of the source session — used to derive the Claude project dir. */
    directory: string;
    /** Source Claude session UUID (Session.metadata.claudeSessionId on the parent). */
    claudeSessionId: string;
}

export type ClaudeForkSessionResult =
    | { type: 'success'; newClaudeSessionId: string }
    | { type: 'error'; errorMessage: string };

export interface ClaudeRewindPoint {
    uuid: string;
    text: string;
    timestamp: number;
}

export type ClaudeListRewindPointsResult =
    | { type: 'success'; points: ClaudeRewindPoint[] }
    | { type: 'error'; errorMessage: string };

export interface CodexForkThreadOptions {
    machineId: string;
    /** Working directory of the source session, passed to Codex thread/fork. */
    directory: string;
    /** Source Codex app-server thread id (Session.metadata.codexThreadId). */
    codexThreadId: string;
}

export type CodexForkThreadResult =
    | { type: 'success'; newCodexThreadId: string }
    | { type: 'error'; errorMessage: string };

export interface CodexRewindPoint {
    itemId: string;
    text: string;
    timestamp: number;
}

export type CodexListRewindPointsResult =
    | { type: 'success'; points: CodexRewindPoint[] }
    | { type: 'error'; errorMessage: string };

export interface ResumeSessionOptions {
    machineId: string;
    sessionId: string;
}

// Exported session operation functions

/**
 * Spawn a new remote session on a specific machine
 */
/**
 * B-276 Claude auth preflight RPCs. An old daemon answers unknown methods with a
 * NORMAL encrypted `{error:'Method not found'}` (B-003 fake-ack surface), so every
 * wrapper here checks `error` explicitly and never treats it as success.
 */
export type ClaudeAuthRpcResult =
    | { ok: true; claudeAuth: ClaudeAuthState | null }
    | { ok: false; error: string; unsupported: boolean; claudeAuth: ClaudeAuthState | null };

function parseClaudeAuthRpc(raw: unknown): ClaudeAuthRpcResult {
    const obj = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    const parsed = ClaudeAuthStateSchema.safeParse(obj.claudeAuth);
    const claudeAuth = parsed.success ? parsed.data : null;
    if (typeof obj.error === 'string' && obj.error) {
        const unsupported = /method not found|unknown method|not supported/i.test(obj.error);
        return { ok: false, error: obj.error, unsupported, claudeAuth };
    }
    return { ok: true, claudeAuth };
}

async function claudeAuthRpc(machineId: string, method: string, params: Record<string, unknown>): Promise<ClaudeAuthRpcResult> {
    try {
        const raw = await apiSocket.machineRPC<unknown, Record<string, unknown>>(machineId, method, params, { timeoutMs: 30000 });
        return parseClaudeAuthRpc(raw);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), unsupported: false, claudeAuth: null };
    }
}

export function machineClaudeAuthProbe(machineId: string): Promise<ClaudeAuthRpcResult> {
    return claudeAuthRpc(machineId, 'claude-auth-probe', {});
}

export function machineClaudeAuthRepair(machineId: string, action: 'delete-empty-keychain-item'): Promise<ClaudeAuthRpcResult> {
    return claudeAuthRpc(machineId, 'claude-auth-repair', { action });
}

export function machineClaudeAuthSetStore(machineId: string, store: 'auto' | 'file'): Promise<ClaudeAuthRpcResult> {
    return claudeAuthRpc(machineId, 'claude-auth-set-store', { store });
}

/**
 * B-587: set this machine's idle-hibernation threshold (0 = off). Same
 * fake-ack discipline as the Claude auth RPCs (铁律 17): `{error}` is a failure.
 */
export async function machineSetAgentHibernation(machineId: string, idleMs: number): Promise<{ ok: true; idleMs: number } | { ok: false; error: string }> {
    try {
        const raw = await apiSocket.machineRPC<unknown, { idleMs: number }>(machineId, 'agent-hibernation-set', { idleMs }, { timeoutMs: 30000 });
        const obj = (raw && typeof raw === 'object') ? raw as { error?: unknown; agentHibernation?: { idleMs?: unknown } } : {};
        if (typeof obj.error === 'string' && obj.error) return { ok: false, error: obj.error };
        const applied = obj.agentHibernation?.idleMs;
        return { ok: true, idleMs: typeof applied === 'number' ? applied : idleMs };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * B-894: turn this machine's「自动更新 agent」 on/off (fake-ack discipline as below).
 */
export async function machineSetAgentAutoUpdate(machineId: string, enabled: boolean): Promise<{ ok: true; enabled: boolean } | { ok: false; error: string }> {
    try {
        const raw = await apiSocket.machineRPC<unknown, { enabled: boolean }>(machineId, 'agent-auto-update-set', { enabled }, { timeoutMs: 30000 });
        const obj = (raw && typeof raw === 'object') ? raw as { error?: unknown; agentAutoUpdate?: { enabled?: unknown } } : {};
        if (typeof obj.error === 'string' && obj.error) return { ok: false, error: obj.error };
        const applied = obj.agentAutoUpdate?.enabled;
        return { ok: true, enabled: typeof applied === 'boolean' ? applied : enabled };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * B-1092: turn this machine's automatic CLI update on/off (`cli-auto-update-set`).
 * Same fake-ack discipline (铁律 17): `{error}` is a failure.
 */
export async function machineSetCliAutoUpdate(machineId: string, enabled: boolean): Promise<{ ok: true; enabled: boolean } | { ok: false; error: string }> {
    try {
        const raw = await apiSocket.machineRPC<unknown, { enabled: boolean }>(machineId, 'cli-auto-update-set', { enabled }, { timeoutMs: 30000 });
        const obj = (raw && typeof raw === 'object') ? raw as { error?: unknown; cliAutoUpdate?: { enabled?: unknown } } : {};
        if (typeof obj.error === 'string' && obj.error) return { ok: false, error: obj.error };
        const applied = obj.cliAutoUpdate?.enabled;
        return { ok: true, enabled: typeof applied === 'boolean' ? applied : enabled };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * B-852: turn this machine's automatic restart of stale sessions on/off. Same
 * fake-ack discipline (铁律 17): `{error}` is a failure.
 */
export async function machineSetAutoRestart(machineId: string, enabled: boolean): Promise<{ ok: true; enabled: boolean } | { ok: false; error: string }> {
    try {
        const raw = await apiSocket.machineRPC<unknown, { enabled: boolean }>(machineId, 'auto-restart-set', { enabled }, { timeoutMs: 30000 });
        const obj = (raw && typeof raw === 'object') ? raw as { error?: unknown; autoRestart?: { enabled?: unknown } } : {};
        if (typeof obj.error === 'string' && obj.error) return { ok: false, error: obj.error };
        const applied = obj.autoRestart?.enabled;
        return { ok: true, enabled: typeof applied === 'boolean' ? applied : enabled };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/** B-587: opt a session in/out of idle hibernation. Off is written as an
 *  explicit `false`, never deleted: an absent key is what an old web's
 *  metadata write leaves behind, and the CLI keeps a latched `true` then. */
export async function sessionSetKeepAwake(sessionId: string, keepAwake: boolean): Promise<void> {
    await sessionApplyMetadata(sessionId, (base) => ({ ...base, keepAwake }));
}

/** B-1092: opt a session in/out of automatic updates, hibernation, and
 *  auto-archiving. Off is written as an explicit `false`, never deleted, so
 *  daemon/wrapper latches clear cleanly. */
export async function sessionSetNoAutoUpdateOrArchive(sessionId: string, noAutoUpdateOrArchive: boolean): Promise<void> {
    await sessionApplyMetadata(sessionId, (base) => ({ ...base, noAutoUpdateOrArchive }));
}

export async function machineSpawnNewSession(options: SpawnSessionOptions): Promise<SpawnSessionResult> {

    const { machineId, directory, approvedNewDirectoryCreation = false, token, agent, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, forkedFromMessageId, importedFromClaudeSessionId, variant, forceNew, permissionMode } = options;

    const model = resolveSpawnModel(options, storage.getState().settings.agentDefaultOverrides);

    try {
        const result = await apiSocket.machineRPC<SpawnSessionResult, {
            type: 'spawn-in-directory'
            directory: string
            approvedNewDirectoryCreation?: boolean,
            token?: string,
            agent?: 'codex' | 'claude' | 'gemini' | 'openclaw' | 'pi' | 'dsh' | 'agy',
            resumeClaudeSessionId?: string,
            resumeCodexThreadId?: string,
            resumeAgySessionId?: string,
            parentSessionId?: string,
            forkedFromMessageId?: string,
            importedFromClaudeSessionId?: string,
            variant?: string,
            mainAgent?: boolean,
            mainAgentMoveVersion?: number,
            forceNew?: boolean,
            permissionMode?: string,
            model?: string,
            origin?: SpawnOrigin,
            agentProfileId?: string | null,
        }>(
            machineId,
            'spawn-happy-session',
            { type: 'spawn-in-directory', directory, approvedNewDirectoryCreation, token, agent, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, forkedFromMessageId, importedFromClaudeSessionId, variant, ...(options.mainAgent ? { mainAgent: true, mainAgentMoveVersion: options.mainAgentMoveVersion } : {}), forceNew, permissionMode, model, origin: currentSpawnOrigin(options.source), ...(options.agentProfileId !== undefined ? { agentProfileId: options.agentProfileId } : {}) }
        );
        return result;
    } catch (error) {
        // Handle RPC errors
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to spawn session',
            transport: true,
        };
    }
}

/**
 * Open a web terminal (tmux-in-pty) on one of the user's machines. Account
 * scoping is enforced server-side. Returns the terminalId used for the
 * subsequent terminal-input/output/resize/close byte stream.
 */
/**
 * Wait (bounded) for a machine's encryption to be initialized. On a cold load
 * or a direct navigation to the terminal URL, `fetchMachines` (which decrypts
 * the per-machine data key and calls `initializeMachines`) may not have run yet,
 * so a machine RPC would throw "Machine encryption not found". Polling until the
 * key is ready turns that race into a brief wait instead of a hard failure.
 */
export async function ensureMachineEncryption(machineId: string, timeoutMs = 12000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (sync.encryption.getMachineEncryption(machineId)) return true;
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return !!sync.encryption.getMachineEncryption(machineId);
}

/**
 * Encrypt/decrypt the terminal byte stream with the per-machine key. This makes
 * bytes opaque to passive storage/forwarding, but does not exclude the trusted
 * relay operator, who can recover account material or impersonate Web access.
 * `data` is a base64 string of raw bytes; the ciphertext is itself base64.
 */
export async function encryptTerminalData(machineId: string, dataB64: string): Promise<string | null> {
    const me = sync.encryption.getMachineEncryption(machineId);
    if (!me) return null;
    return me.encryptRaw(dataB64);
}
export async function decryptTerminalData(machineId: string, cipher: string): Promise<string | null> {
    const me = sync.encryption.getMachineEncryption(machineId);
    if (!me) return null;
    const out = await me.decryptRaw(cipher);
    return typeof out === 'string' ? out : null;
}

/** How the daemon brought a (re)subscribing client up to date:
 *  - `snapshot`: full authoritative screen — client does reset() + write(data).
 *  - `replay`:   only the chunks after the client's `fromSeq` — apply in seq
 *                order, dedup by seq, no reset.
 *  `data`/`chunks[].data` are base64 raw bytes, encrypted iff `encStream`. */
export type OpenTerminalOk = {
    success: true;
    terminalId: string;
    tmuxSession?: string;
    encStream?: boolean;
    seq: number;
    /** B-121 terminal channel v2. Absent = an old daemon that only speaks the
     *  full-screen tmux mirror ('attach'); the client keeps every v1 behavior
     *  (wheel hijack → terminal-scroll RPC, synthetic touch wheel, blank belt).
     *  'lines' = the daemon streams the pane's CONTENT (tmux control mode), so
     *  xterm owns a real local scrollback. LATCHED PER MOUNT: a daemon that
     *  changes generation mid-session (vh-update) must trigger a remount, never
     *  a hot switch (spec §D3 M-R2-4). */
    streamMode?: 'lines' | 'attach';
    /** lines-mode snapshot only: names the FULL capture the daemon is holding
     *  for `terminal-history` paging. Absent on a lines-mode REPLAY. */
    snapshotId?: string;
    /** lines-mode snapshot only: how many pages that full capture splits into. */
    totalPages?: number;
    /** lines-mode snapshot only: the pane was on the alternate screen when the
     *  capture ran → `data` is just its visible area and needs a synthesized
     *  `\x1b[?1049h` in front (spec §D1 R3 M-R3-3). */
    alternateOn?: boolean;
    /** B-124: the pane's authoritative geometry at capture time. A lines client
     *  wraps lines itself, so it must render at the width the application in the
     *  pane believes it has — otherwise a TUI's "erase N rows" repaint leaves a
     *  duplicate status line. Live changes arrive in-band (OSC 6121). */
    paneCols?: number;
    paneRows?: number;
    /** B-273: echoed by a daemon that honoured `attachTmux` on this (create)
     *  open. Absent on an attach request ⇒ the daemon does not support it. */
    attachedTmux?: { id: string; name: string };
} & (
    | { mode: 'snapshot'; data: string }
    | { mode: 'replay'; chunks: Array<{ seq: number; data: string }> }
);

export async function machineOpenTerminal(
    machineId: string,
    options: {
        terminalId?: string; cols?: number; rows?: number; cwd?: string; fromSeq?: number; encStream?: boolean;
        /** Auto-run ONLY if the daemon genuinely CREATES the tmux session for
         *  this open — a reattach never re-runs it (the daemon decides; the
         *  client can't know whether `vh-<id>` already exists on the machine).
         *  Old daemons ignore the extra field → nothing runs. */
        startupCommand?: string;
        /** This open is a catch-up from a viewer that already subscribed —
         *  the daemon must not count it as a new subscriber (old daemons
         *  ignore it = legacy conservative counting). Also implies
         *  `attachOnly` on daemons that understand it. */
        resub?: boolean;
        /** Attach to an EXISTING terminal only — never create the tmux
         *  session. Sent by every open except the one that intentionally
         *  creates the terminal (the fresh-create navigation), so a deleted
         *  terminal can't be resurrected by a lingering screen or a stale
         *  URL. Old daemons (< 0.2.29) ignore it = legacy create-or-attach. */
        attachOnly?: boolean;
        /** B-121 capability declaration: "I can consume the CONTENT stream".
         *  Old daemons ignore the field and answer with the v1 shape (no
         *  `streamMode`), which is exactly the attach fallback the client keeps
         *  around — so this is safe to send unconditionally (铁律 4). */
        streamMode?: 'lines';
        /** B-273: create this terminal attached to the user's own tmux session
         *  (`id` = tmux `$N` from `machineListTmuxSessions`, `name` cross-checked
         *  by the daemon). Only sent on the fresh-create open, only when
         *  `tmuxSessionsSupported(daemonState)`. Old daemons ignore it. */
        attachTmux?: { id: string; name: string };
        /** B-868: put the NEW terminal in this project (create-open only).
         *  Old daemons ignore it. */
        projectId?: string;
    },
    /** Transport options. Catch-up opens pass a short timeout so a dead link
     *  fails fast instead of holding the terminal write chain for 60s. */
    rpc?: { timeoutMs?: number; diagnosticAttemptId?: string; diagnosticEpoch?: number },
): Promise<OpenTerminalOk | { success: false; error: string; gone?: boolean }> {
    try {
        // Avoid the cold-load race: don't fire the RPC before the machine's
        // encryption key has synced, or it fails with "Machine encryption not found".
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<
            {
                type: 'success'; terminalId: string; tmuxSession?: string; encStream?: boolean; seq: number;
                streamMode?: 'lines' | 'attach'; snapshotId?: string; totalPages?: number; alternateOn?: boolean; paneCols?: number; paneRows?: number;
                attachedTmux?: { id: string; name: string };
            } & (
                | { mode: 'snapshot'; data: string }
                | { mode: 'replay'; chunks: Array<{ seq: number; data: string }> }
            ),
            { terminalId?: string; cols?: number; rows?: number; cwd?: string; fromSeq?: number; encStream?: boolean; startupCommand?: string; resub?: boolean; attachOnly?: boolean; streamMode?: 'lines'; attachTmux?: { id: string; name: string }; projectId?: string }
        >(machineId, 'open-terminal', options, rpc);
        // A daemon-side handler error comes back as `{ error }` WITH a
        // relay-level ok (RpcHandlerManager encrypts the error object as a
        // normal response), so machineRPC doesn't throw — detect it here.
        // 'terminal-gone' is the attach-only daemon's (>= 0.2.29) explicit
        // "this terminal no longer exists" — callers stop retrying and drop
        // the row instead of rendering a broken screen.
        const failed = result as unknown as { error?: string };
        if (typeof failed?.error === 'string') {
            return { success: false, error: failed.error, gone: failed.error === 'terminal-gone' };
        }
        // encStream is echoed back only by daemons that support stream encryption
        // (old daemons ignore the flag → falsy → we fall back to plaintext).
        const base = {
            success: true as const,
            terminalId: result.terminalId,
            tmuxSession: result.tmuxSession,
            encStream: result.encStream === true,
            seq: result.seq,
            // Passed through verbatim, INCLUDING absent: "no streamMode" is the
            // load-bearing signal for the attach fallback, so it must never be
            // defaulted to a value here.
            streamMode: result.streamMode,
            snapshotId: result.snapshotId,
            totalPages: result.totalPages,
            alternateOn: result.alternateOn,
            paneCols: result.paneCols,
            paneRows: result.paneRows,
            attachedTmux: result.attachedTmux && typeof result.attachedTmux === 'object'
                && typeof result.attachedTmux.id === 'string' && typeof result.attachedTmux.name === 'string'
                ? { id: result.attachedTmux.id, name: result.attachedTmux.name }
                : undefined,
        };
        return result.mode === 'replay'
            ? { ...base, mode: 'replay', chunks: result.chunks }
            : { ...base, mode: 'snapshot', data: result.data };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to open terminal' };
    }
}

/**
 * Upload a file to the machine via the machine-level RPC (used by the web
 * terminal's drag-and-drop). Lands under ~/.happy/uploads/terminal/ and returns
 * the absolute path so it can be pasted into the terminal. Reuses the same
 * `uploadFile` handler that sessions use (registered at machine level too).
 */
export async function machineUploadFile(
    machineId: string,
    name: string,
    content: string,
): Promise<MachineUploadFileResponse> {
    try {
        return await apiSocket.machineRPC<
            MachineUploadFileResponse,
            { name: string; content: string; subdir?: string }
        >(machineId, 'uploadFile', { name, content, subdir: 'terminal' });
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
}

export type MachineUploadFileChunkRequest =
    | { action: 'start'; uploadId: string; name: string; totalSize: number; subdir?: string }
    | { action: 'append'; uploadId: string; offset: number; content: string }
    | { action: 'finish'; uploadId: string }
    | { action: 'abort'; uploadId: string };

export type MachineUploadFileResponse = {
    success: boolean;
    path?: string;
    pathQuoteStyle?: 'posix' | 'powershell' | 'cmd';
    size?: number;
    error?: string;
};

/**
 * Chunked counterpart to machineUploadFile. Each request stays below the
 * relay's encrypted 256 KiB RPC envelope; the daemon verifies ordering and
 * declared size, then atomically exposes the completed file.
 */
export async function machineUploadFileChunk(
    machineId: string,
    request: MachineUploadFileChunkRequest,
): Promise<MachineUploadFileResponse> {
    try {
        return await apiSocket.machineRPC<MachineUploadFileResponse, MachineUploadFileChunkRequest>(
            machineId,
            'uploadFileChunk',
            request,
        );
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/**
 * Scroll a tmux-backed terminal's history on the machine. `lines > 0` scrolls
 * UP (into history), `lines < 0` scrolls down. The daemon enters tmux
 * copy-mode (-e: auto-exits at the bottom) and scrolls, or forwards arrow keys
 * when the pane's inner app is fullscreen (vim/less) — mirroring tmux's own
 * wheel semantics. Needed because tmux holds the outer terminal in the
 * alternate screen, where xterm.js has no scrollback of its own.
 * Returns false when the daemon doesn't support the RPC (old CLI) so the
 * caller can fall back to xterm's default wheel behavior.
 */
/**
 * B-107: paste one message into the terminal hosting an ACTIVE mirrored
 * claude (the structured view's input bar). The daemon pastes via tmux
 * bracketed paste + Enter; it HARD-refuses when the mirror binding is not
 * active (claude gone → the bytes would execute in a bare shell). Returns a
 * typed failure so the UI can distinguish "claude exited" from "old CLI".
 */
export async function machineMirrorTerminalSend(
    machineId: string,
    terminalId: string,
    text: string,
): Promise<{ success: true } | { success: false; reason: 'not-active' | 'unsupported' | 'error'; error: string }> {
    try {
        const r = await apiSocket.machineRPC<
            { type?: string; error?: string },
            { terminalId: string; text: string; submit: boolean }
        >(machineId, 'mirror-terminal-send', { terminalId, text, submit: true });
        // Daemon-side handler errors ride back as `{ error }` in a normal
        // response (RpcHandlerManager envelope) — machineRPC doesn't throw.
        if (typeof r?.error === 'string') {
            return {
                success: false,
                reason: r.error === 'mirror-not-active' ? 'not-active' : 'error',
                error: r.error,
            };
        }
        if (r?.type === 'success') return { success: true };
        return { success: false, reason: 'error', error: 'unexpected response' };
    } catch (error) {
        const message = error instanceof Error ? error.message : 'send failed';
        // An old CLI has no handler registered → the relay reports an unknown
        // method; surface it as "upgrade the CLI" instead of a generic error.
        const unsupported = /unknown|not.*(found|registered)|no handler/i.test(message);
        return { success: false, reason: unsupported ? 'unsupported' : 'error', error: message };
    }
}

/**
 * B-121 (spec §D1b「粘贴专路」): paste text into a lines-mode terminal through
 * the daemon instead of `term.paste()`.
 *
 * Why the local paste stops working in v2: the daemon no longer has a pty — it
 * writes to the pane with `send-keys`, and a multi-line literal sent that way
 * EXECUTES line by line. Bracketed paste can't save it either: xterm brackets
 * only what it believes the app enabled, and tmux 3.6b exposes no
 * bracketed-paste format for the daemon to re-derive it. The daemon instead
 * does `load-buffer` + `paste-buffer -p -d` on the SAME control-mode command
 * FIFO the keystrokes use — which also keeps "paste then Enter" in order (two
 * executors would let the Enter land first and run an empty line).
 *
 * Wire contract: `text` carries LF (`\n`) line separators and no trailing
 * newline for insert-style pastes; tmux's `paste-buffer` translates LF→CR and
 * `-p` wraps it in the bracketed-paste markers when the pane asked for them.
 * Attach-mode (v1 daemon) terminals keep using `term.paste()`.
 */
export async function machineTerminalPaste(
    machineId: string,
    terminalId: string,
    text: string,
): Promise<boolean> {
    try {
        const r = await apiSocket.machineRPC<
            { type?: string; error?: string },
            { terminalId: string; text: string }
        >(machineId, 'terminal-paste', { terminalId, text });
        // Daemon handler errors ride back inside a normal response envelope.
        if (typeof r?.error === 'string') return false;
        return r?.type === 'success';
    } catch {
        return false;
    }
}

/** One page of a held full capture, or the reason it can't be served. */
export type TerminalHistoryPage =
    | { ok: true; page: number; totalPages: number; data: string }
    /** The daemon dropped or replaced the capture named by `snapshotId`
     *  (new capture / TTL / terminal reaped) — the client gives up on this
     *  assembly and retries the whole open once. */
    | { ok: false; expired: true }
    | { ok: false; expired: false; error: string };

/**
 * B-121 (spec §D1「历史分页 RPC」): fetch one page of the full capture the
 * daemon is holding under `snapshotId` (established by the lines-mode open
 * response). `data` is base64, ≤256KB per page so the encrypted RPC envelope
 * (~342KB) stays well under the server's 1e6 socket.io frame limit — going over
 * disconnects the daemon socket, which would drop EVERY terminal on that
 * machine at once.
 *
 * History pages are completely decoupled from the live stream: they never enter
 * the ring, never touch seq, and are written raw during the atomic rebuild.
 */
export async function machineTerminalHistory(
    machineId: string,
    terminalId: string,
    snapshotId: string,
    page: number,
): Promise<TerminalHistoryPage> {
    try {
        const r = await apiSocket.machineRPC<
            { page?: number; totalPages?: number; data?: string; error?: string },
            { terminalId: string; snapshotId: string; page: number }
        >(machineId, 'terminal-history', { terminalId, snapshotId, page });
        if (typeof r?.error === 'string') {
            return r.error === 'snapshot-expired'
                ? { ok: false, expired: true }
                : { ok: false, expired: false, error: r.error };
        }
        if (typeof r?.data !== 'string') {
            return { ok: false, expired: false, error: 'malformed history page' };
        }
        return {
            ok: true,
            page: typeof r.page === 'number' ? r.page : page,
            totalPages: typeof r.totalPages === 'number' ? r.totalPages : 0,
            data: r.data,
        };
    } catch (error) {
        return {
            ok: false,
            expired: false,
            error: error instanceof Error ? error.message : 'history page failed',
        };
    }
}

export async function machineScrollTerminal(
    machineId: string,
    terminalId: string,
    lines: number,
): Promise<boolean> {
    try {
        const r = await apiSocket.machineRPC<
            { type: string },
            { terminalId: string; lines: number }
        >(machineId, 'terminal-scroll', { terminalId, lines });
        return r?.type === 'success';
    } catch {
        return false;
    }
}

/** Permanently destroy a terminal's tmux session on the machine. Returns
 *  whether the machine acked (false = offline/timeout/error; never throws) —
 *  a failed kill must surface to the user instead of pretending the terminal
 *  is gone (the machine would push it right back). */
/** B-265: restore a closed terminal in place (same id / cwd / title / tags;
 *  claude resumed when the daemon's record knows the conversation). Callers
 *  must check `terminalRestoreSupported(daemonState)` first — an unregistered
 *  RPC makes the server wait 15 s before failing. Never throws. */
export type RestoreTerminalResult =
    | { ok: true }
    | { ok: false; reason: 'unsupported' | 'no-record' | 'missing-cwd' | 'invalid-id' | 'tmux-session-gone' | 'error'; message?: string };
export async function machineRestoreTerminal(machineId: string, terminalId: string): Promise<RestoreTerminalResult> {
    try {
        const result = await apiSocket.machineRPC<
            { type: 'success'; terminalId: string } | { type: 'error'; reason?: string; errorMessage?: string } | { error?: string },
            { terminalId: string }
        >(machineId, 'restore-terminal', { terminalId }, { timeoutMs: 20_000 });
        if (result && 'type' in result && result.type === 'success') return { ok: true };
        const text = (result && 'error' in result && typeof result.error === 'string' && result.error)
            || (result && 'errorMessage' in result && typeof result.errorMessage === 'string' && result.errorMessage)
            || '';
        const reason = (result && 'reason' in result && typeof result.reason === 'string') ? result.reason : '';
        if (/method not found|rpc method not available/i.test(text)) return { ok: false, reason: 'unsupported', message: text };
        if (reason === 'no-record' || reason === 'missing-cwd' || reason === 'invalid-id' || reason === 'tmux-session-gone') return { ok: false, reason, message: text };
        return { ok: false, reason: 'error', message: text || 'restore-terminal failed' };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/method not found|rpc method not available/i.test(message)) return { ok: false, reason: 'unsupported', message };
        return { ok: false, reason: 'error', message };
    }
}

/** B-273: the machine's OWN tmux sessions (never vh-*) for the new-terminal
 *  panel's "attach an existing session". Callers must check
 *  `tmuxSessionsSupported(daemonState)` first (unregistered RPC = 15 s server
 *  stall). Never throws; [] on any failure. */
export async function machineListTmuxSessions(machineId: string): Promise<UserTmuxSession[]> {
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<unknown, Record<string, never>>(
            machineId, 'list-tmux-sessions', {}, { timeoutMs: 10_000 },
        );
        return parseTmuxSessions(result);
    } catch {
        return [];
    }
}

/** B-290: list the Claude Code conversations stored on a machine so one can
 *  be imported. Callers must check `claudeHistorySupported(daemonState)` first
 *  (an unregistered RPC makes the server wait before failing). Never throws —
 *  a failure surfaces as `{ ok: false }` so the picker can say so instead of
 *  showing an empty list. */
export async function machineListClaudeHistory(
    machineId: string,
    opts?: { directory?: string; limit?: number; exclude?: string[] },
): Promise<{ ok: true; entries: ClaudeHistoryEntry[]; truncated: boolean } | { ok: false; message?: string }> {
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<unknown, { directory?: string; limit?: number; exclude?: string[] }>(
            machineId,
            'claude-list-history',
            {
                ...(opts?.directory ? { directory: opts.directory } : {}),
                ...(typeof opts?.limit === 'number' ? { limit: opts.limit } : {}),
                ...(opts?.exclude && opts.exclude.length > 0 ? { exclude: opts.exclude } : {}),
            },
            { timeoutMs: 20_000 },
        );
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === 'string' && error) return { ok: false, message: error };
        return { ok: true, entries: parseClaudeHistory(result), truncated: (result as any)?.truncated === true };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
}

/** B-290: import a Claude Code conversation in one round trip. The daemon
 *  forks the transcript and spawns a Happy session that resumes the copy,
 *  deleting the copy on every non-success path — so a failed import cannot
 *  leave an orphan that the picker lists as a second original. Returns the
 *  same three shapes as a spawn, so the caller can run the usual
 *  "create the directory?" confirmation and retry with `approved`. */
export type ImportClaudeSessionResult =
    | { type: 'success'; sessionId: string; newClaudeSessionId?: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | { type: 'error'; errorMessage: string };
export async function machineImportClaudeSession(options: {
    machineId: string;
    directory: string;
    claudeSessionId: string;
    approvedNewDirectoryCreation?: boolean;
    permissionMode?: string;
    /** B-294: source title, stamped on the new session's metadata by the CLI.
     *  Old daemons ignore it; the caller sets the title itself as a fallback. */
    title?: string;
}): Promise<ImportClaudeSessionResult> {
    const { machineId, directory, claudeSessionId, approvedNewDirectoryCreation = false, permissionMode, title } = options;
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<ImportClaudeSessionResult, {
            directory: string;
            claudeSessionId: string;
            approvedNewDirectoryCreation?: boolean;
            permissionMode?: string;
            title?: string;
        }>(
            machineId,
            'claude-import-session',
            { directory, claudeSessionId, approvedNewDirectoryCreation, permissionMode, title },
            { timeoutMs: 25_000 },
        );
        // A handler that throws comes back as a normal ack carrying `error`
        // (iron rule 17), so check that before trusting the payload.
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === 'string' && error) return { type: 'error', errorMessage: error };
        if (result && (result.type === 'success' || result.type === 'requestToApproveDirectoryCreation' || result.type === 'error')) {
            return result;
        }
        return { type: 'error', errorMessage: 'Unexpected import response' };
    } catch (error) {
        return { type: 'error', errorMessage: error instanceof Error ? error.message : String(error) };
    }
}

/** B-464: list the Codex threads stored on a machine so one can be imported.
 *  Callers must check `codexHistorySupported(daemonState)` first. Never throws. */
export async function machineListCodexHistory(
    machineId: string,
    opts?: { directory?: string; limit?: number; exclude?: string[] },
): Promise<{ ok: true; entries: CodexHistoryEntry[]; truncated: boolean } | { ok: false; message?: string }> {
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<unknown, { directory?: string; limit?: number; exclude?: string[] }>(
            machineId,
            'codex-list-history',
            {
                ...(opts?.directory ? { directory: opts.directory } : {}),
                ...(typeof opts?.limit === 'number' ? { limit: opts.limit } : {}),
                ...(opts?.exclude && opts.exclude.length > 0 ? { exclude: opts.exclude } : {}),
            },
            { timeoutMs: 20_000 },
        );
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === 'string' && error) return { ok: false, message: error };
        return { ok: true, entries: parseCodexHistory(result), truncated: (result as any)?.truncated === true };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
}

/** B-464: import a Codex thread. The daemon spawns a Codex session whose
 *  wrapper forks the thread through the app-server and continues on the fork
 *  (copy semantics, the original is never touched). Same three shapes as a
 *  spawn, so the caller can run the "create the directory?" confirmation and
 *  retry with `approved`. */
export type ImportCodexSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | { type: 'error'; errorMessage: string };
export async function machineImportCodexSession(options: {
    machineId: string;
    directory: string;
    codexThreadId: string;
    approvedNewDirectoryCreation?: boolean;
    permissionMode?: string;
    title?: string;
}): Promise<ImportCodexSessionResult> {
    const { machineId, directory, codexThreadId, approvedNewDirectoryCreation = false, permissionMode, title } = options;
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<ImportCodexSessionResult, {
            directory: string;
            codexThreadId: string;
            approvedNewDirectoryCreation?: boolean;
            permissionMode?: string;
            title?: string;
        }>(
            machineId,
            'codex-import-session',
            { directory, codexThreadId, approvedNewDirectoryCreation, permissionMode, title },
            { timeoutMs: 25_000 },
        );
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === 'string' && error) return { type: 'error', errorMessage: error };
        if (result && (result.type === 'success' || result.type === 'requestToApproveDirectoryCreation' || result.type === 'error')) {
            return result;
        }
        return { type: 'error', errorMessage: 'Unexpected import response' };
    } catch (error) {
        return { type: 'error', errorMessage: error instanceof Error ? error.message : String(error) };
    }
}

/** B-549: full-text search over a machine's Claude Code / Codex history.
 *  The daemon indexes the transcripts locally and always answers at once —
 *  while a pass is running it says `indexing` (with progress) and the caller
 *  polls. Callers must check `historySearchSupported(daemonState)` first (an
 *  unregistered RPC makes the server wait before failing). Never throws. */
export async function machineHistorySearch(
    machineId: string,
    params: { op?: 'search' | 'status' | 'clear'; query?: string; limit?: number; agent?: 'claude' | 'codex' },
    /** B-650: the cross-machine fan-out gives each machine a shorter budget. */
    opts: { timeoutMs?: number } = {},
): Promise<({ ok: true } & HistorySearchPayload) | { ok: false; message?: string }> {
    try {
        await ensureMachineEncryption(machineId);
        const result = await apiSocket.machineRPC<unknown, typeof params>(
            machineId, 'history-search', params, { timeoutMs: opts.timeoutMs ?? 20_000 },
        );
        // Iron rule 17: a throwing handler resolves as `{ error }`.
        const error = (result as { error?: unknown } | null)?.error;
        if (typeof error === 'string' && error) return { ok: false, message: error };
        return { ok: true, ...parseHistorySearch(result) };
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * B-474: drop one terminal from an OFFLINE machine's stored list.
 *
 * `kill-terminal` is an RPC to the daemon, so a machine that is gone (a pod
 * that was destroyed, a laptop that will not come back) leaves its rows in the
 * sidebar forever: the server keeps the last `daemonState` and the list is
 * rendered from it. This rewrites that stored state instead — the same
 * account-scoped, version-checked `machine-update-state` the daemon itself
 * uses — so the row disappears on every device and survives a reload.
 *
 * It is a LIST edit, not a kill: nothing is terminated on the machine. If the
 * machine comes back and its tmux session is really still there, its next push
 * carries the terminal again and the row returns — which is the honest
 * outcome, and what the confirm dialog promises.
 *
 * Returns the terminal list that was stored (so the caller can apply it
 * locally), or a failure the caller surfaces. Never throws.
 */
export async function machineForgetTerminal(
    machineId: string,
    terminalId: string,
): Promise<{ ok: true; terminals: MachineTerminal[] } | { ok: false; message?: string }> {
    const machineEncryption = sync.encryption.getMachineEncryption(machineId);
    if (!machineEncryption) return { ok: false, message: 'Machine encryption not available' };
    const machine = storage.getState().machines[machineId];
    if (!machine) return { ok: false, message: 'Machine not found' };
    let state = (machine.daemonState ?? null) as Record<string, unknown> | null;
    let expectedVersion = machine.daemonStateVersion ?? 0;

    for (let attempt = 0; attempt < 3; attempt++) {
        const edit = daemonStateWithoutTerminal(state, terminalId, Date.now());
        if (!edit.changed) return { ok: true, terminals: edit.terminals };
        try {
            const encrypted = await machineEncryption.encryptRaw(edit.next);
            const result = await apiSocket.emitWithAck<{
                result: 'success' | 'version-mismatch' | 'error';
                version?: number;
                daemonState?: string;
                message?: string;
            }>('machine-update-state', { machineId, daemonState: encrypted, expectedVersion });
            if (result?.result === 'success') return { ok: true, terminals: edit.terminals };
            if (result?.result !== 'version-mismatch') return { ok: false, message: result?.message };
            // The daemon (or another tab) wrote first — redo the edit on top of
            // what is stored now rather than clobbering it.
            expectedVersion = result.version ?? expectedVersion;
            state = result.daemonState
                ? (await machineEncryption.decryptRaw(result.daemonState)) as typeof state
                : state;
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
        }
    }
    return { ok: false, message: 'Machine state kept changing' };
}

export async function machineKillTerminal(machineId: string, terminalId: string, opts?: {
    /** B-283: also kill the user tmux session the terminal is attached to.
     *  Send only when `killAttachedSupported(daemonState)` — an old daemon
     *  ignores the field and kills the web terminal alone. */
    alsoAttached?: boolean;
}): Promise<boolean> {
    try {
        const r = await apiSocket.machineRPC<{ type: 'success' }, { terminalId: string; alsoAttached?: boolean }>(
            machineId, 'kill-terminal', { terminalId, ...(opts?.alsoAttached ? { alsoAttached: true } : {}) },
        );
        return (r as unknown as { type?: string })?.type === 'success';
    } catch {
        return false;
    }
}

/** Claude Code status inside a terminal, reported by newer daemons.
 *  Old daemons omit the field entirely — treat `undefined` as "unknown" and
 *  keep the default terminal rendering (no agent dot, no alerts). */
export type TerminalAgentState = 'working' | 'needs_input' | 'idle' | 'shell';

export interface MachineTerminal {
    id: string;
    title?: string;
    /** Present (including []) only when the daemon supports terminal tags. */
    tags?: string[];
    /** B-868: Very Happy project id; null = none; absent from old daemons. */
    projectId?: string | null;
    cwd?: string;
    createdAt?: number;
    /** tmux session_activity (ms) — newer daemons only; fall back to createdAt. */
    activityAt?: number;
    agentState?: TerminalAgentState;
    agentKind?: string;
    agentObservedAt?: number;
    /** B-105: id of this terminal's shadow mirror session (a hand-launched
     *  `claude` is being tailed into it). Absent when there is no mirror. */
    mirrorSessionId?: string;
    /** B-150: the daemon auto-restored this terminal after a restart (ms epoch).
     *  Directory and conversation carried over; the processes are new. The
     *  daemon clears it once the terminal is opened, so it is a "while you were
     *  away" hint, not a permanent property. */
    restoredAt?: number;
    /** B-273: name of the user tmux session attached inside this terminal. */
    attachTmux?: string;
    /** B-486: a direct shell (the machine has no tmux) — ends with the daemon,
     *  cannot be reattached after a restart. */
    direct?: boolean;
}

/** Persist a terminal's title on the machine so every device sees it.
 *  `ifAbsent` (auto-title from first command) won't overwrite a manual rename.
 *  The confirming daemon push carries the title back to every device.
 *  Returns whether the RPC went through (false = offline/timeout; never throws). */
export async function machineSetTerminalTitle(machineId: string, terminalId: string, title: string, ifAbsent = false): Promise<boolean> {
    try {
        await apiSocket.machineRPC<{ type: 'success' }, { terminalId: string; title: string; ifAbsent: boolean }>(
            machineId, 'set-terminal-title', { terminalId, title, ifAbsent },
        );
        return true;
    } catch {
        return false; // best-effort
    }
}

/** Persist terminal tags in the owning daemon's tmux session. Never called
 * for old daemons: their pushed terminal row has tags === undefined. */
export async function machineSetTerminalTags(machineId: string, terminalId: string, tags: string[]): Promise<boolean> {
    try {
        await apiSocket.machineRPC<{ type: 'success' }, { terminalId: string; tags: string[] }>(
            machineId, 'set-terminal-tags', { terminalId, tags },
        );
        return true;
    } catch {
        return false;
    }
}

/** B-868: put a terminal in a project (id) or take it out (null) on the owning
 * daemon. Only called when `terminalProjectsSupported(daemonState)`. Returns
 * whether the daemon confirmed the write (an `{ error }` reply is a failure). */
export async function machineSetTerminalProject(machineId: string, terminalId: string, projectId: string | null): Promise<boolean> {
    try {
        const r = await apiSocket.machineRPC<{ type: 'success' } | { error?: string }, { terminalId: string; projectId: string | null }>(
            machineId, 'set-terminal-project', { terminalId, projectId },
        );
        return (r as { type?: string })?.type === 'success';
    } catch {
        return false;
    }
}

/**
 * Copy the source session's Claude JSONL on the daemon machine and return
 * the new Claude session UUID. Caller then spawns a fresh Happy session
 * with `resumeClaudeSessionId` set to that UUID to attach a new Happy
 * session row to the copied conversation.
 */
export async function claudeForkSession(options: ClaudeForkSessionOptions): Promise<ClaudeForkSessionResult> {
    const { machineId, directory, claudeSessionId } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeForkSessionResult, {
            directory: string;
            claudeSessionId: string;
        }>(
            machineId,
            'claude-fork-session',
            { directory, claudeSessionId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to fork session',
        };
    }
}

/**
 * Read the on-disk Claude JSONL on the daemon machine and return user-text
 * messages with their underlying claudeUuid + timestamp. Disk is the
 * source of truth for the rewind picker — server-side envelopes miss
 * claudeUuid for any user message that travelled via the legacy
 * `sentFrom: 'web'` path.
 */
export async function claudeListRewindPoints(
    options: ClaudeForkSessionOptions,
): Promise<ClaudeListRewindPointsResult> {
    const { machineId, directory, claudeSessionId } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeListRewindPointsResult, {
            directory: string;
            claudeSessionId: string;
        }>(
            machineId,
            'claude-list-rewind-points',
            { directory, claudeSessionId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list rewind points',
        };
    }
}

/**
 * Same as claudeForkSession, but truncates the copied JSONL right after the
 * line with `cutAfterUuid` (keeping the chosen message as the last entry,
 * dropping every line after — including the agent's response). Use this
 * for "rewind to message N and try again" flows. Daemon hard-fails if the
 * UUID isn't present in the source — never silently produces a
 * non-truncated copy.
 */
export async function claudeDuplicateSession(
    options: ClaudeForkSessionOptions & { cutAfterUuid: string },
): Promise<ClaudeForkSessionResult> {
    const { machineId, directory, claudeSessionId, cutAfterUuid } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeForkSessionResult, {
            directory: string;
            claudeSessionId: string;
            cutAfterUuid: string;
        }>(
            machineId,
            'claude-duplicate-session',
            { directory, claudeSessionId, cutAfterUuid },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to duplicate session',
        };
    }
}

export async function codexForkThread(options: CodexForkThreadOptions): Promise<CodexForkThreadResult> {
    const { machineId, directory, codexThreadId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexForkThreadResult, {
            directory: string;
            codexThreadId: string;
        }>(
            machineId,
            'codex-fork-thread',
            { directory, codexThreadId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to fork Codex thread',
        };
    }
}

export async function codexDuplicateThread(
    options: CodexForkThreadOptions & { cutAfterItemId: string },
): Promise<CodexForkThreadResult> {
    const { machineId, directory, codexThreadId, cutAfterItemId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexForkThreadResult, {
            directory: string;
            codexThreadId: string;
            cutAfterItemId: string;
        }>(
            machineId,
            'codex-duplicate-thread',
            { directory, codexThreadId, cutAfterItemId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to duplicate Codex thread',
        };
    }
}

export async function codexListRewindPoints(
    options: CodexForkThreadOptions,
): Promise<CodexListRewindPointsResult> {
    const { machineId, directory, codexThreadId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexListRewindPointsResult, {
            directory: string;
            codexThreadId: string;
        }>(
            machineId,
            'codex-list-rewind-points',
            { directory, codexThreadId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list Codex rewind points',
        };
    }
}

export async function machineResumeSession(
    options: ResumeSessionOptions & { model?: string; permissionMode?: string },
    opts?: { timeoutMs?: number },
    // session-recoverability: a merely-offline (non-archived) session must NOT go
    // through unarchive→resume→re-archive-on-failure — that would ARCHIVE a
    // healthy session on a transient resume failure. skipArchiveDance passes a
    // no-op unarchive with supported:false, so commitSessionResume keeps the
    // normalizeResumeResult + try/catch but runs neither unarchive nor rearchive.
    flags?: { skipArchiveDance?: boolean },
): Promise<SpawnSessionResult> {
    const { machineId, sessionId, model, permissionMode } = options;
    const resume = () => apiSocket.machineRPC<SpawnSessionResult, { sessionId: string; model?: string; permissionMode?: string }>(
        machineId,
        'resume-happy-session',
        { sessionId, model, permissionMode },
        opts,
    );
    if (flags?.skipArchiveDance) {
        return commitSessionResume(
            async () => ({ success: true, supported: false }),
            resume,
            async () => ({ success: true }),
        );
    }
    return commitSessionResume(
        () => sessionUnarchive(sessionId),
        resume,
        () => sessionArchive(sessionId),
    );
}

/**
 * B-264: relaunch a LIVE-but-broken session in place. Symmetric to
 * machineResumeSession, but the `restart-session` handler stops the broken
 * wrapper first and there is NO archive/unarchive dance — the session is live,
 * not archived. A daemon predating the handler answers with "Method not found"
 * (machineRPC rethrows it); callers map that to a "too old" hint.
 */
export async function machineRestartSession(
    options: { machineId: string; sessionId: string; model?: string; permissionMode?: string; ifIdle?: true; whenIdle?: true },
    opts?: { timeoutMs?: number },
): Promise<SpawnSessionResult> {
    const { machineId, sessionId, model, permissionMode, ifIdle, whenIdle } = options;
    try {
        // B-894 `ifIdle`: the daemon refuses with `busy:<reason>` instead of stopping a busy session.
        // B-911 `whenIdle`: queue until idle — only for a daemon advertising `autoRestart.idleRestart` (an older one restarts at once).
        return await apiSocket.machineRPC<SpawnSessionResult, { sessionId: string; model?: string; permissionMode?: string; ifIdle?: true; whenIdle?: true }>(
            machineId,
            'restart-session',
            { sessionId, model, permissionMode, ...(ifIdle ? { ifIdle } : {}), ...(whenIdle ? { whenIdle } : {}) },
            opts,
        );
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to restart session',
        };
    }
}

/**
 * Permanently remove a machine from the server. Sessions spawned by the
 * machine are preserved; only the Machine row and its AccessKeys are deleted.
 */
export async function machineDelete(machineId: string): Promise<{ success: boolean; message?: string }> {
    try {
        const response = await apiSocket.request(`/v1/machines/${machineId}`, {
            method: 'DELETE'
        });
        if (response.ok) {
            return { success: true };
        }
        const error = await response.text();
        return { success: false, message: error || 'Failed to delete machine' };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Stop the daemon on a specific machine
 */
export async function machineStopDaemon(machineId: string): Promise<{ message: string }> {
    const result = await apiSocket.machineRPC<{ message: string }, {}>(
        machineId,
        'stop-daemon',
        {}
    );
    return result;
}

/**
 * Execute a bash command on a specific machine
 */
export async function machineBash(
    machineId: string,
    command: string,
    cwd: string
): Promise<{
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
}> {
    try {
        const result = await apiSocket.machineRPC<{
            success: boolean;
            stdout: string;
            stderr: string;
            exitCode: number;
        }, {
            command: string;
            cwd: string;
        }>(
            machineId,
            'bash',
            { command, cwd }
        );
        return result;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1
        };
    }
}

/**
 * Update machine metadata with optimistic concurrency control and automatic retry
 */
export async function machineUpdateMetadata(
    machineId: string,
    metadata: MachineMetadata,
    expectedVersion: number,
    maxRetries: number = 3
): Promise<{ version: number; metadata: string }> {
    let currentVersion = expectedVersion;
    let currentMetadata = { ...metadata };
    let retryCount = 0;

    const machineEncryption = sync.encryption.getMachineEncryption(machineId);
    if (!machineEncryption) {
        throw new Error(`Machine encryption not found for ${machineId}`);
    }

    while (retryCount < maxRetries) {
        const encryptedMetadata = await machineEncryption.encryptRaw(currentMetadata);

        const result = await apiSocket.emitWithAck<{
            result: 'success' | 'version-mismatch' | 'error';
            version?: number;
            metadata?: string;
            message?: string;
        }>('machine-update-metadata', {
            machineId,
            metadata: encryptedMetadata,
            expectedVersion: currentVersion
        });

        if (result.result === 'success') {
            return {
                version: result.version!,
                metadata: result.metadata!
            };
        } else if (result.result === 'version-mismatch') {
            // Get the latest version and metadata from the response
            currentVersion = result.version!;
            const latestMetadata = await machineEncryption.decryptRaw(result.metadata!) as MachineMetadata;

            // Merge our changes with the latest metadata
            // Preserve the displayName we're trying to set, but use latest values for other fields
            currentMetadata = {
                ...latestMetadata,
                displayName: metadata.displayName // Keep our intended displayName change
            };

            retryCount++;

            // If we've exhausted retries, throw error
            if (retryCount >= maxRetries) {
                throw new Error(`Failed to update after ${maxRetries} retries due to version conflicts`);
            }

            // Otherwise, loop will retry with updated version and merged metadata
        } else {
            throw new Error(result.message || 'Failed to update machine metadata');
        }
    }

    throw new Error('Unexpected error in machineUpdateMetadata');
}

/**
 * Set a session's title by writing `metadata.summary` directly via the
 * session `update-metadata` socket op (the same server op the CLI uses).
 *
 * This is the manual-rename write path: it bypasses the Happy `change_title`
 * MCP tool entirely (no agent round-trip). The server validates `accountId`
 * ownership and broadcasts an `update-session` to all interested clients,
 * so the CLI and other devices pick up the new title automatically.
 *
 * Pass an empty/whitespace title to clear the summary back to "no title".
 * Optimistic concurrency with bounded retry on version-mismatch.
 */
export async function sessionUpdateTitle(
    sessionId: string,
    title: string,
    maxRetries: number = 3
): Promise<void> {
    await sessionUpdateTitleTags(sessionId, { title }, maxRetries);
}

/**
 * Write title (`metadata.summary`) and/or tags (`metadata.tags`) in ONE
 * `update-metadata` round-trip — the rename modal edits both together, and a
 * single write avoids a pointless second version bump + conflict window.
 *
 * `title === undefined` / `tags === undefined` leave that field untouched;
 * an empty title clears the summary, an empty tags array deletes the field
 * (optional-only in MetadataSchema — never store a ghost `[]`).
 *
 * Same optimistic-concurrency/rebase semantics as the original
 * sessionUpdateTitle (see the version-mismatch comments below).
 */
export async function sessionUpdateTitleTags(
    sessionId: string,
    changes: TitleTagsChanges,
    maxRetries: number = 3
): Promise<void> {
    await sessionApplyMetadata(sessionId, (base) => applyTitleTagsChanges(base, changes), maxRetries);
}

/**
 * Stamp the user's "mark done" moment on a session (`metadata.completedAt`).
 * The board's Done column derives its session records from this field; it
 * rides the normal metadata sync so every device sees the record for free.
 */
export async function sessionMarkCompleted(sessionId: string, maxRetries: number = 3): Promise<void> {
    const at = Date.now();
    await sessionApplyMetadata(sessionId, (base) => ({ ...base, completedAt: at }), maxRetries);
}

/**
 * Generic metadata write with the optimistic-concurrency/rebase loop
 * extracted from the original sessionUpdateTitle: on a version-mismatch the
 * server's authoritative {version, metadata} become the new base and `apply`
 * is replayed on top, so a concurrent CLI metadata write can never drop this
 * edit (and vice versa).
 */
export async function sessionApplyMetadata(
    sessionId: string,
    apply: (base: Metadata) => Metadata,
    maxRetries: number = 3
): Promise<void> {
    const sessionEncryption = sync.encryption.getSessionEncryption(sessionId);
    if (!sessionEncryption) {
        throw new Error(`Session encryption not found for ${sessionId}`);
    }

    // Seed base metadata/version from local storage, then keep them in lock-step
    // with what the SERVER reports on a version-mismatch. We must NOT re-derive
    // the base from `sync.refreshSessions()` on each retry: refreshSessions()
    // coalesces onto an already-in-flight `/v1/sessions` fetch (very common on an
    // active session that is constantly invalidating sessionsSync as the CLI
    // streams updates), so it can hand back a version that predates the conflict
    // — the retry then re-sends the same stale expectedVersion, mismatches again,
    // and after maxRetries the rename is thrown away (and the callers swallow it,
    // so an active-session rename silently never persists → no device ever sees
    // the new title). The version-mismatch ack already carries the authoritative
    // current {version, metadata}; apply the summary on top of THAT and retry,
    // exactly like the CLI's own updateMetadata does.
    const initial = storage.getState().sessions[sessionId];
    if (!initial) {
        throw new Error(`Session not found: ${sessionId}`);
    }
    if (!initial.metadata) {
        throw new Error(`Session metadata not loaded for ${sessionId}`);
    }
    let baseMetadata: Metadata = initial.metadata;
    let expectedVersion = initial.metadataVersion;

    let retryCount = 0;
    while (retryCount <= maxRetries) {
        const nextMetadata = apply(baseMetadata);

        const encryptedMetadata = await sessionEncryption.encryptMetadata(nextMetadata);
        const result = await apiSocket.emitWithAck<{
            result: 'success' | 'version-mismatch' | 'error';
            version?: number;
            metadata?: string;
        }>('update-metadata', {
            sid: sessionId,
            metadata: encryptedMetadata,
            expectedVersion
        });

        if (result.result === 'success') {
            // The server broadcasts an `update-session` which the sync reducer
            // applies to storage; no manual local write needed.
            return;
        } else if (result.result === 'version-mismatch') {
            // The server rejected our expectedVersion and returned the current
            // authoritative version + metadata. Rebase onto it (preserving any
            // fields another writer — e.g. the CLI — just changed) and retry with
            // the summary re-applied on top, so a concurrent CLI metadata write
            // can no longer drop the rename.
            if (typeof result.version === 'number') {
                expectedVersion = result.version;
            }
            if (result.metadata) {
                const latest = await sessionEncryption.decryptMetadata(result.version ?? expectedVersion, result.metadata);
                if (latest) {
                    baseMetadata = latest;
                }
            }
            retryCount++;
            continue;
        } else {
            throw new Error('Failed to update session metadata');
        }
    }

    throw new Error(`Failed to update session metadata after ${maxRetries} retries due to version conflicts`);
}

/**
 * Abort the current session operation
 */
export async function sessionAbort(sessionId: string): Promise<void> {
    // B-320: a handler that throws answers with `{ error }` under a NORMAL ack
    // (铁律 17), so without this check a failed stop resolves as success and the
    // user sees nothing at all.
    const raw = await apiSocket.sessionRPC(sessionId, 'abort', {
        reason: `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.`
    });
    throwIfRpcError(raw);
}

/** Gracefully redirect a live Claude turn while preserving the long-lived query. */
export async function sessionSteer(sessionId: string): Promise<void> {
    // B-320: same 铁律 17 swallow as sessionAbort — a refused steer must not
    // look like a delivered one.
    const raw = await apiSocket.sessionRPC(sessionId, 'steer', {});
    throwIfRpcError(raw);
}

/** Change the permission mode of the active Claude SDK Query. */
export async function sessionSetPermissionMode(
    sessionId: string,
    mode: string,
): Promise<SessionPermissionModeChangeResponse> {
    // B-320: 铁律 17 — check before trusting the payload, or the store reads
    // `undefined` off an error envelope and reports a mode that never applied.
    const raw = await apiSocket.sessionRPC<SessionPermissionModeChangeResponse, { mode: string }>(
        sessionId,
        'set-permission-mode',
        { mode },
    );
    throwIfRpcError(raw);
    return raw;
}

export async function sessionCancelQueuedMessage(
    sessionId: string,
    localKey: string,
    text: string,
    targetLocalKeys: string[],
): Promise<boolean> {
    const response = await apiSocket.sessionRPC<{ removed: boolean }, { localKey: string; text: string }>(
        sessionId,
        'cancelQueuedMessage',
        { localKey, text },
    );
    // B-320: without this a thrown handler arrives as `{ error }` with no
    // `removed`, and the caller renders "已经开始了，来不及取消" — an error
    // painted as a normal business outcome.
    throwIfRpcError(response);
    if (!response?.removed) return false;
    await sync.recordQueueCancellation(sessionId, targetLocalKeys);
    return true;
}

/**
 * Allow a permission request
 */
export async function sessionAllow(sessionId: string, id: string, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', allowedTools?: string[], decision?: 'approved' | 'approved_for_session', updatedInput?: Record<string, unknown>): Promise<void> {
    const request: SessionPermissionRequest = { id, approved: true, mode, allowTools: allowedTools, decision, updatedInput };
    // B-320: 铁律 17. A silently swallowed approval leaves the request hanging.
    const raw = await apiSocket.sessionRPC(sessionId, 'permission', request);
    throwIfRpcError(raw);
}

/**
 * Deny a permission request
 */
export async function sessionDeny(sessionId: string, id: string, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', allowedTools?: string[], decision?: 'denied' | 'abort'): Promise<void> {
    const request: SessionPermissionRequest = { id, approved: false, mode, allowTools: allowedTools, decision };
    // B-320: 铁律 17. A swallowed DENY is the dangerous one — the user believes
    // they refused while the request is still outstanding.
    const raw = await apiSocket.sessionRPC(sessionId, 'permission', request);
    throwIfRpcError(raw);
}

/**
 * Request mode change for a session
 */
export async function sessionSwitch(sessionId: string, to: 'remote' | 'local'): Promise<boolean> {
    const request: SessionModeChangeRequest = { to };
    const response = await apiSocket.sessionRPC<boolean, SessionModeChangeRequest>(
        sessionId,
        'switch',
        request,
    );
    return response;
}

/**
 * Execute a bash command in the session
 */
export async function sessionBash(sessionId: string, request: SessionBashRequest): Promise<SessionBashResponse> {
    try {
        const response = await apiSocket.sessionRPC<SessionBashResponse, SessionBashRequest>(
            sessionId,
            'bash',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Read a file from the session
 */
export async function sessionReadFile(sessionId: string, path: string): Promise<SessionReadFileResponse> {
    try {
        const request: SessionReadFileRequest = { path };
        const response = await apiSocket.sessionRPC<SessionReadFileResponse, SessionReadFileRequest>(
            sessionId,
            'readFile',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Write a file to the session
 */
export async function sessionWriteFile(
    sessionId: string,
    path: string,
    content: string,
    expectedHash?: string | null
): Promise<SessionWriteFileResponse> {
    try {
        const request: SessionWriteFileRequest = { path, content, expectedHash };
        const response = await apiSocket.sessionRPC<SessionWriteFileResponse, SessionWriteFileRequest>(
            sessionId,
            'writeFile',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Upload a user file to the machine, staged under ~/.happy/uploads/<sessionId>/
 * (outside the session cwd). Returns the absolute path so it can be referenced
 * in chat for the agent to read with its own tools. Works on both execution
 * paths (local + remote), unlike inline multimodal which is remote-only.
 */
export async function sessionUploadFile(
    sessionId: string,
    name: string,
    content: string,
): Promise<{ success: boolean; path?: string; size?: number; error?: string }> {
    try {
        return await apiSocket.sessionRPC<
            { success: boolean; path?: string; size?: number; error?: string },
            { name: string; content: string; subdir?: string }
        >(sessionId, 'uploadFile', { name, content, subdir: sessionId });
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/**
 * List directory contents in the session
 */
export async function sessionListDirectory(sessionId: string, path: string): Promise<SessionListDirectoryResponse> {
    try {
        const request: SessionListDirectoryRequest = { path };
        const response = await apiSocket.sessionRPC<SessionListDirectoryResponse, SessionListDirectoryRequest>(
            sessionId,
            'listDirectory',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Get directory tree from the session
 */
export async function sessionGetDirectoryTree(
    sessionId: string,
    path: string,
    maxDepth: number
): Promise<SessionGetDirectoryTreeResponse> {
    try {
        const request: SessionGetDirectoryTreeRequest = { path, maxDepth };
        const response = await apiSocket.sessionRPC<SessionGetDirectoryTreeResponse, SessionGetDirectoryTreeRequest>(
            sessionId,
            'getDirectoryTree',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Run ripgrep in the session
 */
export async function sessionRipgrep(
    sessionId: string,
    args: string[],
    cwd?: string
): Promise<SessionRipgrepResponse> {
    try {
        const request: SessionRipgrepRequest = { args, cwd };
        const response = await apiSocket.sessionRPC<SessionRipgrepResponse, SessionRipgrepRequest>(
            sessionId,
            'ripgrep',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Kill the session process immediately
 */
export async function sessionKill(sessionId: string): Promise<SessionKillResponse> {
    try {
        const response = await apiSocket.sessionRPC<SessionKillResponse, {}>(
            sessionId,
            'killSession',
            {}
        );
        return response;
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Archive a session by deactivating it on the server.
 * Use this when the CLI process is already dead and sessionKill can't reach it.
 */
export async function sessionArchive(sessionId: string, opts?: { keepalive?: boolean }): Promise<{ success: boolean; message?: string }> {
    try {
        // B-566: `keepalive` lets an archive committed during pagehide (undo
        // window flushed on page exit) outlive the document.
        const response = await apiSocket.request(`/v1/sessions/${sessionId}/archive`, {
            method: 'POST',
            ...(opts?.keepalive ? { keepalive: true } : {}),
        });
        if (!response.ok) {
            return { success: false, message: `Server error: ${response.status}` };
        }
        return { success: true };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/** Prepare an intentional resume. A 404 means an older server that has no
 * durable archive tombstone yet, so continuing preserves backward compat. */
export async function sessionUnarchive(sessionId: string): Promise<{ success: boolean; supported: boolean; message?: string }> {
    try {
        const response = await apiSocket.request(`/v1/sessions/${sessionId}/unarchive`, { method: 'POST' });
        if (response.status === 404) return { success: true, supported: false };
        if (!response.ok) return { success: false, supported: true, message: `Server error: ${response.status}` };
        return { success: true, supported: true };
    } catch (error) {
        return { success: false, supported: true, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/**
 * Permanently delete a session from the server
 * This will remove the session and all its associated data (messages, usage reports, access keys)
 * The session should be inactive/archived before deletion
 *
 * NOTE (B-083 archive-only): the web UI no longer exposes any delete entry —
 * archiving is the only way a chat session ends. This op is kept as the call
 * surface for a future data-retention sweep (B-025) and because its 404-idempotent
 * purge+tombstone semantics are battle-tested. Do not wire it back into UI.
 */
export async function sessionDelete(sessionId: string): Promise<{ success: boolean; message?: string }> {
    try {
        const response = await apiSocket.request(`/v1/sessions/${sessionId}`, {
            method: 'DELETE'
        });
        
        if (response.ok) {
            await response.json();
            // Purge local state right away instead of relying on the
            // delete-session socket echo — the socket may be down, and the
            // purge also tombstones the id so a raced session update or an
            // in-flight sessions fetch can't pop the session back into the
            // sidebar ("deleted session reappears" bug).
            sync.onSessionDeleted(sessionId);
            return { success: true };
        } else if (response.status === 404) {
            // Session is already gone server-side (e.g. a previous delete
            // succeeded but a raced update resurrected the local copy).
            // Treat as success and purge the local ghost so the user isn't
            // stuck with an undeletable session.
            sync.onSessionDeleted(sessionId);
            return { success: true };
        } else {
            const error = await response.text();
            return {
                success: false,
                message: error || 'Failed to delete session'
            };
        }
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

type ClaudeForkSource = {
    kind?: 'claude';
    sessionId: string;
    machineId: string;
    directory: string;
    claudeSessionId: string;
};

type CodexForkSource = {
    kind: 'codex';
    sessionId: string;
    machineId: string;
    directory: string;
    codexThreadId: string;
};

// Forking source description used by forkAndSpawn.
export type ForkSource = ClaudeForkSource | CodexForkSource;

type ForkOptions = {
    cutAfterUuid?: string;
    cutAfterItemId?: string;
    forkedFromMessageId?: string;
};

/**
 * Two-step orchestrator for the session fork / duplicate flow:
 *   1. Ask the daemon to copy (and optionally truncate) the source Claude
 *      JSONL — returns a fresh Claude session UUID.
 *   2. Spawn a new Happy session on the same machine with
 *      `resumeClaudeSessionId` set to that UUID so `claude --resume` picks
 *      up the copied conversation.
 *
 * Lineage (parentSessionId, forkedFromMessageId) rides through the spawn
 * RPC into env vars, then into the new Happy session's metadata at start
 * — so the parent link survives without any server-side schema change.
 */
export async function forkAndSpawn(
    source: ForkSource,
    opts: ForkOptions = {},
): Promise<SpawnSessionResult> {
    if (source.kind === 'codex') {
        const forkResult = opts.cutAfterItemId
            ? await codexDuplicateThread({
                machineId: source.machineId,
                directory: source.directory,
                codexThreadId: source.codexThreadId,
                cutAfterItemId: opts.cutAfterItemId,
            })
            : await codexForkThread({
                machineId: source.machineId,
                directory: source.directory,
                codexThreadId: source.codexThreadId,
            });

        if (forkResult.type !== 'success') {
            return { type: 'error', errorMessage: forkResult.errorMessage };
        }

        const spawnResult = await machineSpawnNewSession({
            source: 'fork',
            machineId: source.machineId,
            directory: source.directory,
            agent: 'codex',
            approvedNewDirectoryCreation: false,
            resumeCodexThreadId: forkResult.newCodexThreadId,
            parentSessionId: source.sessionId,
            forkedFromMessageId: opts.forkedFromMessageId,
        });

        if (spawnResult.type === 'success') {
            try {
                await sync.refreshSessions();
            } catch {
                // Refresh is best-effort; broadcast sync will still hydrate.
            }
        }

        return spawnResult;
    }

    const forkResult = opts.cutAfterUuid
        ? await claudeDuplicateSession({
            machineId: source.machineId,
            directory: source.directory,
            claudeSessionId: source.claudeSessionId,
            cutAfterUuid: opts.cutAfterUuid,
        })
        : await claudeForkSession({
            machineId: source.machineId,
            directory: source.directory,
            claudeSessionId: source.claudeSessionId,
        });

    if (forkResult.type !== 'success') {
        return { type: 'error', errorMessage: forkResult.errorMessage };
    }

    // B-262 A5: carry the parent's explicit mode (local / CLI-published) into
    // the fork; never the code default — a fork of a review-first session must
    // not silently start in yolo, and a fork of a yolo session must not start
    // asking. Old daemons ignore the field (allowlisted since spawn v1).
    const parentSession = storage.getState().sessions[source.sessionId];
    const parentMode = normalizeClaudeOutboundMode(parentSession?.permissionMode ?? parentSession?.metadata?.permissionMode ?? null);
    const spawnResult = await machineSpawnNewSession({
        source: 'fork',
        machineId: source.machineId,
        directory: source.directory,
        agent: 'claude',
        approvedNewDirectoryCreation: false,
        resumeClaudeSessionId: forkResult.newClaudeSessionId,
        parentSessionId: source.sessionId,
        forkedFromMessageId: opts.forkedFromMessageId,
        ...(parentMode ? { permissionMode: parentMode } : {}),
    });
    if (spawnResult.type === 'success' && parentMode) {
        storage.getState().updateSessionPermissionMode(spawnResult.sessionId, parentMode);
    }

    // Pull the newly-created session row into local sync state before we
    // hand control back to the caller — otherwise router.replace into the
    // new session id races the broadcast and the app screams
    // "Session X not found" until the next sync tick lands.
    if (spawnResult.type === 'success') {
        try {
            await sync.refreshSessions();
        } catch {
            // Refresh is best-effort; the broadcast will still hydrate the
            // session shortly even if this fetch flaked.
        }
    }

    return spawnResult;
}

// Export types for external use
export type {
    SessionBashRequest,
    SessionBashResponse,
    SessionReadFileResponse,
    SessionWriteFileResponse,
    SessionListDirectoryResponse,
    DirectoryEntry,
    SessionGetDirectoryTreeResponse,
    TreeNode,
    SessionRipgrepResponse,
    SessionKillResponse
};

// ── `/btw` side questions (B-283) ───────────────────────────────────────────
// Ask/poll/cancel instead of one blocking RPC: server + relay cap every RPC
// at 30s and a side answer over a big context routinely takes longer. The
// CLI keeps the running answer; the web polls until a terminal status.
export type SideQuestionStatus = 'running' | 'done' | 'error' | 'cancelled';
export interface SideQuestionExchangeInput {
    question: string;
    answer: string;
}
export interface SideQuestionAskResponse {
    requestId: string;
    /** false when the main session has not produced a Claude session id yet */
    hadContext: boolean;
}
export interface SideQuestionPollResponse {
    requestId: string;
    status: SideQuestionStatus;
    text: string;
    error?: string;
    startedAt: number;
    finishedAt?: number;
    /** B-861: the CLI's final word on context (absent from older CLIs). */
    hadContext?: boolean;
}

// A thrown CLI handler does NOT reject the RPC: RpcHandlerManager answers with
// `{ error }` under a normal ack. Surface it as a rejection here so the store
// never treats it as a successful payload (sibling wrappers do the same).
function throwIfRpcError(raw: unknown): void {
    const error = (raw && typeof raw === 'object') ? (raw as { error?: unknown }).error : undefined;
    if (typeof error === 'string' && error) throw new Error(error);
}

const BTW_SIDE_STATUSES: readonly SideQuestionStatus[] = ['running', 'done', 'error', 'cancelled'];

export async function sessionBtwAsk(
    sessionId: string,
    question: string,
    history: SideQuestionExchangeInput[],
): Promise<SideQuestionAskResponse> {
    const raw = await apiSocket.sessionRPC<unknown, { question: string; history: SideQuestionExchangeInput[] }>(
        sessionId,
        'btw-ask',
        { question, history },
        { timeoutMs: 20_000 },
    );
    throwIfRpcError(raw);
    const ack = raw as Partial<SideQuestionAskResponse> | null;
    if (!ack || typeof ack.requestId !== 'string' || !ack.requestId) throw new Error('Side question: malformed ask response');
    return { requestId: ack.requestId, hadContext: ack.hadContext === true };
}

export async function sessionBtwPoll(sessionId: string, requestId: string): Promise<SideQuestionPollResponse> {
    const raw = await apiSocket.sessionRPC<unknown, { requestId: string }>(
        sessionId,
        'btw-poll',
        { requestId },
        { timeoutMs: 20_000 },
    );
    throwIfRpcError(raw);
    const snap = raw as Partial<SideQuestionPollResponse> | null;
    if (!snap || !BTW_SIDE_STATUSES.includes(snap.status as SideQuestionStatus)) {
        throw new Error('Side question: malformed poll response');
    }
    return {
        requestId: typeof snap.requestId === 'string' ? snap.requestId : requestId,
        status: snap.status as SideQuestionStatus,
        text: typeof snap.text === 'string' ? snap.text : '',
        error: typeof snap.error === 'string' ? snap.error : undefined,
        startedAt: typeof snap.startedAt === 'number' ? snap.startedAt : Date.now(),
        finishedAt: typeof snap.finishedAt === 'number' ? snap.finishedAt : undefined,
        ...(typeof snap.hadContext === 'boolean' ? { hadContext: snap.hadContext } : {}),
    };
}

export async function sessionBtwCancel(sessionId: string, requestId: string): Promise<boolean> {
    const raw = await apiSocket.sessionRPC<unknown, { requestId: string }>(
        sessionId,
        'btw-cancel',
        { requestId },
        { timeoutMs: 20_000 },
    );
    throwIfRpcError(raw);
    return (raw as { cancelled?: unknown } | null)?.cancelled === true;
}
