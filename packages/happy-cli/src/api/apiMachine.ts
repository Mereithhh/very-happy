import { BrowserPairStore } from '@/browser/pairing';
import { BrowserLeases } from '@/browser/leases';
import { BROWSER_LEASE, BROWSER_PAIR } from '@slopus/happy-wire';
/**
 * WebSocket client for machine/daemon communication with Happy server
 * Similar to ApiSessionClient but for machine-scoped connections
 */

import { findCodexRollout, readCodexHandoff } from '@/codex/codexHandoff';
import type { AutoRestartSessionStatus } from '@/update/autoRestartPolicy';
import type { AgentAutoUpdateStatus } from '@/harness/agentAutoUpdate';
import { io, Socket } from 'socket.io-client';
import { type WebPanel, webPanelsSignature } from '@/webPanels/webPanels';
import { PLUGIN_API_LEVEL } from '@/plugins/manifest';
import { parsePluginOpAnswer, PLUGIN_OP_TIMEOUT_MS, type PluginServerOpResult } from '@/plugins/serverOp';
import { PLUGIN_SOCKET_EVENTS, PluginEventsDueSchema, PluginInstallChangedNoticeSchema } from '@slopus/happy-wire';

/** B-974c: what the daemon's plugin runtime does on connect and on the two machine-room notices. */
export type PluginNoticeHooks = { onConnected: () => void; onEventsDue: (installId: string) => void; onInstallChanged: (installId: string) => void };
import { logger } from '@/ui/logger'
import { connectGuarded, socketConnectGuard } from './socketConnectGuard';
import { summarizeSpawnSessionForLog } from '@/utils/spawnSessionLog';
import { configuration } from '@/configuration';
import { ClaudeAuthState, MachineMetadata, DaemonState, Machine, Update, UpdateMachineBody, type CliUpdateState } from './types';
import { withCurrentCliUpdateState } from '@/update/cliUpdate';
import { registerCommonHandlers, SpawnSessionOptions, SpawnSessionResult } from '../modules/common/registerCommonHandlers';
import { registerFsHandlers } from '../modules/fs/fsRpc';
import { registerTodoHandlers } from '@/modules/todo/todoRpc';
import { registerWorktreeHandlers } from '@/worktree/worktreeRpc';
import { registerModelConfigHandlers } from '@/modules/modelConfig/modelConfigRpc';
import type { ModelConfigService } from '@/modules/modelConfig/service';
import { registerAgentProfileHandlers } from '@/agentProfiles/agentProfileRpc';
import type { AccountService } from '@/agentProfiles/accountService';
import { configureWorktreeService } from '@/worktree/service';
import { encodeBase64, decodeBase64, encrypt, decrypt } from './encryption';
import { prepareClipboardHistoryText, prepareClipboardText } from '@/clipboard/limits';
import { backoff, delay } from '@/utils/time';
import { isRateQuotaCode, pauseForRateQuota } from './stateWriteRetry';
import { registerForkCopies } from './forkResults';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { answerSocketRequest, describeSocketAckDrop } from './socketAck';
import { CLI_ALIAS, CLI_TERMINAL_METHOD, CliTerminalLeases } from '@/terminal/cliAttach';
import { WebTerminalManager, TerminalListItem, tmuxRuntimeInfo } from '@/terminal/webTerminal';
import { sendToVhTerminal } from '@/assistant/terminals';
import { isValidTerminalId } from '@/assistant/ids';
import { parseMirrorSendParams } from '@/mirror/mirrorProtocol';
import { sendTerminalNotification, terminalNotifyLink, terminalNotifyMessage } from '@/terminal/terminalNotify';
import { detectCLIAvailability, CLIAvailability, withResolvedAgentBins } from '@/utils/detectCLI';
import { defaultAgentBinContext, defaultAgentBinProbes, rememberAgentBins, resolveAgentBins, type ResolvedAgentBins } from '@/utils/agentBinResolver';
import { detectResumeSupport, type ResumeSupport } from '@/resume/localHappyAgentAuth';
import { shouldReconnect } from '@/utils/lidState';
import { createReconnectGate } from './reconnectGate';
import { getClaudeProjectsRoot, getProjectPath } from '@/claude/utils/path';
import { readTrackedClaudeSessionIds, readTrackedCodexThreadIds } from '@/persistence';
import { listClaudeProjectDirs, listClaudeSessionHistory } from '@/claude/utils/claudeSessionHistory';
import {
    forkBeforeUserMessage,
    forkCompletedTurns as claudeForkCompletedTurns,
    forkSession as claudeForkSession,
    forkAndTruncateSession as claudeForkAndTruncateSession,
    listClaudeRewindPoints,
    discardForkedSession,
    ForkTruncateUuidNotFoundError,
    ForkSourceMissingError,
} from '@/claude/utils/claudeSessionFork';
import { CodexAppServerClient } from '@/codex/codexAppServerClient';
import { getCodexSessionIndexPath, getCodexSessionsRoot, listCodexSessionHistory } from '@/codex/utils/codexSessionHistory';
import { createHistorySearchService, type HistorySearchService } from '@/historySearch';
import { discoverAndClaimRelay, type RelaySwitchTracker } from './relaySelection';
import { ReleaseDrainNoticeSchema, type RelayAssignment, type ReleaseDrainNotice } from '@slopus/happy-wire';
import {
    CodexForkRewindPointNotFoundError,
    forkCodexBeforeUserMessage,
    forkCodexCompletedTurns,
    forkCodexThread,
    listCodexRewindPoints,
} from '@/codex/codexThreadFork';
import { RateLimitPublisher } from '@/rateLimits/rateLimitPublisher';
import { mergeRateLimitReports, type RateLimitReport } from '@/rateLimits/rateLimitWindows';

const guardOptions = { log: (message: string) => logger.debug(message) };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ServerToDaemonEvents {
    update: (data: Update) => void;
    ephemeral: (data: { type?: string; [key: string]: unknown }) => void;
    'rpc-request': (data: { method: string, params: string }, callback: (response: string) => void) => void;
    'rpc-registered': (data: { method: string }) => void;
    'rpc-unregistered': (data: { method: string }) => void;
    'rpc-error': (data: { type: string, error: string }) => void;
    auth: (data: { success: boolean, user: string }) => void;
    error: (data: { message: string }) => void;
    // Web terminal: user → daemon (relayed by server, scoped to owning account)
    'terminal-input': (data: { terminalId: string, data: string, enc?: boolean }) => void;
    'terminal-resize': (data: { terminalId: string, cols: number, rows: number }) => void;
    'terminal-close': (data: { terminalId: string }) => void;
    'session-archive': (data: { sessionId: string }) => void;
    'server-draining': (data: ReleaseDrainNotice) => void;
    /** B-635: the relay is retiring; `data` is a ServerMigrateNotice (validated by the daemon). */
    'server-migrate': (data: unknown) => void;
    /** B-718: the relay's promoted CLI changed — a hint to re-read /v1/version/cli early (update/policyAnnouncement.ts). */
    'cli-update-policy': (data: unknown) => void;
}

interface DaemonToServerEvents {
    'release-handover-result': (data: { result: 'success' | 'failed'; durationMs: number }) => void;
    // Web terminal: daemon → user (relayed by server). `seq` is the monotonic
    // output sequence number the client tracks as `lastSeq` for gap-based
    // reconnect (see open-terminal `fromSeq`).
    'terminal-output': (data: { terminalId: string, data: string, seq: number, enc?: boolean }) => void;
    'terminal-exit': (data: { terminalId: string, exitCode: number }) => void;
    // Realtime sidebar ordering: "these terminals just moved". EPHEMERAL — the
    // server relays it to this account's web clients (same room and same
    // handler as the byte stream above) and stores nothing; the durable list
    // still travels through daemonState.webTerminals. Deliberately NOT
    // encrypted: it carries only terminal ids, which already ride in the clear
    // in this very relay's envelope (terminal-output/-input), plus a clock
    // reading — the same plaintext-metadata posture as every other transient
    // signal on this server (activity / machine-activity / usage). An old
    // server has no handler for the event and drops it; an old web client has
    // no listener for it. Both degrade to the pre-feature behaviour.
    'terminal-activity': (data: { terminals: Array<{ id: string, activityAt: number }> }) => void;
    // Clipboard push: daemon → server → all of the user's web clients.
    // `payload` is the clipboard text, encrypted with the per-machine key when
    // `enc` is true (same primitive as the terminal byte stream).
    'file-preview-push': (data: { payload: string, enc?: boolean, terminalId: string, mode: 'file' | 'diff', intent?: 'download' }) => void;
    'clipboard-push': (data: { payload: string, enc?: boolean, terminalId?: string, historyPayload?: string, historyTruncated?: boolean, truncated?: boolean, totalBytes?: number }) => void;
    'machine-alive': (data: {
        machineId: string;
        time: number;
    }) => void;

    'machine-update-metadata': (data: {
        machineId: string;
        metadata: string; // Encrypted MachineMetadata
        expectedVersion: number
    }, cb: (answer: {
        // B-307: the server has always named account-resource refusals here
        // (`<resource>_rate_quota_exceeded`); this side just never declared it.
        result: 'error',
        error?: string
    } | {
        result: 'version-mismatch'
        version: number,
        metadata: string
    } | {
        result: 'success',
        version: number,
        metadata: string
    }) => void) => void;

    'machine-update-state': (data: {
        machineId: string;
        daemonState: string; // Encrypted DaemonState
        expectedVersion: number
    }, cb: (answer: {
        result: 'error',
        error?: string   // B-307, as above
    } | {
        result: 'version-mismatch'
        version: number,
        daemonState: string
    } | {
        result: 'success',
        version: number,
        daemonState: string
    }) => void) => void;

    'rpc-register': (data: { method: string }) => void;
    'rpc-unregister': (data: { method: string }) => void;
    'rpc-call': (data: { method: string, params: any }, callback: (response: {
        ok: boolean
        result?: any
        error?: string
    }) => void) => void;
}

type MachineRpcHandlers = {
    spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
    resumeSession?: (sessionId: string, options?: { model?: string; permissionMode?: string }) => Promise<SpawnSessionResult>;
    /** B-264: stop a live-but-broken wrapper and relaunch it on the current CLI. */
    restartSession?: (sessionId: string, options?: { model?: string; permissionMode?: string; ifIdle?: true; whenIdle?: true }) => Promise<SpawnSessionResult>;
    stopSession: (sessionId: string) => boolean;
    listTrackedSessionIds?: () => string[];
    requestShutdown: () => void;
}

function requireNonEmptyString(value: unknown, name: string): string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`${name} is required`);
    }
    return value;
}

async function withCodexAppServerClient<T>(handler: (client: CodexAppServerClient) => Promise<T>, receipt?: unknown): Promise<T> {
    // Inline clients have a 90 s relay deadline. New Web polls a 180 s receipt.
    const client = new CodexAppServerClient(undefined, Date.now() + (receipt ? 165_000 : 80_000));
    try {
        await client.connect();
        return await handler(client);
    } finally {
        await client.disconnect();
    }
}

/**
 * How often the keep-alive re-probes CLI availability / resume support.
 * The probe forks a shell per CLI on the daemon's main thread (see
 * startKeepAlive); a machine gains or loses `claude`/`codex`/`pi` on the
 * order of installs, not seconds, so 5 min keeps the machine card honest
 * while removing ~93% of the forks. The first keep-alive tick always probes
 * (lastCliProbeAt is initialised already-stale) so a reconnect re-advertises
 * promptly; subsequent ticks go 5 min between probes.
 */
export const CLI_AVAILABILITY_RECHECK_MS = 5 * 60 * 1000;

export class ApiMachineClient {
    private socket!: Socket<ServerToDaemonEvents, DaemonToServerEvents>;
    private relaySocket: Socket | null = null;
    private relayAssignment: RelayAssignment | null = null;
    private relaySwitchTracker: RelaySwitchTracker = null;
    private relayRefreshInFlight: Promise<void> | null = null;
    private keepAliveInterval: NodeJS.Timeout | null = null;
    private lastKnownCLIAvailability: CLIAvailability | null = null;
    private lastKnownResumeSupport: ResumeSupport | null = null;
    /** B-549: created on the first `history-search` call. */
    private historySearch: HistorySearchService | null = null;
    /** Wall-clock of the last CLI availability probe. Initialised as "already
     *  stale" so the FIRST keep-alive tick always probes and populates the
     *  machine metadata that a connecting/reconnecting web client reads. */
    private lastCliProbeAt = Date.now() - CLI_AVAILABILITY_RECHECK_MS;
    private cliRecheckInFlight: Promise<void> | null = null;
    /** B-956: injectable for tests; the real one probes the filesystem and the login shell. */
    resolveAgentBinsImpl: () => Promise<ResolvedAgentBins> = () => resolveAgentBins(defaultAgentBinContext(), defaultAgentBinProbes);
    /** Stable across socket reconnects; a new client/run invalidates old version checks. */
    private readonly agentVersionEpoch = Date.now();
    private cliUpdateState: CliUpdateState | null = null;
    private cliUpdatePushChain: Promise<void> = Promise.resolve();
    private claudeAuthState: ClaudeAuthState | null = null;
    /** B-850a: source of `daemonState.agentProfiles` (null = capability off). */
    private agentProfileService: AccountService | null = null;
    /** B-587: the machine's hibernation threshold, published as a capability. */
    private agentHibernationIdleMs: number | null = null;
    /** B-852: auto-restart setting + per-session status (null until the daemon installs it). */
    private autoRestart: { enabled: boolean; sessions: Record<string, AutoRestartSessionStatus> } | null = null;
    // B-894:「自动更新 agent」 switch + last automatic install per harness.
    private agentAutoUpdate: { enabled: boolean; status: Record<string, AgentAutoUpdateStatus> } | null = null;
    // B-1092:「CLI 自动更新」 switch (machine RPC `cli-auto-update-set`).
    private cliAutoUpdateEnabled: boolean | null = null;
    /** B-510: last normalized `webPanels` (null = never set → field not written). */
    private webPanels: WebPanel[] | null = null;
    private webPanelsSignatureSent: string | null = null;
    /** B-974c: set once the daemon wires the plugin runtime. */
    private pluginsAvailable = false;
    private pluginHooks: PluginNoticeHooks | null = null;
    private rateLimitPushChain: Promise<void> = Promise.resolve();
    private readonly rateLimitPublisher = new RateLimitPublisher({
        getCurrent: () => this.machine.daemonState?.rateLimits,
        write: (reports) => this.writeRateLimits(reports),
    });
    private rpcHandlerManager: RpcHandlerManager;
    private resumeSessionHandler: ((sessionId: string, options?: { model?: string; permissionMode?: string }) => Promise<SpawnSessionResult>) | null = null;
    private restartSessionHandler: ((sessionId: string, options?: { model?: string; permissionMode?: string; ifIdle?: true; whenIdle?: true }) => Promise<SpawnSessionResult>) | null = null;
    private stopSessionHandler: ((sessionId: string) => boolean) | null = null;
    private listTrackedSessionIds: (() => string[]) | null = null;
    private reconnectInterval: NodeJS.Timeout | null = null;
    private handoverInFlight: Promise<void> | null = null;
    // Terminals negotiated with `encStream` protect the live byte payload with
    // the per-machine key. This keeps it opaque to passive storage/forwarding
    // paths, but is not an operator trust boundary: the trusted relay can
    // recover account material or impersonate a Web client. (Declared before
    // webTerminal so the emit closure can read it.)
    private encTerminals = new Set<string>();
    /** B-327: an auto-update swaps the process that owns these terminals, so it
     *  waits until there are none. */
    hasLiveTerminals(): boolean {
        try { return this.webTerminal.buildTerminalList().length > 0; } catch { return true; }
    }

    private webTerminal = new WebTerminalManager((event, payload) => {
        if (event === 'terminal-output' || event === 'terminal-exit') {
            this.cliTerminals.forward(event, payload, (frame) => {
                if (this.socket?.connected) (this.socket as any).emit(event, frame);
            });
        }
        let out: any = payload;
        // Encrypt the live byte stream for negotiated terminals. Daemon crypto
        // is synchronous, so output ordering is preserved. `seq` (and any other
        // non-data field) rides along unencrypted via the spread — only the
        // opaque byte payload is protected.
        if (event === 'terminal-output' && this.encTerminals.has(payload.terminalId)) {
            out = { ...payload, data: this.encTerminalData(payload.data), enc: true };
        }
        // Activity frames are advisory ordering hints — drop them on the floor
        // while the socket is down instead of letting socket.io queue them in
        // its UNBOUNDED sendBuffer for replay on reconnect. Nothing is lost:
        // the reconnect re-ships the durable list, and startListTracking clears
        // the de-dup table so the next tick re-seeds every client. (`volatile`
        // is socket.io's own primitive for exactly this; the `connected` check
        // covers the window before the socket object exists at all.)
        if (event === 'terminal-activity') {
            const sockets = [this.socket as any, this.relaySocket as any].filter((s) => s?.connected);
            for (const s of sockets) (s.volatile ?? s).emit(event, out);
            return;
        }
        if ((this.socket as any)?.connected || !this.relaySocket?.connected) (this.socket as any)?.emit(event, out);
        if (this.relaySocket?.connected) this.relaySocket.emit(event, out);
    }, (n) => {
        // Web-terminal agent transitions (turn finished / waiting for input)
        // → account webhook, via the server's /v1/webhook/notify. This is the
        // bare-tmux counterpart of the session path's push-event: the tracker
        // inside WebTerminalManager already applied stability/cooldown/
        // eligibility gating, so every callback here is meant to be sent.
        // Fire-and-forget; the closure reads token/machine at call time.
        sendTerminalNotification({
            baseUrl: configuration.serverUrl,
            token: this.token,
            title: n.title,
            message: terminalNotifyMessage(n.event),
            link: terminalNotifyLink(this.machine.id, n.terminalId),
            event: n.event,
        });
    }, id => this.cliTerminals.detached(id));

    private readonly browsers: BrowserLeases;
    private readonly cliTerminals = new CliTerminalLeases(
        this.webTerminal,
        id => this.encTerminals.add(id),
        alias => {
            if (this.socket?.connected) this.socket.emit('terminal-exit', { terminalId: alias, exitCode: -1 });
        },
    );

    /**
     * The CLI availability last advertised in machine metadata (re-probed by
     * the keep-alive). Null until the first keep-alive tick; the daemon falls
     * back to its startup probe then.
     */
    getCLIAvailability(): CLIAvailability | null {
        return this.lastKnownCLIAvailability;
    }

    /**
     * Title a web terminal from inside it (`very-happy mcp` change_title →
     * daemon /terminal-title → here). Same tmux truthfulness as the
     * `set-terminal-title` RPC.
     */
    setTerminalTitle(terminalId: string, title: string, ifAbsent: boolean): boolean {
        return this.webTerminal.setTitle(terminalId, title, ifAbsent);
    }

    /** B-547: a status hook forwarded from a daemon-launched claude inside a
     *  web terminal (control server /terminal-agent-hook → here). */
    ingestTerminalAgentHook(body: unknown): void {
        this.webTerminal.ingestAgentHook(body);
    }

    /**
     * Push text to the clipboard of every web client the user has open
     * (terminal-path claude → `very-happy mcp` → daemon /clipboard → here).
     * Encrypted with the per-machine key; the server relays without reading.
     */
    pushClipboard(text: string, terminalId?: string): { delivered: boolean; truncated: boolean; totalBytes: number; error?: string } {
        const prepared = prepareClipboardText(text);
        const history = prepareClipboardHistoryText(text);
        if (!this.socket?.connected) {
            return { delivered: false, truncated: prepared.truncated, totalBytes: prepared.totalBytes, error: 'daemon is not connected to the server' };
        }
        this.socket.emit('clipboard-push', {
            ...(terminalId ? { terminalId } : {}),
            payload: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, prepared.text)),
            enc: true,
            historyPayload: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, history.text)),
            historyTruncated: history.truncated,
            truncated: prepared.truncated,
            totalBytes: prepared.totalBytes
        });
        return { delivered: true, truncated: prepared.truncated, totalBytes: prepared.totalBytes };
    }

    /** Queue a terminal preview with the machine key. Delivery does not prove a browser opened it. */
    pushFilePreview(terminalId: string, path: string, mode: 'file' | 'diff' = 'file', intent?: 'download'): { delivered: boolean; error?: string } {
        if (!this.socket?.connected) return { delivered: false, error: 'daemon is not connected to the server' };
        this.socket.emit('file-preview-push', {
            terminalId,
            payload: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, path)),
            enc: true,
            mode,
            ...(intent ? { intent } : {}),
        });
        return { delivered: true };
    }

    /** Encrypt one base64 terminal payload with the per-machine key (same scheme
     *  as the live output stream) → base64 ciphertext. Used for both live output
     *  and the open-terminal snapshot/replay payloads. */
    private encTerminalData(dataBase64: string): string {
        return encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, dataBase64));
    }

    constructor(
        private token: string,
        private machine: Machine
    ) {
        this.browsers = new BrowserLeases(undefined, configuration.happyHomeDir
            ? new BrowserPairStore(configuration.happyHomeDir, configuration.serverUrl, machine.id) : undefined);
        // Initialize RPC handler manager
        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.machine.id,
            encryptionKey: this.machine.encryptionKey,
            encryptionVariant: this.machine.encryptionVariant,
            logger: (msg, data) => logger.debug(msg, data)
        });

        registerCommonHandlers(this.rpcHandlerManager, process.cwd());
        // Machine-wide file browser (fs-list / fs-read) — lets the web browse
        // directories and read file contents on this machine (terminal cwd,
        // session path, anywhere). See modules/fs/fsRpc.ts for scope notes.
        registerFsHandlers(this.rpcHandlerManager);
        // B-007: external todo provider (todo-list / todo-complete / todo-create).
        // Disabled unless the machine's own settings name a provider command —
        // see modules/todo/todoRpc.ts for why that config is machine-local only.
        registerTodoHandlers(this.rpcHandlerManager);
        // B-585/B-586: worktree create / setup trust / removal (worktree/worktreeRpc.ts).
        // (Guarded: a daemon always has a home; partial test doubles of `configuration` may not.)
        if (typeof configuration.happyHomeDir === 'string') {
            registerWorktreeHandlers(this.rpcHandlerManager, configureWorktreeService({ home: configuration.happyHomeDir, machineId: this.machine.id, log: (msg, err) => logger.debug(msg, err) }));
        }
        // B-150: route the auto-restore summary to the account notification.
        this.wireAutoRestoreReport();
    }

    setCliUpdateRequestHandler(handler: (version: unknown) => Promise<{ accepted: true } | { error: string }>): void {
        this.rpcHandlerManager.registerHandler('cli-update-request', (params: unknown) =>
            handler(params && typeof params === 'object' ? (params as { version?: unknown }).version : undefined));
    }

    /** B-719: `harness-install` — the owner asked this machine to install one harness id. */
    setHarnessInstallHandler(handler: (params: unknown) => Promise<unknown>): void {
        this.rpcHandlerManager.registerHandler('harness-install', (params: unknown) => handler(params));
    }

    private orgRoomDispatchHandler: (() => void) | null = null;
    private orgRoomDispatchCancelHandler: ((dispatchId: string) => void) | null = null;

    setOrgRoomDispatchHandler(handler: () => void): void {
        this.orgRoomDispatchHandler = handler;
    }

    setOrgRoomDispatchCancelHandler(handler: (dispatchId: string) => void): void {
        this.orgRoomDispatchCancelHandler = handler;
    }

    /** B-877 「退出团队模式」 for a team lead session on this machine (Web session ⋯ / team menu). */
    setTeamExitHandler(handler: (sessionId: string) => Promise<unknown>): void {
        this.rpcHandlerManager.registerHandler('team-exit-session', async (params: any) => {
            const sessionId = params?.sessionId;
            if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Session ID is required');
            return handler(sessionId);
        });
    }

    setCliUpdateRetryHandler(handler: (version: unknown) => Promise<{ accepted: true } | { error: string }>): void {
        this.rpcHandlerManager.registerHandler('cli-update-retry', (params: unknown) =>
            handler(params && typeof params === 'object' ? (params as { version?: unknown }).version : undefined));
    }

    /** Cache the latest relay policy locally and publish it now or on the next
     * socket connect. This makes startup/offline races harmless. */
    setCliUpdateState(state: CliUpdateState | null): void {
        this.cliUpdateState = state;
        if (!this.socket?.connected) return;
        this.cliUpdatePushChain = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => withCurrentCliUpdateState(current, this.cliUpdateState)))
            .catch((error) => logger.debug('[API MACHINE] Failed to publish CLI update policy:', error));
    }

    /** B-555: a wrapper's rate-limit observation; written throttled by the publisher. */
    reportRateLimits(report: RateLimitReport): void {
        this.rateLimitPublisher.report(report);
    }

    private writeRateLimits(reports: RateLimitReport[]): Promise<boolean> {
        if (!this.socket?.connected) return Promise.resolve(false);
        // Own chain on purpose: a stuck rate-limit write must never delay the
        // claudeAuth / cliUpdate publishes. Concurrent writers are safe — the
        // CAS in updateDaemonState re-runs each handler on version mismatch.
        const attempt = this.rateLimitPushChain
            .then(() => this.updateDaemonState((current) => {
                const merged = mergeRateLimitReports(current?.rateLimits, reports, Date.now());
                return {
                    ...(current ?? {}),
                    status: current?.status ?? 'running',
                    ...(merged ? { rateLimits: merged } : {}),
                };
            }))
            .then(() => true)
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish rate limits:', error); return false; });
        this.rateLimitPushChain = attempt.then(() => undefined);
        return attempt;
    }

    /**
     * B-276: publish the daemon-context Claude auth preflight into daemonState
     * (same serialized push chain as the CLI update policy). Resolves true when
     * the server acknowledged the write with our value in it, false otherwise
     * (rate-limit `result:'error'` is swallowed by updateDaemonState, so the
     * caller checks the echoed state and re-sends on the next probe).
     */
    setClaudeAuthState(state: ClaudeAuthState): Promise<boolean> {
        this.claudeAuthState = state;
        if (!this.socket?.connected) return Promise.resolve(false);
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                claudeAuth: state,
            })))
            .then(() => this.machine.daemonState?.claudeAuth?.checkedAt === state.checkedAt
                && this.machine.daemonState?.claudeAuth?.daemonPid === state.daemonPid)
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish Claude auth state:', error); return false; });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    /**
     * B-587: `agent-hibernation-set {idleMs}` (0 = off) and the
     * `daemonState.agentHibernation` capability. Call before connect().
     */
    setAgentHibernationHandlers(initialIdleMs: number, set: (idleMs: number) => Promise<number>): void {
        this.agentHibernationIdleMs = initialIdleMs;
        this.rpcHandlerManager.registerHandler('agent-hibernation-set', async (params: any) => {
            const raw = params?.idleMs;
            if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return { error: 'invalid-idle-ms' };
            const idleMs = await set(raw);
            this.agentHibernationIdleMs = idleMs;
            await this.publishAgentHibernation();
            return { agentHibernation: { idleMs } };
        });
    }

    /**
     * B-510: mirror the local `webPanels` declaration into daemonState. Every
     * daemonState write is a CAS + DB write + broadcast, so an unchanged list
     * (same signature as the last one sent) writes nothing.
     */
    setWebPanels(panels: WebPanel[]): Promise<void> {
        this.webPanels = panels;
        const signature = webPanelsSignature(panels);
        if (signature === this.webPanelsSignatureSent || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                webPanels: { panels, updatedAt: Date.now() },
            })))
            .then(() => { this.webPanelsSignatureSent = signature; })
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish web panels:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    private publishAgentHibernation(): Promise<void> {
        const idleMs = this.agentHibernationIdleMs;
        if (idleMs === null || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                agentHibernation: { idleMs, rpcAvailable: true, detectedAt: Date.now() },
            })))
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish agent hibernation:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    /**
     * B-852: the machine page's「会话自动更新」switch (`auto-restart-set`) and
     * the `daemonState.autoRestart` capability + per-session status. Call
     * before connect().
     */
    setAutoRestartHandlers(initialEnabled: boolean, set: (enabled: boolean) => Promise<boolean>): void {
        this.autoRestart = { enabled: initialEnabled, sessions: this.autoRestart?.sessions ?? {} };
        this.rpcHandlerManager.registerHandler('auto-restart-set', async (params: any) => {
            if (typeof params?.enabled !== 'boolean') return { error: 'invalid-enabled' };
            const enabled = await set(params.enabled);
            this.autoRestart = { enabled, sessions: enabled ? (this.autoRestart?.sessions ?? {}) : {} };
            await this.publishAutoRestart();
            return { autoRestart: { enabled } };
        });
    }

    /** B-852: the scheduler's per-session status changed (already signature-deduped). */
    setAutoRestartSessions(sessions: Record<string, AutoRestartSessionStatus>): Promise<void> {
        if (!this.autoRestart) return Promise.resolve();
        this.autoRestart = { ...this.autoRestart, sessions };
        return this.publishAutoRestart();
    }

    private autoRestartState(now: number) {
        const state = this.autoRestart!;
        // B-894 `idleGuard`: restart-session honours `ifIdle` (old daemons ignore it, so the Web asks only when this is set).
        // B-911 `idleRestart`: restart-session honours `whenIdle` (an old daemon would restart at once, so the Web asks only when set).
        return { enabled: state.enabled, rpcAvailable: true, detectedAt: now, idleGuard: true, idleRestart: true, sessions: state.sessions };
    }

    /**
     * B-894: the machine page's「自动更新 agent」switch (`agent-auto-update-set`)
     * and `daemonState.agentAutoUpdate` (capability + setting + last outcome).
     * Call before connect().
     */
    setAgentAutoUpdateHandlers(initialEnabled: boolean, set: (enabled: boolean) => Promise<boolean>): void {
        this.agentAutoUpdate = { enabled: initialEnabled, status: this.agentAutoUpdate?.status ?? {} };
        this.rpcHandlerManager.registerHandler('agent-auto-update-set', async (params: any) => {
            if (typeof params?.enabled !== 'boolean') return { error: 'invalid-enabled' };
            const enabled = await set(params.enabled);
            this.agentAutoUpdate = { ...this.agentAutoUpdate!, enabled };
            await this.publishAgentAutoUpdate();
            return { agentAutoUpdate: { enabled } };
        });
    }

    setAgentAutoUpdateStatus(status: Record<string, AgentAutoUpdateStatus>): Promise<void> {
        if (!this.agentAutoUpdate) return Promise.resolve();
        this.agentAutoUpdate = { ...this.agentAutoUpdate, status };
        return this.publishAgentAutoUpdate();
    }

    /**
     * B-1092: the machine page's「CLI 自动更新」switch (`cli-auto-update-set`)
     * and `daemonState.cliAutoUpdate` capability + setting. Call before connect().
     */
    setCliAutoUpdateHandlers(initialEnabled: boolean, set: (enabled: boolean) => Promise<boolean>): void {
        this.cliAutoUpdateEnabled = initialEnabled;
        this.rpcHandlerManager.registerHandler('cli-auto-update-set', async (params: any) => {
            if (typeof params?.enabled !== 'boolean') return { error: 'invalid-enabled' };
            const enabled = await set(params.enabled);
            this.cliAutoUpdateEnabled = enabled;
            await this.publishCliAutoUpdate();
            return { cliAutoUpdate: { enabled } };
        });
    }

    /** B-1092: mirror a local `very-happy settings set cliAutoUpdate` write into daemonState. */
    setCliAutoUpdateEnabled(enabled: boolean): Promise<void> {
        if (this.cliAutoUpdateEnabled === null) return Promise.resolve();
        this.cliAutoUpdateEnabled = enabled;
        return this.publishCliAutoUpdate();
    }

    private cliAutoUpdateControlState(now: number) {
        return { enabled: this.cliAutoUpdateEnabled!, rpcAvailable: true, detectedAt: now };
    }

    private publishCliAutoUpdate(): Promise<void> {
        if (this.cliAutoUpdateEnabled === null || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                cliAutoUpdate: this.cliAutoUpdateControlState(Date.now()),
            })))
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish CLI auto-update setting:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    private agentAutoUpdateState(now: number) {
        const state = this.agentAutoUpdate!;
        return { enabled: state.enabled, rpcAvailable: true, detectedAt: now, status: state.status };
    }

    private publishAgentAutoUpdate(): Promise<void> {
        if (!this.agentAutoUpdate || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                agentAutoUpdate: this.agentAutoUpdateState(Date.now()),
            })))
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish agent auto-update:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    private publishAutoRestart(): Promise<void> {
        if (!this.autoRestart || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                autoRestart: this.autoRestartState(Date.now()),
            })))
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish auto-restart:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    /** B-276 machine RPCs. Responses always carry `claudeAuth` so the web can refresh in place. */
    setClaudeAuthHandlers(handlers: {
        probe: () => Promise<ClaudeAuthState>;
        repair: (action: string) => Promise<{ ok: true; claudeAuth: ClaudeAuthState } | { error: string; claudeAuth: ClaudeAuthState | null }>;
        setStore: (store: 'auto' | 'file') => Promise<ClaudeAuthState>;
    }): void {
        this.rpcHandlerManager.registerHandler('claude-auth-probe', async () => {
            const claudeAuth = await handlers.probe();
            return { claudeAuth };
        });
        this.rpcHandlerManager.registerHandler('claude-auth-repair', async (params: any) => {
            const action = typeof params?.action === 'string' ? params.action : '';
            return handlers.repair(action);
        });
        this.rpcHandlerManager.registerHandler('claude-auth-set-store', async (params: any) => {
            const store = params?.store === 'file' ? 'file' : params?.store === 'auto' ? 'auto' : null;
            if (!store) return { error: 'invalid-store', claudeAuth: this.claudeAuthState };
            const claudeAuth = await handlers.setStore(store);
            return { claudeAuth };
        });
    }

    /**
     * B-850a: `agent-profile-*` RPCs + `daemonState.agentProfiles` (spec
     * 2026-11-session-accounts). Call before connect(): the connect snapshot
     * carries the list, so its presence with `daemonPid === pid` IS the
     * capability.
     */
    setAgentProfileService(service: AccountService): void {
        this.agentProfileService = service;
        registerAgentProfileHandlers(this.rpcHandlerManager, service);
    }

    /** B-850a: republish the account list (after an RPC / CLI edit / expiry tick). */
    publishAgentProfiles(): Promise<void> {
        const service = this.agentProfileService;
        if (!service || !this.socket?.connected) return Promise.resolve();
        const attempt = this.cliUpdatePushChain
            .then(() => this.updateDaemonState((current) => ({
                ...(current ?? {}),
                status: current?.status ?? 'running',
                agentProfiles: service.state(),
            })))
            .catch((error) => { logger.debug('[API MACHINE] Failed to publish agent profiles:', error); });
        this.cliUpdatePushChain = attempt.then(() => undefined);
        return attempt;
    }

    /** B-688 machine RPCs `model-config-*` (modules/modelConfig/modelConfigRpc.ts). */
    setModelConfigService(service: ModelConfigService): void {
        registerModelConfigHandlers(this.rpcHandlerManager, service);
    }

    /**
     * B-506: the five `sessions.*` methods a CLI on ANOTHER machine of this
     * account calls to read / message sessions this daemon spawned. Plaintext
     * on purpose (no shared key with the caller); see
     * `api/rpc/RpcHandlerManager.ts` `registerPlainHandler`.
     */
    /**
     * B-974c: the panel RPCs (machine-key encrypted, scoped `${machineId}:plugin-http…`),
     * the machine-room notices `plugin-events-due` / `plugin-install-changed`
     * (r4 §5.10), and the capability flag the web reads.
     */
    setPluginHandlers(handlers: Record<string, (params: unknown) => Promise<unknown>>, hooks: PluginNoticeHooks): void {
        for (const [method, handler] of Object.entries(handlers)) this.rpcHandlerManager.registerHandler(method, handler);
        this.pluginsAvailable = true;
        this.pluginHooks = hooks;
        if (this.socket?.connected) hooks.onConnected();
    }

    private bindPluginNotices(socket: Socket<ServerToDaemonEvents, DaemonToServerEvents>): void {
        const s = socket as unknown as { on(event: string, fn: (payload: unknown) => void): void };
        s.on(PLUGIN_SOCKET_EVENTS.eventsDue, (payload) => {
            const notice = PluginEventsDueSchema.safeParse(payload);
            if (notice.success) this.pluginHooks?.onEventsDue(notice.data.installId);
        });
        s.on(PLUGIN_SOCKET_EVENTS.installChanged, (payload) => {
            const notice = PluginInstallChangedNoticeSchema.safeParse(payload);
            if (notice.success) this.pluginHooks?.onInstallChanged(notice.data.installId);
        });
    }

    /**
     * B-974c: one plugin operation over the authenticated machine socket
     * (`plugin-op`). The server checks install ↔ machine, state and grants.
     * Not connected, or no ack within 10 s (an older server ignores the
     * event), counts as offline.
     */
    async pluginOp(installId: string | null, op: string, payload: Record<string, unknown>, requestId: string): Promise<PluginServerOpResult> {
        const socket = this.socket as any;
        if (!socket?.connected) return { kind: 'offline' };
        try {
            const answer = await socket.timeout(PLUGIN_OP_TIMEOUT_MS).emitWithAck(PLUGIN_SOCKET_EVENTS.op, { installId, op, payload, requestId });
            return parsePluginOpAnswer(answer);
        } catch {
            return { kind: 'offline' };
        }
    }

    setRemoteSessionOpsHandlers(handlers: Record<string, (params: unknown) => Promise<unknown>>) {
        for (const [method, handler] of Object.entries(handlers)) {
            this.rpcHandlerManager.registerPlainHandler(method, handler);
        }
    }

    setRPCHandlers({
        spawnSession,
        resumeSession,
        restartSession,
        stopSession,
        listTrackedSessionIds,
        requestShutdown
    }: MachineRpcHandlers) {
        this.resumeSessionHandler = resumeSession ?? null;
        this.restartSessionHandler = restartSession ?? null;
        this.stopSessionHandler = stopSession;
        this.listTrackedSessionIds = listTrackedSessionIds ?? null;

        // Register spawn session handler
        this.rpcHandlerManager.registerHandler('spawn-happy-session', async (params: any) => {
            const { agentProfileId } = params || {};
            const { directory, sessionId, machineId, approvedNewDirectoryCreation, agent, environmentVariables, token, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, forkedFromMessageId, importedFromClaudeSessionId, variant, forceNew, permissionMode, model } = params || {};
            logger.debug('[API MACHINE] Spawning session:', summarizeSpawnSessionForLog(params));

            // The assistant variant supplies its own directory (assistant home)
            // daemon-side; every other spawn requires one.
            if (!directory && variant !== 'assistant') {
                throw new Error('Directory is required');
            }

            const result = await spawnSession({ directory: directory || '', sessionId, machineId, approvedNewDirectoryCreation, agent, environmentVariables, token, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, forkedFromMessageId, importedFromClaudeSessionId: typeof importedFromClaudeSessionId === 'string' ? importedFromClaudeSessionId : undefined, variant: variant === 'assistant' ? 'assistant' : undefined, ...(params?.mainAgent === true ? { mainAgent: true, mainAgentMoveVersion: Number.isSafeInteger(params.mainAgentMoveVersion) ? params.mainAgentMoveVersion : undefined } : {}), forceNew: forceNew === true, model: typeof model === 'string' ? model : undefined, permissionMode: typeof permissionMode === 'string' ? permissionMode : undefined, ...(agentProfileId === null || typeof agentProfileId === 'string' ? { agentProfileId } : {}) });

            switch (result.type) {
                case 'success':
                    logger.debug(`[API MACHINE] Spawned session ${result.sessionId}`);
                    return { type: 'success', sessionId: result.sessionId };

                case 'requestToApproveDirectoryCreation':
                    logger.debug(`[API MACHINE] Requesting directory creation approval for: ${result.directory}`);
                    return { type: 'requestToApproveDirectoryCreation', directory: result.directory };

                case 'error':
                    throw new Error(result.errorMessage);
            }
        });

        // B-290: import a Claude Code conversation in ONE round trip — fork the
        // transcript, then spawn a Happy session that resumes the copy. Atomic
        // on purpose: a client-side fork+spawn pair leaves an orphan copy
        // behind whenever the spawn fails (missing cwd, machine dropped), and
        // that orphan then shows up in the import list as a second original,
        // once per retry. Every non-success path deletes the copy, including
        // `requestToApproveDirectoryCreation` — the web re-calls with
        // `approvedNewDirectoryCreation` and a fresh fork is made then.
        this.rpcHandlerManager.registerHandler('claude-import-session', async (params: any) => {
            const { directory, claudeSessionId, approvedNewDirectoryCreation, permissionMode, title } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            const projectDir = getProjectPath(directory);
            let newClaudeSessionId: string;
            try {
                newClaudeSessionId = await claudeForkSession(projectDir, claudeSessionId);
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                throw error;
            }
            let result: SpawnSessionResult;
            try {
                result = await spawnSession({
                    directory,
                    machineId: this.machine.id,
                    approvedNewDirectoryCreation: approvedNewDirectoryCreation === true,
                    agent: 'claude',
                    resumeClaudeSessionId: newClaudeSessionId,
                    importedFromClaudeSessionId: claudeSessionId,
                    permissionMode: typeof permissionMode === 'string' ? permissionMode : undefined,
                    // B-294: the imported session carries the source title from the
                    // start. The CLI's own title generator only fires on a new user
                    // message and skips a session that already has a summary, so an
                    // import without this stays "New chat" forever.
                    importTitle: typeof title === 'string' ? title : undefined,
                });
            } catch (error) {
                await discardForkedSession(projectDir, newClaudeSessionId);
                throw error;
            }
            if (result.type !== 'success') {
                await discardForkedSession(projectDir, newClaudeSessionId);
                return result;
            }
            logger.debug(`[API MACHINE] Imported Claude conversation ${claudeSessionId} as session ${result.sessionId}`);
            return { type: 'success', sessionId: result.sessionId, newClaudeSessionId };
        });

        this.syncResumeSessionRpcRegistration();
        this.syncRestartSessionRpcRegistration();

        // Only the wrapper has the ephemeral lease. Local Chrome approval is still required.
        this.rpcHandlerManager.registerHandler(BROWSER_PAIR, (req) => this.browsers.pair(req));
        this.rpcHandlerManager.registerPlainHandler(BROWSER_LEASE, (req) => this.browsers.handle(req));

        // Register web-terminal open handler. Account scoping is already
        // enforced by the server (RPC rooms are per-account), so only this
        // machine's owner can reach it.
        //
        // The daemon owns the screen: `open` (re)subscribes and returns either a
        // full `snapshot` of the authoritative headless screen, or a seq-based
        // `replay` of just the chunks the client missed (when it passes
        // `fromSeq` and the ring still covers the gap). `seq` is the client's new
        // output baseline. Under negotiated stream encryption we encrypt the
        // snapshot/replay payload the same way live output is encrypted, so the
        // relay never sees restored screen bytes.
        this.rpcHandlerManager.registerPlainHandler(CLI_TERMINAL_METHOD, (req) => this.cliTerminals.handle(req));
        this.rpcHandlerManager.registerHandler('open-terminal', async (params: any) => {
            // `startupCommand` runs ONLY when this open genuinely creates the
            // tmux session (never on re-attach) — see WebTerminalManager.open.
            // Old clients simply don't send it → nothing runs.
            // `resub` (viewer catch-up: don't count a new subscriber) and
            // `attachOnly` (never create the session — a deleted terminal must
            // not be resurrected; open throws 'terminal-gone' instead, which
            // reaches the client as the RPC error) pass through the same way.
            // `streamMode:'lines'` (B-121) is the client's capability
            // declaration; a client that doesn't send it gets the v1 response
            // shape verbatim (its `applyOpenResult` throws on anything else and
            // the terminal would stay "connecting" forever).
            const { terminalId, cols, rows, cwd, fromSeq, encStream, startupCommand, resub, attachOnly, streamMode, attachTmux, projectId, viewOnly, shareGrantId } = params || {};
            // B-273: `attachTmux {id,name}` — validated (and possibly refused
            // with 'tmux-session-gone') inside open() BEFORE anything is created.
            const attach = attachTmux && typeof attachTmux === 'object' && typeof attachTmux.id === 'string' && typeof attachTmux.name === 'string'
                ? { id: attachTmux.id, name: attachTmux.name }
                : undefined;
            const result = await this.webTerminal.open({
                terminalId, cols, rows, cwd, fromSeq, startupCommand, resub, attachOnly,
                streamMode: streamMode === 'lines' ? 'lines' : undefined,
                ...(attach ? { attachTmux: attach } : {}),
                // B-868: create-only; validated inside open().
                ...(typeof projectId === 'string' ? { projectId } : {}),
                // B-878: share viewer — attach without resizing the pane.
                ...(viewOnly === true ? { viewOnly: true } : {}),
                ...(typeof shareGrantId === 'string' && shareGrantId.length <= 128 ? { shareGrantId } : {}),
            });
            // Negotiated stream encryption: only enable for clients that ask
            // (so an old client still works in plaintext). Echo it back so the
            // client knows whether to encrypt its input / decrypt output.
            if (encStream) {
                this.encTerminals.add(result.terminalId);
                if (result.mode === 'snapshot') {
                    result.data = this.encTerminalData(result.data);
                } else {
                    result.chunks = result.chunks.map((c: { seq: number; data: string }) => ({ seq: c.seq, data: this.encTerminalData(c.data) }));
                }
            }
            return { type: 'success', ...result, encStream: !!encStream };
        });

        // B-121: one page of a terminal's deep history snapshot. Separate from
        // the live stream in every way — no seq, no ring, no headless — so a
        // slow history pull can never delay or reorder live output. The page
        // payload is encrypted exactly like the live stream for terminals that
        // negotiated encStream (the web decrypts it the same way).
        this.rpcHandlerManager.registerHandler('terminal-history', async (params: any) => {
            const { terminalId, snapshotId, page } = params || {};
            if (typeof terminalId !== 'string' || typeof snapshotId !== 'string' || typeof page !== 'number') {
                throw new Error('terminalId, snapshotId and page are required');
            }
            const result = this.webTerminal.getHistoryPage(terminalId, snapshotId, page);
            if ('expired' in result) {
                // Contract string: the web keeps its shallow screen and retries
                // the open once, rather than hanging on a half-built rebuild.
                throw new Error('snapshot-expired');
            }
            const data = this.encTerminals.has(terminalId) ? this.encTerminalData(result.data) : result.data;
            return { type: 'success', page: result.page, totalPages: result.totalPages, data };
        });

        // B-121: paste text into a terminal through tmux's paste buffer. The
        // web can no longer do this locally in lines mode: `term.paste()` wraps
        // in bracketed-paste markers only if the BROWSER's xterm has 2004 on,
        // which says nothing about the real pane — tmux's `paste-buffer -p`
        // asks the pane. Multi-line text executing line by line was the bug.
        this.rpcHandlerManager.registerHandler('terminal-paste', async (params: any) => {
            const { terminalId, text } = params || {};
            if (typeof terminalId !== 'string' || typeof text !== 'string') {
                throw new Error('terminalId and text are required');
            }
            await this.webTerminal.paste(terminalId, text);
            return { type: 'success' };
        });

        // B-107: paste one line of user input into the terminal that hosts an
        // ACTIVE mirrored claude (the structured view's input bar). Bracketed
        // paste via tmux buffers (B-013 precedent — opaque bytes, never
        // synthesized keystrokes), Enter only when submit. HARD daemon-side
        // guard: after claude exits the same bytes would run in a bare shell,
        // so a stale web page must be refused, not trusted.
        this.rpcHandlerManager.registerHandler('mirror-terminal-send', async (params: any) => {
            const parsed = parseMirrorSendParams(params, isValidTerminalId);
            if ('error' in parsed) {
                throw new Error(parsed.error);
            }
            if (!this.mirrorInputAllowed?.(parsed.terminalId)) {
                throw new Error('mirror-not-active');
            }
            const result = sendToVhTerminal(parsed.terminalId, parsed.text, parsed.submit);
            if (!result.ok) {
                throw new Error(result.error ?? 'send failed');
            }
            return { type: 'success' };
        });

        // Scroll a terminal's tmux history (wheel/touch scrollback). The
        // attach-client pty keeps the outer terminal in the alternate screen,
        // so the web xterm has no scrollback of its own — the web intercepts
        // wheel events and drives tmux copy-mode through this RPC instead.
        // lines > 0 scrolls up (into history), < 0 scrolls down.
        this.rpcHandlerManager.registerHandler('terminal-scroll', async (params: any) => {
            const { terminalId, lines } = params || {};
            if (typeof terminalId === 'string' && typeof lines === 'number') {
                this.webTerminal.scroll(terminalId, lines);
            }
            return { type: 'success' };
        });

        // Permanently destroy a terminal's tmux session (sidebar delete).
        this.rpcHandlerManager.registerHandler('kill-terminal', async (params: any) => {
            // B-282: `alsoAttached` kills the user tmux session the terminal
            // was attached to as well — sent only by webs that saw the
            // tmuxSessions.killAttached capability; old daemons ignore it.
            const { terminalId, alsoAttached } = params || {};
            if (typeof terminalId !== 'string' || !terminalId) {
                return { type: 'error', errorMessage: 'Terminal ID is required' };
            }
            if (!this.webTerminal.killSession(terminalId, { alsoAttached: alsoAttached === true })) {
                return { type: 'error', errorMessage: 'tmux session is still running' };
            }
            this.encTerminals.delete(terminalId);
            return { type: 'success' };
        });

        // B-265: bring a closed terminal back (same id/cwd/title/tags, claude
        // resumed when the record knows the conversation). Old webs never call
        // it; new webs gate on daemonState.terminalRestore before calling.
        this.rpcHandlerManager.registerHandler('restore-terminal', async (params: any) => {
            const { terminalId } = params || {};
            const result = this.webTerminal.restoreClosedTerminal(terminalId);
            if (result.type === 'error') {
                return { type: 'error', reason: result.reason, errorMessage: `restore-terminal: ${result.reason}` };
            }
            return { type: 'success', terminalId: result.terminalId };
        });

        // List this machine's live tmux terminals. LEGACY polling path: new
        // clients consume daemonState.webTerminals pushes instead; this RPC
        // stays for old clients and returns the SAME list the push carries.
        this.rpcHandlerManager.registerHandler('list-terminals', async () => {
            return { type: 'success', terminals: this.webTerminal.buildTerminalList() };
        });

        // B-273: the user's OWN tmux sessions (never vh-*), for the web's
        // "attach an existing tmux session" option. Old webs never call it;
        // new webs gate on daemonState.tmuxSessions.
        this.rpcHandlerManager.registerHandler('list-tmux-sessions', async () => {
            return { type: 'success', sessions: this.webTerminal.listUserTmuxSessions() };
        });

        // Persist a terminal's title on the machine so every device sees it.
        // The tmux result is transmitted honestly: the web treats this RPC's
        // success as the machine's ack (clearing its `pendingTitle` retry
        // state), so an unconditional success on a failed set-option would
        // strand a rename that never landed.
        this.rpcHandlerManager.registerHandler('set-terminal-title', async (params: any) => {
            const { terminalId, title, ifAbsent } = params || {};
            if (!terminalId || typeof title !== 'string') {
                throw new Error('terminalId and title are required');
            }
            if (!this.webTerminal.setTitle(terminalId, title, !!ifAbsent)) {
                throw new Error('Failed to set terminal title (tmux unavailable or session gone)');
            }
            return { type: 'success' };
        });

        this.rpcHandlerManager.registerHandler('set-terminal-tags', async (params: any) => {
            const { terminalId, tags } = params || {};
            if (!terminalId || !Array.isArray(tags)) {
                throw new Error('terminalId and tags are required');
            }
            if (!this.webTerminal.setTags(terminalId, tags)) {
                throw new Error('Failed to set terminal tags (invalid tags, tmux unavailable, or session gone)');
            }
            return { type: 'success' };
        });

        // B-868: put a terminal in a Very Happy project (projectId) or take it
        // out (null). Gated web-side by `daemonState.terminalProjects`.
        this.rpcHandlerManager.registerHandler('set-terminal-project', async (params: any) => {
            const { terminalId, projectId } = params || {};
            if (typeof terminalId !== 'string' || !terminalId || projectId === undefined) {
                throw new Error('terminalId and projectId are required');
            }
            if (!this.webTerminal.setProject(terminalId, projectId)) {
                throw new Error('Failed to set terminal project (invalid id, tmux unavailable, or session gone)');
            }
            return { type: 'success' };
        });

        // Register stop session handler
        this.rpcHandlerManager.registerHandler('stop-session', (params: any) => {
            const { sessionId } = params || {};

            if (!sessionId) {
                throw new Error('Session ID is required');
            }

            const success = stopSession(sessionId);
            if (!success) {
                throw new Error('Session not found or failed to stop');
            }

            logger.debug(`[API MACHINE] Stopped session ${sessionId}`);
            return { message: 'Session stopped' };
        });

        // Register Claude session fork handlers (used by app-side fork /
        // duplicate flows). These take the source session's working
        // directory and underlying Claude UUID, copy the on-disk JSONL
        // — optionally truncated at a chosen message — and return the new
        // Claude UUID. The caller then spawns a fresh Happy session with
        // `resumeClaudeSessionId` set so `claude --resume <newUuid>`
        // continues the conversation.
        // A separate method prevents an old daemon silently ignoring the cut.
        this.rpcHandlerManager.registerHandler('agy-rewind-before-message', async (params: any) => {
            const sessionId = requireNonEmptyString(params?.sessionId, 'sessionId');
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const nativeId = requireNonEmptyString(params?.agySessionId, 'agySessionId');
            const seq = Number(params?.beforeSeq);
            const { prepareAcpBranch } = await import('@/agent/acp/branch');
            return prepareAcpBranch(sessionId, 'agy', directory, {
                seq, nativeId, ...(params.localId ? { localId: requireNonEmptyString(params.localId, 'localId') } : {}),
            });
        });

        this.rpcHandlerManager.registerHandler('prepare-acp-branch', async (params: any) => {
            const sessionId = requireNonEmptyString(params?.sessionId, 'sessionId');
            const directory = requireNonEmptyString(params?.directory, 'directory');
            if (params?.engine !== 'agy' && params?.engine !== 'dsh') throw new Error('Unsupported branch agent');
            const { prepareAcpBranch } = await import('@/agent/acp/branch');
            return prepareAcpBranch(sessionId, params.engine, directory);
        });

        const registerCopy = registerForkCopies(this.rpcHandlerManager, 'claude');
        const registerCodexCopy = registerForkCopies(this.rpcHandlerManager, 'codex');
        registerCopy('claude-fork-session', async (params: any) => {
            const { directory, claudeSessionId } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            try {
                const newClaudeSessionId = await claudeForkSession(getProjectPath(directory), claudeSessionId);
                return { type: 'success', newClaudeSessionId };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                throw error;
            }
        });

        // List user-text rewind points directly from the on-disk JSONL.
        // The server-side session log misses claudeUuid for messages typed
        // live in the app (legacy `sentFrom: 'web'` path); disk is the
        // source of truth and carries the right uuids for every message.
        this.rpcHandlerManager.registerHandler('claude-list-rewind-points', async (params: any) => {
            const { directory, claudeSessionId } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            try {
                const points = await listClaudeRewindPoints(getProjectPath(directory), claudeSessionId);
                return { type: 'success', points };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('claude-duplicate-session', async (params: any) => {
            const { directory, claudeSessionId, cutAfterUuid } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            if (typeof cutAfterUuid !== 'string' || !UUID_RE.test(cutAfterUuid)) {
                throw new Error('cutAfterUuid must be a valid UUID');
            }
            try {
                const newClaudeSessionId = await claudeForkAndTruncateSession(
                    getProjectPath(directory),
                    claudeSessionId,
                    cutAfterUuid,
                );
                return { type: 'success', newClaudeSessionId };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                if (error instanceof ForkTruncateUuidNotFoundError) {
                    throw new Error(
                        'The chosen rewind point is no longer present in the source session — try forking without truncation',
                    );
                }
                throw error;
            }
        });

        // B-290: list the Claude Code conversations stored on this machine
        // (CLI / desktop app / SDK all write <config>/projects/<cwd>/<id>.jsonl)
        // so the web can import one — fork it via `claude-fork-session` and
        // spawn a Happy session with `resumeClaudeSessionId`. Read-only scan of
        // file heads; gated web-side by `daemonState.claudeHistory`.
        this.rpcHandlerManager.registerHandler('claude-list-history', async (params: any) => {
            const { directory, limit, exclude } = params || {};
            if (directory !== undefined && (typeof directory !== 'string' || directory.length === 0)) {
                throw new Error('directory must be a non-empty string when provided');
            }
            const projectDirs = typeof directory === 'string'
                ? [getProjectPath(directory)]
                : await listClaudeProjectDirs(getClaudeProjectsRoot());
            // The web can only exclude what its store knows (mirror sessions are
            // filtered out of it, old ones may not be synced), so the daemon adds
            // its own record of every conversation it has driven — B-291: a third
            // of the listed rows were sessions very-happy already owned.
            const excludeIds = [
                ...(Array.isArray(exclude)
                    ? exclude.filter((id: unknown): id is string => typeof id === 'string' && UUID_RE.test(id))
                    : []),
                ...readTrackedClaudeSessionIds(),
            ];
            const result = await listClaudeSessionHistory({
                projectDirs,
                limit: typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 200)) : 60,
                exclude: excludeIds,
            });
            return { type: 'success', ...result };
        });

        // B-464: list the Codex threads stored on this machine (codex TUI /
        // `codex exec` / Codex desktop all write <CODEX_HOME>/sessions/…/rollout-*.jsonl)
        // so the web can import one. Read-only scan of file heads — the Codex
        // sqlite is never opened, so the scan takes no thread lock; gated
        // web-side by `daemonState.codexHistory`.
        this.rpcHandlerManager.registerHandler('codex-list-history', async (params: any) => {
            const { directory, limit, exclude } = params || {};
            if (directory !== undefined && (typeof directory !== 'string' || directory.length === 0)) {
                throw new Error('directory must be a non-empty string when provided');
            }
            const excludeIds = [
                ...(Array.isArray(exclude)
                    ? exclude.filter((id: unknown): id is string => typeof id === 'string' && UUID_RE.test(id))
                    : []),
                ...readTrackedCodexThreadIds(),
            ];
            const result = await listCodexSessionHistory({
                sessionsRoot: getCodexSessionsRoot(),
                sessionIndexPath: getCodexSessionIndexPath(),
                ...(typeof directory === 'string' ? { directory } : {}),
                limit: typeof limit === 'number' && Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 200)) : 60,
                exclude: excludeIds,
            });
            return { type: 'success', ...result };
        });

        // B-549: full-text search over this machine's Claude Code / Codex
        // history. The index is built lazily on the first search, kept under
        // HAPPY_HOME and refreshed incrementally; every call answers at once
        // (with progress while a pass runs) so a cold build never nears the
        // 30 s RPC limit. Content stays on this machine; only the requested
        // snippets travel back through this (machine-key encrypted) RPC.
        // Gated web-side by `daemonState.historySearch`.
        this.rpcHandlerManager.registerHandler('history-search', async (params: any) => {
            this.historySearch ??= createHistorySearchService();
            return this.historySearch.handle(params);
        });

        // B-464: import a Codex thread. Unlike `claude-import-session` the copy
        // is made by the spawned wrapper (`thread/fork` needs a live app-server,
        // and a fork made here would have no owner to discard when the spawn is
        // refused — Codex keeps the sqlite row even without the rollout file).
        // So a refused spawn creates nothing; the same three result shapes as a
        // spawn come back so the web can run its "create the directory?" retry.
        this.rpcHandlerManager.registerHandler('codex-import-session', async (params: any) => {
            const { directory, codexThreadId, approvedNewDirectoryCreation, permissionMode, title } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof codexThreadId !== 'string' || !UUID_RE.test(codexThreadId)) {
                throw new Error('codexThreadId must be a valid UUID');
            }
            const result = await spawnSession({
                directory,
                machineId: this.machine.id,
                approvedNewDirectoryCreation: approvedNewDirectoryCreation === true,
                agent: 'codex',
                importCodexThreadId: codexThreadId.toLowerCase(),
                permissionMode: typeof permissionMode === 'string' ? permissionMode : undefined,
                importTitle: typeof title === 'string' ? title : undefined,
            });
            if (result.type !== 'success') return result;
            logger.debug(`[API MACHINE] Importing Codex thread ${codexThreadId} as session ${result.sessionId}`);
            return { type: 'success', sessionId: result.sessionId };
        });

        registerCodexCopy('codex-fork-thread', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');

            const result = await withCodexAppServerClient((client) => forkCodexThread(client, {
                threadId: codexThreadId,
                cwd: directory,
            }), params.forkRequestId);
            return result;
        });

        // B-901: the way out of a thread Codex cannot load (OOM on resume) — read
        // straight from the rollout, never through an app-server.
        this.rpcHandlerManager.registerHandler('codex-handoff-context', async (params: any) => {
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const rollout = await findCodexRollout(codexThreadId);
            if (!rollout) return { type: 'error', error: 'The Codex transcript of this thread was not found on this machine' };
            return { type: 'success', ...(await readCodexHandoff(rollout)) };
        });

        this.rpcHandlerManager.registerHandler('codex-list-rewind-points', async (params: any) => {
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');

            return withCodexAppServerClient(async (client) => {
                const { thread } = await client.readThread({
                    threadId: codexThreadId,
                    includeTurns: true,
                });
                return {
                    type: 'success',
                    points: listCodexRewindPoints(thread),
                };
            });
        });

        this.rpcHandlerManager.registerHandler('codex-duplicate-thread', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const cutAfterItemId = requireNonEmptyString(params?.cutAfterItemId, 'cutAfterItemId');

            try {
                return await withCodexAppServerClient((client) => forkCodexThread(client, {
                    threadId: codexThreadId,
                    cwd: directory,
                    cutAfterItemId,
                }));
            } catch (error) {
                if (error instanceof CodexForkRewindPointNotFoundError) {
                    throw new Error(
                        'The chosen rewind point is no longer present in the source Codex thread — try forking without truncation',
                    );
                }
                throw error;
            }
        });

        registerCopy('claude-rewind-before-message', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const claudeSessionId = requireNonEmptyString(params?.claudeSessionId, 'claudeSessionId');
            const cutBeforeUuid = requireNonEmptyString(params?.cutBeforeUuid, 'cutBeforeUuid');
            if (!UUID_RE.test(claudeSessionId) || !UUID_RE.test(cutBeforeUuid)) {
                throw new Error('claudeSessionId and cutBeforeUuid must be valid UUIDs');
            }
            const newClaudeSessionId = await forkBeforeUserMessage(getProjectPath(directory), claudeSessionId, cutBeforeUuid);
            return newClaudeSessionId === null
                ? { type: 'success', startFresh: true }
                : { type: 'success', newClaudeSessionId };
        });

        registerCodexCopy('codex-rewind-before-message', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const cutBeforeItemId = requireNonEmptyString(params?.cutBeforeItemId, 'cutBeforeItemId');
            return withCodexAppServerClient((client) => forkCodexBeforeUserMessage(client, {
                threadId: codexThreadId, cwd: directory, cutBeforeItemId,
            }), params.forkRequestId);
        });

        // B-860: fork a RUNNING session — the completed turns only; the turn in
        // progress stays out and its prompts come back (`excludedPrompts`) for
        // the new composer. Separate names: an old daemon must answer `Method
        // not found`, not silently copy the half-written turn. The source
        // session is only read, never paused or interrupted.
        registerCopy('claude-fork-completed-turns', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const claudeSessionId = requireNonEmptyString(params?.claudeSessionId, 'claudeSessionId');
            if (!UUID_RE.test(claudeSessionId)) throw new Error('claudeSessionId must be a valid UUID');
            try {
                return { type: 'success', ...await claudeForkCompletedTurns(getProjectPath(directory), claudeSessionId) };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) throw new Error('Claude session file not found on this machine');
                throw error;
            }
        });

        registerCodexCopy('codex-fork-completed-turns', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            return withCodexAppServerClient((client) => forkCodexCompletedTurns(client, { threadId: codexThreadId, cwd: directory }), params.forkRequestId);
        });

        // Register stop daemon handler
        this.rpcHandlerManager.registerHandler('stop-daemon', () => {
            logger.debug('[API MACHINE] Received stop-daemon RPC request');

            // Trigger shutdown callback after a delay
            setTimeout(() => {
                logger.debug('[API MACHINE] Initiating daemon shutdown from RPC');
                requestShutdown();
            }, 100);

            return { message: 'Daemon stop request acknowledged, starting shutdown sequence...' };
        });
    }

    // B-264: symmetric to resume, but the handler stops a live-but-broken
    // wrapper first. Old web never calls it; new web calling an old daemon that
    // lacks the handler gets "method not found" and shows an upgrade hint —
    // never a double-spawn.
    private syncRestartSessionRpcRegistration(): void {
        const method = 'restart-session';

        if (this.restartSessionHandler) {
            if (!this.rpcHandlerManager.hasHandler(method)) {
                this.rpcHandlerManager.registerHandler(method, async (params: any) => {
                    const { sessionId, model, permissionMode, ifIdle, whenIdle } = params || {};
                    if (!sessionId || typeof sessionId !== 'string') {
                        throw new Error('Session ID is required');
                    }
                    const handler = this.restartSessionHandler;
                    if (!handler) {
                        throw new Error('Restart session handler not available');
                    }
                    // B-894: the batch 「重启空闲的旧会话」 asks the daemon to refuse a busy session.
                    // B-911 `whenIdle`: queue the restart until the session is idle (the stale-wrapper card's button).
                    const result = await handler(sessionId, { model, permissionMode, ...(ifIdle === true ? { ifIdle: true as const } : {}), ...(whenIdle === true ? { whenIdle: true as const } : {}) });
                    switch (result.type) {
                        case 'success':
                            return { type: 'success', sessionId: result.sessionId, ...(result.queued ? { queued: true } : {}) };
                        case 'requestToApproveDirectoryCreation':
                            return result;
                        case 'error':
                            throw new Error(result.errorMessage);
                    }
                });
            }
            return;
        }

        if (this.rpcHandlerManager.hasHandler(method)) {
            this.rpcHandlerManager.unregisterHandler(method);
        }
    }

    private syncResumeSessionRpcRegistration(): void {
        const method = 'resume-happy-session';

        if (this.resumeSessionHandler) {
            if (!this.rpcHandlerManager.hasHandler(method)) {
                this.rpcHandlerManager.registerHandler(method, async (params: any) => {
                    const { sessionId, model, permissionMode } = params || {};

                    if (!sessionId || typeof sessionId !== 'string') {
                        throw new Error('Session ID is required');
                    }

                    const handler = this.resumeSessionHandler;
                    if (!handler) {
                        throw new Error('Resume session handler not available');
                    }

                    const result = await handler(sessionId, { model, permissionMode });
                    switch (result.type) {
                        case 'success':
                            return { type: 'success', sessionId: result.sessionId };
                        case 'requestToApproveDirectoryCreation':
                            return result;
                        case 'error':
                            throw new Error(result.errorMessage);
                    }
                });
            }
            return;
        }

        if (this.rpcHandlerManager.hasHandler(method)) {
            this.rpcHandlerManager.unregisterHandler(method);
        }
    }

    // ── Terminal mirror integration (B-105) ─────────────────────────────────
    /** Every pushed list also flows to the mirror manager (claude-exit
     *  detection via pane observation). Set by the daemon at startup. */
    private mirrorListObserver: ((terminals: TerminalListItem[]) => void) | null = null;

    /** B-107: gate for mirror-terminal-send — set with the rest of the
     *  mirror integration; absent (daemon still starting) means refuse. */
    private mirrorInputAllowed: ((terminalId: string) => boolean) | null = null;

    /** B-150: one line per daemon start, only when something was restored or
     *  deliberately skipped. Same channel the terminal notifications use, so it
     *  lands wherever the user already routed those (webhook / inbox). */
    private wireAutoRestoreReport(): void {
        this.webTerminal.setOnAutoRestoreSummary((line) => {
            sendTerminalNotification({
                baseUrl: configuration.serverUrl,
                token: this.token,
                title: 'Terminals restored',
                message: line,
                link: `/machine/${this.machine.id}`,
                event: 'completed',
            });
        });
    }

    setMirrorIntegration(integration: {
        resolveMirrorSessionId: (terminalId: string) => string | undefined;
        onTerminalClosed: (terminalId: string) => void;
        onTerminalList: (terminals: TerminalListItem[]) => void;
        /** design v3: unconditional per-tick reconcile (self-heals lost bindings
         *  on an unchanged-signature list). */
        onTerminalListTick: (terminals: TerminalListItem[]) => void;
        isMirrorInputAllowed: (terminalId: string) => boolean;
    }): void {
        this.webTerminal.setMirrorSessionResolver(integration.resolveMirrorSessionId);
        this.webTerminal.setOnTerminalClosed(integration.onTerminalClosed);
        this.webTerminal.setMirrorTickObserver(integration.onTerminalListTick);
        this.mirrorListObserver = integration.onTerminalList;
        this.mirrorInputAllowed = integration.isMirrorInputAllowed;
    }

    /** Mirror bindings changed → re-derive and (on diff) push the list now. */
    requestTerminalListRefresh(): void {
        this.webTerminal.requestListRefresh();
    }

    // ── Terminal-list push ──────────────────────────────────────────────────
    // Always holds the freshest list the tracker produced; the chained write
    // below reads THIS at write time (not a stale closure), so out-of-order
    // CAS retries can never land an older snapshot over a newer one.
    private latestTerminalList: TerminalListItem[] | null = null;
    // Serializes terminal-list daemonState writes: two overlapping
    // updateDaemonState calls would CAS-race and the retry of the FIRST could
    // rewrite an older webTerminals value after the second already landed.
    private terminalPushChain: Promise<void> = Promise.resolve();

    /** Push the tracked terminal list into daemonState.webTerminals (server
     *  persists + broadcasts `update-machine`). Skipped while disconnected —
     *  the connect handler re-ships a full snapshot anyway. */
    private pushTerminalList(terminals: TerminalListItem[]): void {
        try {
            this.mirrorListObserver?.(terminals);
        } catch (err) {
            logger.debug('[API MACHINE] mirror list observer failed:', err);
        }
        this.latestTerminalList = terminals;
        if (!this.socket?.connected) return;
        this.terminalPushChain = this.terminalPushChain
            .then(async () => {
                const list = this.latestTerminalList;
                if (!list) return;
                this.latestTerminalList = null;
                await this.updateDaemonState((state) => ({
                    ...state,
                    // The daemon is connected and pushing — 'running' is the truth
                    // even in the (unreachable) case of a null prior state.
                    status: state?.status ?? 'running',
                    webTerminals: { updatedAt: Date.now(), terminals: list },
                    // B-486: tmux can appear (user installs it) mid-run; the
                    // tracker forces a push on that flip, so restamp here too.
                    terminalHost: { ...tmuxRuntimeInfo(), detectedAt: Date.now() },
                    // B-084: the closed-terminal records ride every list push
                    // (a close always changes the list, so they stay in step).
                    // Read at write time — same freshness rule as the list.
                    closedTerminals: this.webTerminal.getClosedTerminals(),
                }));
                logger.debug(`[API MACHINE] Pushed terminal list (${list.length} terminals)`);
            })
            .catch((err) => {
                logger.debug('[API MACHINE] Terminal list push failed:', err);
            });
    }

    /**
     * Update machine metadata
     * Currently unused, changes from the mobile client are more likely
     * for example to set a custom name.
     */
    async updateMachineMetadata(handler: (metadata: MachineMetadata | null) => MachineMetadata): Promise<void> {
        let rateRefusals = 0; // B-307
        await backoff(async () => {
            const updated = handler(this.machine.metadata);

            const answer = await this.socket.emitWithAck('machine-update-metadata', {
                machineId: this.machine.id,
                metadata: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, updated)),
                expectedVersion: this.machine.metadataVersion
            });

            if (answer.result === 'success') {
                this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.metadata));
                this.machine.metadataVersion = answer.version;
                rateRefusals = 0;
                logger.debug('[API MACHINE] Metadata updated successfully');
            } else if (answer.result === 'version-mismatch') {
                if (answer.version > this.machine.metadataVersion) {
                    this.machine.metadataVersion = answer.version;
                    this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.metadata));
                }
                throw new Error('Metadata version mismatch'); // Triggers retry
            } else if (answer.result === 'error') {
                // B-307: this branch did not exist — a refused machine write was
                // silently dropped, so a rate-limited daemon simply stopped
                // reporting. Retry, but on the bucket's timescale.
                if (isRateQuotaCode(answer.error)) {
                    rateRefusals += 1;
                    await pauseForRateQuota({
                        label: 'machine metadata',
                        code: answer.error,
                        attempt: rateRefusals,
                        sleep: delay,
                        log: (message) => logger.debug(message),
                    });
                }
                throw new Error('Machine metadata update failed');
            }
        });
    }

    /**
     * Update daemon state (runtime info) - similar to session updateAgentState
     * Simplified without lock - relies on backoff for retry
     */
    async updateDaemonState(handler: (state: DaemonState | null) => DaemonState): Promise<void> {
        let rateRefusals = 0; // B-307
        await backoff(async () => {
            const updated = handler(this.machine.daemonState);

            const answer = await this.socket.emitWithAck('machine-update-state', {
                machineId: this.machine.id,
                daemonState: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, updated)),
                expectedVersion: this.machine.daemonStateVersion
            });

            if (answer.result === 'success') {
                this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.daemonState));
                this.machine.daemonStateVersion = answer.version;
                rateRefusals = 0;
                logger.debug('[API MACHINE] Daemon state updated successfully');
            } else if (answer.result === 'version-mismatch') {
                if (answer.version > this.machine.daemonStateVersion) {
                    this.machine.daemonStateVersion = answer.version;
                    this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.daemonState));
                }
                throw new Error('Daemon state version mismatch'); // Triggers retry
            } else if (answer.result === 'error') {
                // B-307, same as updateMachineMetadata above.
                if (isRateQuotaCode(answer.error)) {
                    rateRefusals += 1;
                    await pauseForRateQuota({
                        label: 'daemon state',
                        code: answer.error,
                        attempt: rateRefusals,
                        sleep: delay,
                        log: (message) => logger.debug(message),
                    });
                }
                throw new Error('Daemon state update failed');
            }
        });
    }

    connect() {
        const serverUrl = configuration.serverUrl.replace(/^http/, 'ws');
        logger.debug(`[API MACHINE] Connecting to ${serverUrl}`);

        this.socket = this.createControlSocket();
        const controlSocket = this.socket;
        this.bindRealtimeHandlers(controlSocket, 'control');

        controlSocket.on('connect', () => {
            if (this.socket !== controlSocket) return;
            this.activateControlSocket(controlSocket);
        });

        controlSocket.on('disconnect', (reason) => {
            logger.debug(`[API MACHINE] Disconnected from server — reason: ${reason}`);
            this.rpcHandlerManager.onSocketDisconnect(controlSocket);
            // No web view can reach us while the socket is down → drop all terminal
            // subscriber counts to 0 so a blip/crash can't inflate them and wedge a
            // pty un-reapable. Views re-subscribe on reconnect (++ from 0).
            if (this.socket === controlSocket) this.cliTerminals.disconnect();
            if (!this.relaySocket?.connected) this.webTerminal.resetSubscribers();
            this.stopKeepAlive();
            if (this.socket === controlSocket) this.startSmartReconnect();
        });

        this.bindControlDataHandlers(controlSocket);
    }

    private createControlSocket(handover?: ReleaseDrainNotice): Socket<ServerToDaemonEvents, DaemonToServerEvents> {
        const serverUrl = configuration.serverUrl.replace(/^http/, 'ws');
        const socket = io(serverUrl, {
            transports: ['websocket'],
            auth: {
                token: this.token,
                clientType: 'machine-scoped' as const,
                machineId: this.machine.id,
                happyClient: `cli-daemon/${configuration.currentCliVersion}`,
                ...(handover ? { handoverEpoch: handover.epoch } : {}),
            },
            ...(handover ? { query: { vh_slot: handover.candidateSlot }, forceNew: true } : {}),
            path: '/v1/updates',
            reconnection: false,
            ...(handover ? { autoConnect: false } : {}),
        });
        // B-543: attach right away — without handover the socket autoConnects,
        // so the guard records that CONNECT as already pending.
        socketConnectGuard(socket, guardOptions);
        return socket;
    }

    private activateControlSocket(socket: Socket<ServerToDaemonEvents, DaemonToServerEvents>, rpcAlreadyRegistered = false) {
        logger.debug('[API MACHINE] Connected to server');
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            this.reconnectInterval = null;
        }
        // B-876: an announcement sent while we were away is never replayed — the daemon re-reads the policy.
        try { this.controlConnectedHandler?.(); } catch (error) { logger.debug('[API MACHINE] connect handler failed', error); }

            // Terminal-list push channel: the CONNECT write itself carries the
            // full current snapshot, stamped with the SAME clock reading as
            // `startedAt`. Consumers trust webTerminals only when
            // updatedAt >= startedAt (i.e. written by this daemon run), so
            // shipping both in one write means there is never a window where
            // this run's startedAt is visible but its terminal list is not —
            // a reconnect can't flap clients back to the polling fallback.
            const initialTerminals = this.webTerminal.buildTerminalList();
            this.webTerminal.primeListSignature(initialTerminals);
            this.updateDaemonState((state) => {
                const now = Date.now();
                const currentState = withCurrentCliUpdateState(state, this.cliUpdateState);
                return {
                    ...currentState,
                    status: 'running',
                    pid: process.pid,
                    httpPort: this.machine.daemonState?.httpPort,
                    startedAt: now,
                    agentVersionEpoch: this.agentVersionEpoch,
                    webTerminals: { updatedAt: now, terminals: initialTerminals },
                    // B-265 capability flag; restamped every connect so the
                    // web's `detectedAt >= startedAt` trust rule holds.
                    terminalRestore: { rpcAvailable: true, detectedAt: now },
                    // B-273 capability flag (same restamp discipline).
                    tmuxSessions: { rpcAvailable: true, detectedAt: now, killAttached: true },
                    // B-486: tmux presence (same restamp discipline).
                    terminalHost: { ...tmuxRuntimeInfo(), detectedAt: now },
                    // B-290 capability flag: `claude-list-history` (same restamp discipline).
                    claudeHistory: { rpcAvailable: true, detectedAt: now },
                    // B-464 capability flag: `codex-list-history` / `codex-import-session`.
                    codexHistory: { rpcAvailable: true, detectedAt: now },
                    // B-549 capability flag: `history-search` (same restamp discipline).
                    historySearch: { rpcAvailable: true, detectedAt: now },
                    // B-868 capability flag: `set-terminal-project` (same restamp discipline).
                    terminalProjects: { rpcAvailable: true, detectedAt: now },
                    // B-877b capability flag: `team-exit-session` (same restamp discipline); the web
                    // asks an older CLI to update at once instead of waiting out the server's 15 s RPC grace.
                    teamExit: { rpcAvailable: true, detectedAt: now },
                    // B-878 capability flag: `open-terminal.viewOnly` (same restamp discipline).
                    terminalViewOnly: { rpcAvailable: true, detectedAt: now },
                    // B-916c capability flag: main agent with gates (same restamp discipline).
                    mainAgentGates: { rpcAvailable: true, detectedAt: now },
                    // B-922 capability flag: the main agent enforces the configurable safety setting.
                    mainAgentSafety: { rpcAvailable: true, detectedAt: now },
                    // B-924 capability flag: the main agent's default automations (same restamp discipline).
                    mainAgentAutomations: { rpcAvailable: true, detectedAt: now },
                    // B-974c capability flag: `/plugin/v1` + `plugin-*` RPCs (same restamp discipline).
                    ...(this.pluginsAvailable ? { plugins: { pluginApi: PLUGIN_API_LEVEL, rpcAvailable: true, detectedAt: now } } : {}),
                    // B-084: closed records survive daemon restarts (persisted
                    // in closed-terminals.json), so the connect snapshot ships
                    // them too — not just the incremental pushes.
                    closedTerminals: this.webTerminal.getClosedTerminals(),
                    // B-276: re-ship the last preflight so a reconnect never
                    // leaves a stale-pid value visible longer than needed.
                    ...(this.claudeAuthState ? { claudeAuth: this.claudeAuthState } : {}),
                    ...(this.agentProfileService ? { agentProfiles: this.agentProfileService.state() } : {}),
                    // B-587 capability + setting (same restamp discipline).
                    ...(this.agentHibernationIdleMs !== null ? { agentHibernation: { idleMs: this.agentHibernationIdleMs, rpcAvailable: true, detectedAt: now } } : {}),
                    // B-852 capability + setting + status (same restamp discipline).
                    ...(this.autoRestart ? { autoRestart: this.autoRestartState(now) } : {}),
                    // B-894 capability + setting + status (same restamp discipline).
                    ...(this.agentAutoUpdate ? { agentAutoUpdate: this.agentAutoUpdateState(now) } : {}),
                    // B-1092 capability + setting (same restamp discipline).
                    ...(typeof this.cliAutoUpdateEnabled === 'boolean' ? { cliAutoUpdate: { enabled: this.cliAutoUpdateEnabled, rpcAvailable: true, detectedAt: now } } : {}),
                    // B-510: re-ship the declared panels (also clears a stale list).
                    ...(Array.isArray(this.webPanels) ? { webPanels: { panels: this.webPanels, updatedAt: now } } : {}),
                };
            });
            if (Array.isArray(this.webPanels)) this.webPanelsSignatureSent = webPanelsSignature(this.webPanels);
            // From here on, only CHANGES push (signature diff inside the manager).
            this.webTerminal.startListTracking((terminals) => this.pushTerminalList(terminals));

        if (!rpcAlreadyRegistered) this.rpcHandlerManager.onSocketConnect(socket);
        // B-974c: install sync, queued plugin writes and undelivered events.
        if (this.pluginHooks) { try { this.pluginHooks.onConnected(); } catch (error) { logger.debug('[API MACHINE] plugin connect handler failed', error); } }
        this.syncResumeSessionRpcRegistration();
        this.syncRestartSessionRpcRegistration();
        this.startKeepAlive();
        void this.reconcileArchivedSessions();
        void this.refreshRelayConnection();
    }

    private bindControlDataHandlers(socket: Socket<ServerToDaemonEvents, DaemonToServerEvents>) {
        this.bindPluginNotices(socket);
        // Handle update events from server
        socket.on('update', (data: Update) => {
            // Machine clients should only care about machine updates
            if (data.body.t === 'update-machine' && (data.body as UpdateMachineBody).machineId === this.machine.id) {
                // Handle machine metadata or daemon state updates from other clients (e.g., mobile app)
                const update = data.body as UpdateMachineBody;

                if (update.metadata) {
                    logger.debug('[API MACHINE] Received external metadata update');
                    this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(update.metadata.value));
                    this.machine.metadataVersion = update.metadata.version;
                }

                if (update.daemonState) {
                    logger.debug('[API MACHINE] Received external daemon state update');
                    this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(update.daemonState.value));
                    this.machine.daemonStateVersion = update.daemonState.version;
                }
            } else {
                logger.debug(`[API MACHINE] Received unknown update type: ${(data.body as any).t}`);
            }
        });

        socket.on('ephemeral', (data) => {
            if (data && (data.type === 'org-room-dispatch' || data.type === 'org-handoff-dispatch')) {
                this.orgRoomDispatchHandler?.();
            } else if (data && data.type === 'org-room-dispatch-cancel' && typeof data.dispatchId === 'string') {
                this.orgRoomDispatchCancelHandler?.(data.dispatchId);
            }
        });

        socket.on('connect_error', (error) => {
            logger.debug(`[API MACHINE] Connection error: ${error.message}`);
            if (this.socket === socket) this.startSmartReconnect();
        });

        socket.io.on('error', (error: any) => {
            logger.debug('[API MACHINE] Socket error:', error);
        });

        socket.on('server-draining', (data) => {
            if (this.socket !== socket) return;
            const parsed = ReleaseDrainNoticeSchema.safeParse(data);
            if (!parsed.success || parsed.data.deadline <= Date.now()) return;
            void this.startReleaseHandover(parsed.data);
        });

        socket.on('server-migrate', (data) => {
            if (this.socket !== socket) return;
            this.serverMigrateHandler?.(data);
        });

        socket.on('cli-update-policy', (data) => {
            if (this.socket !== socket) return;
            this.cliUpdatePolicyHandler?.(data);
        });
    }

    private cliUpdatePolicyHandler: ((payload: unknown) => void) | null = null;
    private controlConnectedHandler: (() => void) | null = null;

    /** B-876: every time the control socket (re)connects, including a release handover's new socket. */
    setControlConnectedHandler(handler: (() => void) | null): void {
        this.controlConnectedHandler = handler;
    }

    /** B-718: the daemon decides what a policy announcement means (update/policyAnnouncement.ts). */
    setCliUpdatePolicyHandler(handler: ((payload: unknown) => void) | null): void {
        this.cliUpdatePolicyHandler = handler;
    }

    private serverMigrateHandler: ((notice: unknown) => void) | null = null;

    /** B-635: the daemon decides what to do with a relay-migration notice (daemon/serverMigration.ts). */
    setServerMigrateHandler(handler: ((notice: unknown) => void) | null): void {
        this.serverMigrateHandler = handler;
    }

    private startReleaseHandover(notice: ReleaseDrainNotice): Promise<void> {
        if (this.handoverInFlight) return this.handoverInFlight;
        this.handoverInFlight = this.releaseHandover(notice).finally(() => { this.handoverInFlight = null; });
        return this.handoverInFlight;
    }

    private async releaseHandover(notice: ReleaseDrainNotice): Promise<void> {
        const startedAt = Date.now();
        const previous = this.socket;
        const candidate = this.createControlSocket(notice);
        let commandsTransferred = false;
        // RPC registration must be make-before-break: the server routes calls to
        // the newest handover epoch once this candidate has registered. Terminal
        // commands are different: they are broadcast to the machine room, so
        // binding them on both sockets would duplicate keystrokes/resizes during
        // the overlap window. Bind only RPC until the atomic listener handoff.
        this.bindRpcRequestHandler(candidate, 'control');
        const timeoutMs = Math.max(1, Math.min(10_000, notice.deadline - Date.now()));
        try {
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('release handover timeout')), timeoutMs);
                candidate.once('connect', () => { clearTimeout(timer); resolve(); });
                candidate.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
                connectGuarded(candidate, 'release-handover', guardOptions);
            });
            await this.rpcHandlerManager.onSocketConnectAndWait(candidate, timeoutMs);
            if (this.socket !== previous) {
                this.rpcHandlerManager.onSocketDisconnect(candidate);
                candidate.close();
                return;
            }
            // No socket event can interleave these synchronous listener changes.
            // The old connection remains physically alive for rollback/output,
            // but only the candidate consumes machine commands from this point.
            this.unbindMachineCommandHandlers(previous);
            this.bindMachineCommandHandlers(candidate);
            commandsTransferred = true;
            this.bindControlDataHandlers(candidate);
            this.socket = candidate;
            candidate.on('connect', () => {
                if (this.socket === candidate) this.activateControlSocket(candidate);
            });
            candidate.on('disconnect', () => {
                this.rpcHandlerManager.onSocketDisconnect(candidate);
                if (this.socket === candidate) this.cliTerminals.disconnect();
                if (!this.relaySocket?.connected) this.webTerminal.resetSubscribers();
                this.stopKeepAlive();
                if (this.socket === candidate) this.startSmartReconnect();
            });
            this.activateControlSocket(candidate, true);
            candidate.emit('release-handover-result', { result: 'success', durationMs: Date.now() - startedAt });
            this.rpcHandlerManager.onSocketDisconnect(previous);
            previous.removeAllListeners('disconnect');
            previous.close();
        } catch (error) {
            if (this.socket === candidate) this.socket = previous;
            if (commandsTransferred) {
                this.unbindMachineCommandHandlers(candidate);
                this.bindMachineCommandHandlers(previous);
            }
            this.rpcHandlerManager.onSocketDisconnect(candidate);
            candidate.close();
            if (previous.connected) previous.emit('release-handover-result', { result: 'failed', durationMs: Date.now() - startedAt });
            logger.debug(`[API MACHINE] Release handover failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    private startKeepAlive() {
        this.stopKeepAlive();
        this.keepAliveInterval = setInterval(() => {
            const payload = {
                machineId: this.machine.id,
                time: Date.now()
            };
            if (process.env.DEBUG) {
                logger.debugLargeJson(`[API MACHINE] Emitting machine-alive`, payload);
            }
            this.socket.emit('machine-alive', payload);
            void this.refreshRelayConnection();

            // Re-detect CLI availability and push metadata update if changed.
            // detectCLIAvailability() is a BLOCKING probe (6x execSync `/bin/sh
            // -c "command -v …"` = 6 forks + ~19ms of main-thread stall). Re-probing
            // every 20s did ~9700 of these in 2 days with no change, while the
            // blocking stall was visible in cpu-profile samples (SyncProcessRunner
            // on the keep-alive timer). Throttle to CLI_AVAILABILITY_RECHECK_MS.
            if (Date.now() - this.lastCliProbeAt < CLI_AVAILABILITY_RECHECK_MS) {
                return;
            }
            void this.recheckCliAvailability();
        }, 20000);
        logger.debug('[API MACHINE] Keep-alive started (20s interval)');
    }

    /**
     * Re-detect CLI availability and publish it when it changed. Called on the
     * throttled keep-alive and, B-719, right after the owner installed a
     * harness so the launcher enables it without waiting up to five minutes.
     */
    recheckCliAvailability(): Promise<void> {
        this.lastCliProbeAt = Date.now();
        // B-956: one probe at a time; a second caller waits for the running one.
        this.cliRecheckInFlight ??= this.runCliRecheck().finally(() => { this.cliRecheckInFlight = null; });
        return this.cliRecheckInFlight;
    }

    private async runCliRecheck(): Promise<void> {
        let newAvailability = detectCLIAvailability();
        // B-956: CLIs installed under another Node (nvm/fnm/…) or only on the
        // login shell's PATH. Async: no main-thread stall beyond the PATH probe above.
        if (process.platform !== 'win32') {
            try {
                const resolved = await this.resolveAgentBinsImpl();
                rememberAgentBins(resolved);
                newAvailability = withResolvedAgentBins(newAvailability, resolved);
            } catch (err) {
                logger.debug('[API MACHINE] agent bin resolve failed:', err);
            }
        }
        const prev = this.lastKnownCLIAvailability;
        const newResumeSupport = detectResumeSupport();
        const prevResume = this.lastKnownResumeSupport;
        const cliAvailabilityChanged = !prev || prev.claude !== newAvailability.claude || prev.codex !== newAvailability.codex || prev.gemini !== newAvailability.gemini || prev.openclaw !== newAvailability.openclaw || prev.pi !== newAvailability.pi || prev.dsh !== newAvailability.dsh || prev.agy !== newAvailability.agy || prev.dshNode !== newAvailability.dshNode || prev.dshPath !== newAvailability.dshPath || prev.roleWorkerVersion !== newAvailability.roleWorkerVersion;
        const resumeSupportChanged = !prevResume
            || prevResume.rpcAvailable !== newResumeSupport.rpcAvailable
            || prevResume.happyAgentAuthenticated !== newResumeSupport.happyAgentAuthenticated;

        if (cliAvailabilityChanged || resumeSupportChanged) {
            this.lastKnownCLIAvailability = newAvailability;
            this.lastKnownResumeSupport = newResumeSupport;
            this.updateMachineMetadata((metadata) => ({
                ...(metadata || {} as any),
                cliAvailability: newAvailability,
                resumeSupport: { ...newResumeSupport, rpcAvailable: !!this.resumeSessionHandler },
            })).catch((err) => {
                logger.debug('[API MACHINE] Failed to update machine capabilities:', err);
            });
        }
    }

    private bindRpcRequestHandler(socket: Socket, transport: 'control' | 'regional-relay') {
        // B-477: the ack is optional (see api/socketAck.ts). A frame redelivered
        // after a transport close arrives without one, and calling it anyway
        // took the daemon down as an unhandled rejection.
        socket.on('rpc-request', async (data: { method: string, params: string }, callback?: (response: string) => void) => {
            // B-506: plaintext methods carry readable message text in `params`;
            // the debug log keeps the method only (the audit line has the rest).
            if (typeof data?.method === 'string' && this.rpcHandlerManager.isPlainMethod(data.method)) {
                logger.debug(`[API MACHINE] Received plain RPC request via ${transport}: ${data.method}`);
            } else {
                logger.debugLargeJson(`[API MACHINE] Received RPC request via ${transport}:`, data);
            }
            await answerSocketRequest<string>(
                callback,
                () => this.rpcHandlerManager.handleRequest(data),
                drop => logger.debug(`[API MACHINE] RPC ${data?.method} via ${transport} unanswered — ${describeSocketAckDrop(drop)}`),
            );
        });
    }

    private bindMachineCommandHandlers(socket: Socket) {
        socket.on('terminal-input', (data: any) => {
            if (typeof data?.terminalId === 'string' && data.terminalId.startsWith(CLI_ALIAS)) {
                if (!data.shareGrantId) this.cliTerminals.input(data.terminalId, data.data);
                return;
            }
            if (this.webTerminal.dropViewOnlyShareEvent('input', data?.terminalId, data?.shareGrantId)) return;
            let payload = data.data;
            if (data.enc) {
                const dec = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(data.data));
                if (typeof dec !== 'string') return;
                payload = dec;
            }
            this.webTerminal.write(data.terminalId, payload);
        });
        socket.on('terminal-resize', (data: any) => {
            if (typeof data?.terminalId === 'string' && data.terminalId.startsWith(CLI_ALIAS)) {
                if (!data.shareGrantId) this.cliTerminals.resize(data.terminalId, data.cols, data.rows);
                return;
            }
            if (this.webTerminal.dropViewOnlyShareEvent('resize', data?.terminalId, data?.shareGrantId)) return;
            this.webTerminal.resize(data.terminalId, data.cols, data.rows);
        });
        socket.on('terminal-close', (data: any) => {
            if (typeof data?.terminalId === 'string' && data.terminalId.startsWith(CLI_ALIAS)) {
                if (!data.shareGrantId) this.cliTerminals.close(data.terminalId);
                return;
            }
            this.webTerminal.unsubscribe(data.terminalId);
        });
        socket.on('session-archive', (data: { sessionId?: unknown }) => {
            if (typeof data?.sessionId !== 'string') return;
            const stopped = this.stopSessionHandler?.(data.sessionId) ?? false;
            logger.debug(`[API MACHINE] Server archived session ${data.sessionId}; local process stopped=${stopped}`);
        });
    }

    private unbindMachineCommandHandlers(socket: Socket) {
        socket.removeAllListeners('terminal-input');
        socket.removeAllListeners('terminal-resize');
        socket.removeAllListeners('terminal-close');
        socket.removeAllListeners('session-archive');
    }

    private bindRealtimeHandlers(socket: Socket, transport: 'control' | 'regional-relay') {
        this.bindRpcRequestHandler(socket, transport);
        this.bindMachineCommandHandlers(socket);
    }

    /** Reconcile commands missed while the daemon was offline. The server
     * returns only ids owned by this account and durably archived in the DB. */
    private async reconcileArchivedSessions(): Promise<void> {
        const tracked = this.listTrackedSessionIds?.() ?? [];
        if (tracked.length === 0) return;
        try {
            for (let offset = 0; offset < tracked.length; offset += 500) {
                const response = await fetch(`${configuration.serverUrl}/v1/sessions/archive-status`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.token}`,
                        'Content-Type': 'application/json',
                        'X-Happy-Client': `cli-daemon/${configuration.currentCliVersion}`,
                    },
                    body: JSON.stringify({ sessionIds: tracked.slice(offset, offset + 500) }),
                });
                if (response.status === 404) return; // older server
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const body = await response.json() as { archivedSessionIds?: unknown };
                if (!Array.isArray(body.archivedSessionIds)) continue;
                for (const sessionId of body.archivedSessionIds) {
                    if (typeof sessionId === 'string') this.stopSessionHandler?.(sessionId);
                }
            }
        } catch (error) {
            logger.debug(`[API MACHINE] Archived-session reconciliation failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    private async refreshRelayConnection(): Promise<void> {
        if (this.relayRefreshInFlight) return this.relayRefreshInFlight;
        this.relayRefreshInFlight = (async () => {
            const selected = await discoverAndClaimRelay({
                controlUrl: configuration.serverUrl,
                token: this.token,
                machineId: this.machine.id,
                connectedRelayId: this.relaySocket?.connected ? this.relayAssignment?.relayId : undefined,
                switchTracker: this.relaySwitchTracker,
            });
            if (!selected) {
                this.relaySwitchTracker = null;
                return;
            }
            this.relaySwitchTracker = selected.switchTracker;
            const previousUrl = this.relayAssignment?.url;
            this.relayAssignment = selected.assignment;
            const probe = selected.probes.find((item) => item.relayId === selected.assignment.relayId);
            logger.debug(`[API MACHINE] Regional relay selected: ${selected.assignment.relayId} (${selected.assignment.region}), RTT ${probe ? Math.round(probe.rttMs) : 'unknown'}ms`);
            if (this.relaySocket && previousUrl === selected.assignment.url) {
                this.relaySocket.auth = { token: selected.assignment.token };
                if (this.relaySocket.connected) return;
            }
            if (this.relaySocket) {
                this.rpcHandlerManager.onSocketDisconnect(this.relaySocket);
                this.relaySocket.disconnect();
            }
            const relaySocket = io(selected.assignment.url, {
                transports: ['websocket'],
                path: '/v1/relay',
                auth: { token: selected.assignment.token },
                reconnection: true,
                reconnectionDelay: 500,
                reconnectionDelayMax: 5_000,
            });
            this.relaySocket = relaySocket;
            this.bindRealtimeHandlers(relaySocket, 'regional-relay');
            relaySocket.on('connect', () => {
                if (this.relaySocket !== relaySocket) return;
                this.rpcHandlerManager.onSocketConnect(relaySocket);
                this.syncResumeSessionRpcRegistration();
                this.syncRestartSessionRpcRegistration();
                logger.debug(`[API MACHINE] Connected to regional relay ${selected.assignment.relayId}`);
            });
            relaySocket.on('disconnect', () => {
                this.relaySwitchTracker = null;
                this.rpcHandlerManager.onSocketDisconnect(relaySocket);
                if (!this.socket?.connected) this.webTerminal.resetSubscribers();
            });
        })().finally(() => { this.relayRefreshInFlight = null; });
        return this.relayRefreshInFlight;
    }

    private startSmartReconnect() {
        if (this.reconnectInterval) return;

        // B-869: the predicate is a hint — a wrong one must not wedge the socket.
        const gate = createReconnectGate();
        this.reconnectInterval = setInterval(() => {
            if (this.socket.connected) {
                clearInterval(this.reconnectInterval!);
                this.reconnectInterval = null;
                return;
            }
            const decision = gate.decide(shouldReconnect());
            if (decision === 'wait') {
                logger.debug('[API MACHINE] Still not ready to reconnect');
                return;
            }
            logger.debug(decision === 'force'
                ? '[API MACHINE] Still not ready after repeated checks — forcing a reconnect attempt'
                : '[API MACHINE] Attempting reconnect');
            // B-543: never stack a second CONNECT on a pending one.
            connectGuarded(this.socket, 'reconnect-interval', guardOptions);
        }, 3000);

        if (shouldReconnect()) {
            logger.debug('[API MACHINE] Network up + lid open — reconnecting in 1s');
            setTimeout(() => { connectGuarded(this.socket, 'reconnect-soon', guardOptions); }, 1000);
        }
    }

    private stopKeepAlive() {
        if (this.keepAliveInterval) {
            clearInterval(this.keepAliveInterval);
            this.keepAliveInterval = null;
            logger.debug('[API MACHINE] Keep-alive stopped');
        }
    }

    /** B-550: final terminal scrollback checkpoint; resolves within ~300ms, never rejects. */
    flushTerminalScrollback(): Promise<void> {
        return this.webTerminal.flushScrollbackForShutdown().catch(() => undefined);
    }

    shutdown() {
        logger.debug('[API MACHINE] Shutting down');
        this.browsers.shutdown();
        this.webTerminal.stopListTracking();
        this.rateLimitPublisher.stop();
        this.stopKeepAlive();
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            this.reconnectInterval = null;
        }
        if (this.socket) {
            this.socket.close();
            logger.debug('[API MACHINE] Socket closed');
        }
        if (this.relaySocket) {
            this.rpcHandlerManager.onSocketDisconnect(this.relaySocket);
            this.relaySocket.close();
            this.relaySocket = null;
            logger.debug('[API MACHINE] Regional relay socket closed');
        }
    }
}
