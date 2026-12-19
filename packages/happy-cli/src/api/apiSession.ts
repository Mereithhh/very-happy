import { readBrowserPreference } from '@/browser/preference';
import { browserRpc, type BrowserRpc } from '@/browser/session';
import { agentInstanceAuth, SESSION_SUPERSEDED_ERROR, type SessionSupersededNotice } from './agentInstance';
import { uniqueAttachmentsByRef } from '@/utils/attachmentReuse';
import { logger } from '@/ui/logger'
import { connectGuarded, socketConnectGuard } from './socketConnectGuard'
import { EventEmitter } from 'node:events'
import { io, Socket } from 'socket.io-client'
import { AgentState, ClientToServerEvents, FileEventMessage, FileEventMessageSchema, Metadata, ServerToClientEvents, Session, Update, UserMessage, UserMessageSchema, Usage } from './types'
import { decodeBase64, decryptBlob, decrypt, encodeBase64, encrypt } from './encryption';
import { prepareClipboardHistoryText, prepareClipboardText } from '@/clipboard/limits';
import { backoff, delay } from '@/utils/time';
import { isRateQuotaCode, pauseForRateQuota } from './stateWriteRetry';
import { configuration } from '@/configuration';
import { RawJSONLines } from '@/claude/types';
import { randomUUID } from 'node:crypto';
import { AsyncLock } from '@/utils/lock';
import { deriveKey } from '@/utils/deriveKey';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { answerSocketRequest, describeSocketAckDrop, safeAck } from './socketAck';
import { ReleaseDrainNoticeSchema, type ReleaseDrainNotice } from '@slopus/happy-wire';
import { registerCommonHandlers } from '../modules/common/registerCommonHandlers';
import { calculateCost } from '@/utils/pricing';
import { shouldReconnect } from '@/utils/lidState';
import { createReconnectGate } from './reconnectGate';
import { EXIT_REDELIVER_LIMIT, type ExitRedelivery, type ReplayRedelivery } from '@/utils/reconnectSession';
import { RelayAssignmentResponseSchema, type SessionEnvelope, type SessionStreamFrame, type SessionTurnEndStatus } from '@slopus/happy-wire';
import {
    closeClaudeTurnWithStatus,
    mapClaudeLogMessageToSessionEnvelopes,
    type ClaudeSessionProtocolState,
} from '@/claude/utils/sessionProtocolMapper';
import { InvalidateSync } from '@/utils/sync';
import { SESSION_PEER_SENT_FROM } from '@/sessions/peerMessage';
import axios from 'axios';
import { createEnvelope, type TurnFailure } from '@slopus/happy-wire';
import { scanUndeliveredQueuedInputs, type UndeliveredScan } from '@/utils/undeliveredQueuedInputs';
import type { QueueDiscardReason } from '@/utils/MessageQueue2';
import {
    addUsageDimensions,
    createMonotonicUsageState,
    extractAgentUsageCost,
    extractAgentUsageScope,
    fromClaudeModelUsage,
    mergeMonotonicUsage,
    normalizeAgentUsage,
    usageAgentKey,
    type MonotonicUsageState,
    type UsageDimensions,
} from './usageReport';
import { MAX_CHAT_ATTACHMENT_ENCRYPTED_BYTES } from '@/utils/attachmentLimits';
import { TurnReporter } from '@/update/turnActivity';
import { BackgroundTaskReporter } from '@/update/backgroundTaskActivity';
import { PromptQueueDrain, type PromptQueueDispatchOutcome } from '@/utils/promptQueueDrain';
import type { PromptQueueDispatchResponse } from '@slopus/happy-wire';
import type { BackgroundTaskInfo } from '@/claude/backgroundTasks';
import { notifyDaemonBackgroundTasks, notifyDaemonTurnEvent } from '@/daemon/controlClient';
import { OUTBOX_BATCH_LIMITS, classifyOutboxRejection, outboxItemBytes, outboxRejectedNotice, planOutboxBatch, type OutboxItem } from './outboxBatch';
import { advanceInboundCursor } from './inboundCursor';
import { shouldApplyAgentTitle, userLockedTitle } from './titleLock';
import { relayMessageOriginHeader } from './relayMessageOrigin';

const guardOptions = { log: (message: string) => logger.debug(message) };

/**
 * ACP (Agent Communication Protocol) message data types.
 * This is the unified format for all agent messages - CLI adapts each provider's format to ACP.
 */
export type ACPMessageData =
    // Core message types
    | { type: 'message'; message: string }
    | { type: 'reasoning'; message: string }
    | { type: 'thinking'; text: string }
    // Tool interactions
    | { type: 'tool-call'; callId: string; name: string; input: unknown; id: string }
    | { type: 'tool-result'; callId: string; output: unknown; id: string; isError?: boolean }
    // File operations
    | { type: 'file-edit'; description: string; filePath: string; diff?: string; oldContent?: string; newContent?: string; id: string }
    // Terminal/command output
    | { type: 'terminal-output'; data: string; callId: string }
    // Task lifecycle events
    | { type: 'task_started'; id: string }
    | { type: 'task_complete'; id: string }
    | { type: 'turn_aborted'; id: string }
    // Permissions
    | { type: 'permission-request'; permissionId: string; toolName: string; description: string; options?: unknown }
    // Usage/metrics
    | { type: 'token_count';[key: string]: unknown };

export type ACPProvider = 'gemini' | 'codex' | 'claude' | 'opencode';

type V3SessionMessage = {
    id: string;
    seq: number;
    content: { t: 'encrypted'; c: string };
    localId: string | null;
    createdAt: number;
    updatedAt: number;
};

type V3GetSessionMessagesResponse = {
    messages: V3SessionMessage[];
    hasMore: boolean;
};

type V3PostSessionMessagesResponse = {
    messages: Array<{
        id: string;
        seq: number;
        localId: string | null;
        createdAt: number;
        updatedAt: number;
    }>;
};

/** B-942: the HTTP status of a failed axios request (undefined: no answer at all). */
function httpStatusOf(error: unknown): number | undefined {
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    return typeof status === 'number' ? status : undefined;
}

/**
 * B-961b: a `file` event resolved to bytes on this machine. `ref` names the
 * server blob; `path` is set when the machine already staged those bytes (the
 * staging step then reuses the file instead of writing a copy).
 */
export type DownloadedAttachment = {
    data: Uint8Array;
    mimeType: string;
    name: string;
    ref?: string;
    path?: string;
};

export class ApiSessionClient extends EventEmitter {
    /**
     * B-512: the session socket now connects before the runner has attached its
     * `archived` listener (registerKillSessionHandler). An archive signal that
     * fires in that window must not be lost: remember it and replay it to any
     * listener attached later.
     */
    private archiveSignalled = false;

    override emit(event: string | symbol, ...args: any[]): boolean {
        if (event === 'archived') this.archiveSignalled = true;
        return super.emit(event, ...args);
    }

    override on(event: string | symbol, listener: (...args: any[]) => void): this {
        super.on(event, listener);
        if (event === 'archived' && this.archiveSignalled) queueMicrotask(() => listener());
        // B-864: same window for a takeover refused at the first connect.
        if (event === 'superseded' && this.supersededAt !== null) queueMicrotask(() => listener());
        return this;
    }

    private readonly token: string;
    readonly sessionId: string;
    private metadata: Metadata | null;
    private metadataVersion: number;
    private agentState: AgentState | null;
    private agentStateVersion: number;
    private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
    private relaySocket: Socket | null = null;
    private pendingMessages: UserMessage[] = [];
    /** B-924d: the server localId each routed user message arrived under (who sent it — turnOrigin reads the same id). */
    private readonly routedLocalIds = new WeakMap<object, string | null>();
    private pendingMessageCallback: ((message: UserMessage) => void) | null = null;
    private pendingFileEvents: FileEventMessage[] = [];
    private pendingFileEventCallback: ((data: FileEventMessage) => void) | null = null;
    private blobKey: Uint8Array | null = null;
    /**
     * In-flight attachment download promises that belong to the *current*
     * (not-yet-drained) batch. Each promise resolves to the decoded blob (or
     * null on failure), so per-message ownership is intrinsic — there is no
     * shared push-array between batches that a late download could leak into.
     */
    private pendingDownloads: Promise<{ data: Uint8Array; mimeType: string; name: string } | null>[] = [];
    readonly rpcHandlerManager: RpcHandlerManager;
    private agentStateLock = new AsyncLock();
    private metadataLock = new AsyncLock();
    private encryptionKey: Uint8Array;
    private encryptionVariant: 'legacy' | 'dataKey';
    private reconnectInterval: NodeJS.Timeout | null = null;
    private ignoreArchiveSignal = false;
    private skipInitialMessages = false;
    private claudeSessionProtocolState: ClaudeSessionProtocolState = {
        currentTurnId: null,
        uuidToProviderSubagent: new Map<string, string>(),
        taskPromptToSubagents: new Map<string, string[]>(),
        providerSubagentToSessionSubagent: new Map<string, string>(),
        subagentTitles: new Map<string, string>(),
        bufferedSubagentMessages: new Map<string, RawJSONLines[]>(),
        hiddenParentToolCalls: new Set<string>(),
        startedSubagents: new Set<string>(),
        activeSubagents: new Set<string>(),
    };
    private readonly claudeFinalizedAssistantIds = new Set<string>();
    private readonly claudeAssistantUsageById = new Map<string, {
        total: number;
        input: number;
        output: number;
        cache_creation: number;
        cache_read: number;
        costTotal: number;
        costInput: number;
        costOutput: number;
    }>();
    private claudeAnonAssistantTotals = {
        total: 0,
        input: 0,
        output: 0,
        cache_creation: 0,
        cache_read: 0,
        costTotal: 0,
        costInput: 0,
        costOutput: 0,
    };
    private claudeResultOffset = {
        tokens: { total: 0 } as UsageDimensions,
        costTotal: 0,
        costInput: 0,
        costOutput: 0,
    };
    private claudeResultLastRaw: {
        tokens: UsageDimensions;
        costTotal: number;
        costInput: number;
        costOutput: number;
    } | null = null;
    private readonly agentTurnUsageTotals = new Map<string, { tokens: UsageDimensions; costTotal: number }>();
    private readonly agentSessionUsageStates = new Map<string, MonotonicUsageState>();
    private lastSeq = 0;
    private pendingOutbox: OutboxItem[] = [];
    /** B-942: after the server refused a whole batch, at most this many per POST until the outbox drains. */
    private outboxCountCap: number | null = null;
    /** B-880: set while a transcript replay enqueues (see `replayHistory`). */
    private replayingHistory = false;
    /** B-880 PR-2: the server-side backfill quota — declared before the first replay batch, closed after the last. */
    private backfillDeclaration: 'pending' | 'declared' | 'closed' | null = null;
    private readonly sendSync: InvalidateSync;
    private readonly receiveSync: InvalidateSync;
    private readonly directInboundLocalIds = new Set<string>();
    private readonly routedInboundLocalIds = new Set<string>();
    /** B-806: seqs above `lastSeq` our own POSTs confirmed (see inboundCursor.ts). */
    private readonly handledSeqs = new Set<number>();
    private handoverInFlight: Promise<void> | null = null;

    /** B-265 reconnect: the message cursor was seeded from the server, so
     *  nothing before it is history to replay — but socket fast-path routing
     *  must wait for the first fetch, otherwise a message that lands between
     *  the seed and the first fetch is routed twice (socket + fetch). */
    private awaitingInitialFetch = false;
    /** B-509: server-side prompt queue drain, attached by the runner. */
    private promptQueueDrain: PromptQueueDrain | null = null;
    /**
     * B-940b: a resume below the previous exit cursor — at/below `upToSeq`
     * only these localIds (held undelivered by the previous wrapper) are
     * routed; the rest was handled there. Cleared once the cursor passes it.
     */
    private redeliver: { upToSeq: number; localIds: Set<string> } | null = null;
    /** B-940b: seq of each routed user message (bounded), for the exit stamp's `redeliver`. */
    private readonly routedSeqByLocalId = new Map<string, number>();
    /** B-940b: localIds an exiting wrapper handed to the next one — never tombstoned on the way out. */
    private readonly handedToNextWrapper = new Set<string>();

    constructor(token: string, session: Session, opts?: { initialSeq?: number; redeliver?: ReplayRedelivery }) {
        super()
        this.token = token;
        this.sessionId = session.id;
        if (opts?.initialSeq !== undefined && opts.initialSeq >= 0) {
            this.lastSeq = opts.initialSeq;
            this.awaitingInitialFetch = true;
            if (opts.redeliver && opts.redeliver.localIds.length > 0 && opts.redeliver.upToSeq > opts.initialSeq) {
                this.redeliver = { upToSeq: opts.redeliver.upToSeq, localIds: new Set(opts.redeliver.localIds) };
            }
        }
        this.metadata = session.metadata;
        this.metadataVersion = session.metadataVersion;
        this.agentState = session.agentState;
        this.agentStateVersion = session.agentStateVersion;
        this.encryptionKey = session.encryptionKey;
        this.encryptionVariant = session.encryptionVariant;
        this.sendSync = new InvalidateSync(() => this.flushOutbox());
        this.receiveSync = new InvalidateSync(() => this.fetchMessages());

        // Initialize RPC handler manager
        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.sessionId,
            encryptionKey: this.encryptionKey,
            encryptionVariant: this.encryptionVariant,
            logger: (msg, data) => logger.debug(msg, data)
        });
        registerCommonHandlers(this.rpcHandlerManager, this.metadata.path);

        //
        // Create socket
        //

        this.socket = this.createControlSocket();
        const controlSocket = this.socket;

        //
        // Handlers
        //

        this.socket.on('connect', () => {
            logger.debug('Socket connected successfully');
            if (this.reconnectInterval) {
                clearInterval(this.reconnectInterval);
                this.reconnectInterval = null;
            }
            this.rpcHandlerManager.onSocketConnect(controlSocket);
            this.receiveSync.invalidate();
            void this.connectSessionRelay();
            // B-509: a wrapper that comes back (start / resume / reconnect) with
            // nothing to do continues the server-side queue right away.
            void this.promptQueueDrain?.maybeDispatch('connect');
        })

        // Set up global RPC request handler
        // B-477: the ack is optional (see api/socketAck.ts); a frame redelivered
        // after a transport close has none, and calling it anyway crashed the process.
        this.socket.on('rpc-request', async (data: { method: string, params: string }, callback?: (response: string) => void) => {
            await answerSocketRequest<string>(
                callback,
                () => this.rpcHandlerManager.handleRequest(data),
                drop => logger.debug(`[API] RPC ${data?.method} unanswered — ${describeSocketAckDrop(drop)}`),
            );
        })

        this.socket.on('disconnect', (reason) => {
            logger.debug(`[API] Socket disconnected: ${reason}`);
            this.rpcHandlerManager.onSocketDisconnect(controlSocket);
            this.startSmartReconnect();
        })

        this.socket.on('connect_error', (error) => {
            logger.debug('[API] Socket connection error:', error);
            this.rpcHandlerManager.onSocketDisconnect(controlSocket);
            if (error.message === 'Session archived') {
                logger.debug('[API] Archived session rejected during reconnect; exiting');
                this.emit('archived');
                return;
            }
            if (error.message === SESSION_SUPERSEDED_ERROR) {
                this.markSuperseded(null);
                return;
            }
            this.startSmartReconnect();
        })

        // B-864: the server keeps one agent connection per session; a newer
        // wrapper process now runs this one. Route nothing more, stop
        // reconnecting, and let the runner leave without touching the
        // session's lifecycle (it belongs to the successor).
        this.socket.on('session-superseded', (notice: SessionSupersededNotice) => {
            if (notice?.sessionId !== this.sessionId) return;
            this.markSuperseded(notice);
        });

        // Server-owned lifecycle command. The database transition is already
        // committed when this arrives, so cleanup is idempotent and does not
        // decide whether the archive succeeded.
        this.socket.on('session-archive', ({ sessionId }) => {
            if (sessionId !== this.sessionId) return;
            logger.debug('[SOCKET] Server archived this session; exiting...');
            this.emit('archived');
        });

        // Server events
        this.socket.on('update', (data: Update) => {
            try {
                logger.debugLargeJson('[SOCKET] [UPDATE] Received update:', data);

                if (!data.body) {
                    logger.debug('[SOCKET] [UPDATE] [ERROR] No body in update!');
                    return;
                }

                // B-509: queue snapshot (full item list) — only the count matters here.
                if ((data.body as { t?: string }).t === 'prompt-queue') {
                    const items = (data.body as { items?: unknown }).items;
                    this.promptQueueDrain?.onQueueChanged(Array.isArray(items) ? items.length : 0);
                    return;
                }

                if (data.body.t === 'new-message') {
                    const messageSeq = data.body.message?.seq;
                    if (this.lastSeq === 0 || this.awaitingInitialFetch) {
                        this.receiveSync.invalidate();
                        return;
                    }
                    if (typeof messageSeq !== 'number' || messageSeq !== this.lastSeq + 1 || data.body.message.content.t !== 'encrypted') {
                        this.receiveSync.invalidate();
                        return;
                    }
                    const localId = data.body.message.localId;
                    // B-460: a localId we accepted from the relay may still be
                    // waiting on our own persist POST (which can hang for the
                    // full axios timeout on a flaky link) while the web's 3 s
                    // ack budget expires and its central fallback persists the
                    // same message. The server's echo is the proof it is
                    // durable, so route it here unless the relay path already
                    // did — never swallow it. The relay path and this path both
                    // check-then-mark `routedInboundLocalIds` synchronously, so
                    // the message is routed exactly once whichever arrives first.
                    const relayAccepted = !!localId && this.directInboundLocalIds.delete(localId);
                    if ((localId && this.routedInboundLocalIds.has(localId)) || this.isOwnOutbound(messageSeq, localId)) {
                        this.lastSeq = messageSeq;
                        this.advanceCursorThroughHandled();
                        return;
                    }
                    if (relayAccepted) {
                        logger.debug(`[API] Routing relay-accepted message ${localId} from the central echo (own persist still pending or failed)`);
                    }
                    if (this.skipsRedelivered(messageSeq, localId)) {
                        this.lastSeq = messageSeq;
                        this.advanceCursorThroughHandled();
                        return;
                    }
                    const body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.message.content.c));
                    logger.debugLargeJson('[SOCKET] [UPDATE] Received update:', body)
                    this.routeIncomingMessage(body, localId, messageSeq);
                    if (localId) this.rememberRoutedInbound(localId);
                    this.lastSeq = messageSeq;
                    this.advanceCursorThroughHandled();
                } else if (data.body.t === 'update-session') {
                    if (data.body.metadata && data.body.metadata.version > this.metadataVersion) {
                        this.metadata = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.metadata.value));
                        this.metadataVersion = data.body.metadata.version;
                        // Check if session was archived from web/mobile
                        const meta = this.metadata as any;
                        if (meta?.lifecycleState === 'archiveRequested' || meta?.lifecycleState === 'archived') {
                            if (this.ignoreArchiveSignal) {
                                logger.debug(`[SOCKET] Session archived (${meta.lifecycleState}) but suppressed for reconnect`);
                                this.ignoreArchiveSignal = false;
                            } else {
                                logger.debug(`[SOCKET] Session archived (${meta.lifecycleState}), exiting...`);
                                this.emit('archived');
                            }
                        }
                    }
                    if (data.body.agentState && data.body.agentState.version > this.agentStateVersion) {
                        this.agentState = data.body.agentState.value ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.agentState.value)) : null;
                        this.agentStateVersion = data.body.agentState.version;
                    }
                } else if (data.body.t === 'update-machine') {
                    // Session clients shouldn't receive machine updates - log warning
                    logger.debug(`[SOCKET] WARNING: Session client received unexpected machine update - ignoring`);
                } else {
                    // If not a user message, it might be a permission response or other message type
                    this.emit('message', data.body);
                }
            } catch (error) {
                logger.debug('[SOCKET] [UPDATE] [ERROR] Error handling update', { error });
            }
        });

        // DEATH
        this.socket.on('error', (error) => {
            logger.debug('[API] Socket error:', error);
        });

        this.socket.on('server-draining', (data) => {
            const parsed = ReleaseDrainNoticeSchema.safeParse(data);
            if (!parsed.success || parsed.data.deadline <= Date.now()) return;
            void this.startReleaseHandover(parsed.data);
        });

        //
        // Connect (after short delay to give a time to add handlers)
        //

        connectGuarded(this.socket, 'initial', guardOptions);
    }

    private createControlSocket(handover?: ReleaseDrainNotice): Socket<ServerToClientEvents, ClientToServerEvents> {
        // B-543: the connect guard must observe the socket from birth.
        const socket = io(configuration.serverUrl, {
            auth: {
                token: this.token,
                clientType: 'session-scoped' as const,
                sessionId: this.sessionId,
                happyClient: `cli-coding-session/${configuration.currentCliVersion}`,
                ...agentInstanceAuth,
                ...(handover ? { handoverEpoch: handover.epoch } : {}),
            },
            ...(handover ? { query: { vh_slot: handover.candidateSlot }, forceNew: true } : {}),
            path: '/v1/updates',
            reconnection: false,
            transports: ['websocket'],
            withCredentials: true,
            autoConnect: false,
        });
        socketConnectGuard(socket, guardOptions);
        return socket;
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
        type TransferEvent = 'session-archive' | 'session-superseded' | 'update' | 'error' | 'server-draining';
        const transferredListeners = new Map<TransferEvent, any[]>();
        for (const listener of previous.listeners('rpc-request') as any[]) candidate.on('rpc-request', listener);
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
            for (const event of ['session-archive', 'session-superseded', 'update', 'error', 'server-draining'] as const) {
                const listeners = previous.listeners(event) as any[];
                previous.removeAllListeners(event);
                for (const listener of listeners) candidate.on(event as any, listener);
                transferredListeners.set(event, listeners);
            }
            this.socket = candidate;
            candidate.on('connect', () => {
                if (this.reconnectInterval) {
                    clearInterval(this.reconnectInterval);
                    this.reconnectInterval = null;
                }
                this.rpcHandlerManager.onSocketConnect(candidate);
                this.receiveSync.invalidate();
            });
            candidate.on('disconnect', () => {
                this.rpcHandlerManager.onSocketDisconnect(candidate);
                this.startSmartReconnect();
            });
            candidate.on('connect_error', (error) => {
                this.rpcHandlerManager.onSocketDisconnect(candidate);
                if (error?.message === SESSION_SUPERSEDED_ERROR) {
                    this.markSuperseded(null);
                    return;
                }
                this.startSmartReconnect();
            });
            this.receiveSync.invalidate();
            candidate.emit('release-handover-result', { result: 'success', durationMs: Date.now() - startedAt });
            this.rpcHandlerManager.onSocketDisconnect(previous);
            previous.removeAllListeners('disconnect');
            previous.close();
        } catch (error) {
            if (this.socket === candidate) this.socket = previous;
            for (const [event, listeners] of transferredListeners) {
                candidate.removeAllListeners(event);
                for (const listener of listeners) previous.on(event as any, listener);
            }
            this.rpcHandlerManager.onSocketDisconnect(candidate);
            candidate.close();
            if (previous.connected) previous.emit('release-handover-result', { result: 'failed', durationMs: Date.now() - startedAt });
            logger.debug(`[API] Release handover failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    /**
     * B-924d: the server localId a routed user message arrived under — the id the turn-origin tracker
     * classifies (`user-message-routed`). Falls back to the message's own localKey for messages this
     * client did not route (tests, replays).
     */
    routedLocalIdOf(message: UserMessage): string | null {
        return this.routedLocalIds.has(message) ? this.routedLocalIds.get(message) ?? null : message.localKey ?? null;
    }

    /**
     * B-939c: hand a project message another session stored for this one while
     * it was offline to this wrapper as a session message — the envelope and
     * `meta.sentFrom === 'session-peer'` of live delivery, so it takes the same
     * path (NON-USER on Claude, B-940). Local only: nothing is written to the
     * session on the server, so the Web shows no new bubble in the owner's name;
     * the stored message stays unread there until the agent got it.
     */
    routeLocalSessionPeer(text: string, localKey: string): void {
        this.routeIncomingMessage({ role: 'user', content: { type: 'text', text }, localKey, meta: { sentFrom: SESSION_PEER_SENT_FROM } }, null);
    }

    onUserMessage(callback: (data: UserMessage) => void) {
        this.pendingMessageCallback = callback;
        while (this.pendingMessages.length > 0) {
            callback(this.pendingMessages.shift()!);
        }
    }

    onFileEvent(callback: (data: FileEventMessage) => void) {
        this.pendingFileEventCallback = callback;
        while (this.pendingFileEvents.length > 0) {
            callback(this.pendingFileEvents.shift()!);
        }
    }

    /**
     * Derive (and cache) the blob decryption key for this session.
     * Legacy sessions use deriveKey(masterSecret, 'Happy Blobs', ['master']).
     * DataKey sessions use deriveKey(dataKey, 'Happy Blobs', ['session']).
     */
    async getBlobKey(): Promise<Uint8Array> {
        if (!this.blobKey) {
            const path = this.encryptionVariant === 'dataKey' ? ['session'] : ['master'];
            this.blobKey = await deriveKey(this.encryptionKey, 'Happy Blobs', path);
        }
        return this.blobKey;
    }

    /**
     * Download an encrypted attachment blob via the request-download flow:
     * POST /request-download → { downloadUrl } → GET downloadUrl. Local mode
     * downloadUrl points back at our server (Bearer required); S3 mode is a
     * presigned URL that does not accept extra headers.
     */
    async downloadAttachment(ref: string): Promise<Uint8Array> {
        const requestUrl = `${configuration.serverUrl}/v1/sessions/${this.sessionId}/attachments/request-download`;
        const requestRes = await axios.post(
            requestUrl,
            { ref },
            {
                headers: { 'Authorization': `Bearer ${this.token}`, 'Content-Type': 'application/json' },
                timeout: 30000,
            },
        );
        const downloadUrl = requestRes.data?.downloadUrl;
        if (typeof downloadUrl !== 'string') {
            throw new Error('request-download returned no downloadUrl');
        }

        const isServerUrl = downloadUrl.startsWith(configuration.serverUrl);
        const headers: Record<string, string> = {};
        if (isServerUrl) {
            headers['Authorization'] = `Bearer ${this.token}`;
        }
        const response = await axios.get(downloadUrl, {
            headers,
            responseType: 'arraybuffer',
            timeout: 60000,
            maxRedirects: 5,
            maxContentLength: MAX_CHAT_ATTACHMENT_ENCRYPTED_BYTES,
            maxBodyLength: MAX_CHAT_ATTACHMENT_ENCRYPTED_BYTES,
        });
        return new Uint8Array(response.data);
    }

    /**
     * Download and decrypt an attachment blob.
     * Returns the decrypted binary data or null if decryption fails.
     */
    async downloadAndDecryptAttachment(ref: string): Promise<Uint8Array | null> {
        const encrypted = await this.downloadAttachment(ref);
        const key = await this.getBlobKey();
        const decrypted = decryptBlob(encrypted, key);
        return decrypted;
    }

    /**
     * Track an attachment download whose promise resolves to the decoded blob
     * (or null on failure). The download stays in the current batch until the
     * next drainAttachmentsForUserMessage call swaps the bucket out — file
     * events that arrive after the swap go into a fresh bucket bound to the
     * next user-text message.
     */
    trackAttachmentDownload(promise: Promise<DownloadedAttachment | null>): void {
        this.pendingDownloads.push(promise);
    }

    /**
     * Atomically claim every download started before this call, wait for them
     * to resolve, and return the successful ones. The swap-then-await order
     * guarantees that a late-arriving file event cannot leak into this batch.
     */
    async drainAttachmentsForUserMessage(): Promise<DownloadedAttachment[]> {
        const downloads = this.pendingDownloads;
        this.pendingDownloads = [];
        if (downloads.length === 0) return [];
        const results = await Promise.all(downloads);
        return uniqueAttachmentsByRef(results.filter((x): x is DownloadedAttachment => x !== null));
    }

    private authHeaders() {
        return {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
        };
    }

    /**
     * B-509: attach the server-side prompt queue drain. `isIdle` is the
     * runner's own notion (input queue empty + blocked waiting); dispatching is
     * `POST /v1/sessions/:id/prompt-queue/dispatch`, whose message then comes
     * back through the ordinary socket / catch-up path and is routed below.
     */
    attachPromptQueueDrain(opts: { isIdle: () => boolean }): PromptQueueDrain {
        this.promptQueueDrain?.close();
        const drain = new PromptQueueDrain({
            isIdle: opts.isIdle,
            dispatch: () => this.dispatchPromptQueueHead(),
            log: (message) => logger.debug(`[API] ${message}`),
        });
        this.promptQueueDrain = drain;
        return drain;
    }

    /** B-509: the server still holds queued prompts for this session (see PromptQueueDrain.hasPending). */
    promptQueueHasPending(): boolean {
        return this.promptQueueDrain?.hasPending() === true;
    }

    /** B-509: stop draining before the process winds down (cleanup's first line). */
    closePromptQueueDrain(): void {
        this.promptQueueDrain?.close();
    }

    private async dispatchPromptQueueHead(): Promise<PromptQueueDispatchOutcome> {
        try {
            const response = await axios.post<PromptQueueDispatchResponse>(
                `${configuration.serverUrl}/v1/sessions/${encodeURIComponent(this.sessionId)}/prompt-queue/dispatch`,
                {},
                { headers: this.authHeaders(), timeout: 30_000, validateStatus: () => true },
            );
            if (response.status === 404) return { kind: 'unsupported' };
            if (response.status !== 200) return { kind: 'error', message: `HTTP ${response.status}` };
            const dispatched = response.data?.dispatched;
            const remaining = typeof response.data?.remaining === 'number' ? response.data.remaining : undefined;
            if (dispatched && typeof dispatched.localId === 'string') {
                return { kind: 'dispatched', localId: dispatched.localId, remaining, created: dispatched.created !== false };
            }
            return { kind: 'empty' };
        } catch (error) {
            return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
        }
    }

    private routeIncomingMessage(message: unknown, sourceLocalId?: string | null, seq?: number) {
        // B-587: a hibernating wrapper routes nothing more — whatever arrives
        // now has a seq above the stamp and is replayed by the next wrapper.
        if (this.inboundFrozen) {
            // Held, not dropped: an aborted hibernation routes it after all;
            // a committed one leaves it to the next wrapper's replay (seq).
            logger.debug(`[API] Hibernating: holding inbound ${sourceLocalId ?? '(no localId)'}`);
            this.frozenInbound.push({ message, sourceLocalId, seq });
            // Still "moved": a commit that has not passed its last check aborts.
            this.inboundRoutedDuringCommit = true;
            return;
        }
        this.inboundRoutedDuringCommit = true;
        this.noteActivity();
        if (sourceLocalId) this.promptQueueDrain?.onInbound(sourceLocalId);
        const messageWithSource = sourceLocalId && typeof message === 'object' && message !== null
            ? { ...message, localKey: (message as { localKey?: unknown }).localKey ?? sourceLocalId }
            : message;
        const userResult = UserMessageSchema.safeParse(messageWithSource);
        if (userResult.success) {
            this.routedLocalIds.set(userResult.data, sourceLocalId ?? null);
            if (sourceLocalId && typeof seq === 'number') {
                this.routedSeqByLocalId.set(sourceLocalId, seq);
                if (this.routedSeqByLocalId.size > 2_000) this.routedSeqByLocalId.delete(this.routedSeqByLocalId.keys().next().value!);
            }
            // B-766 tap (owner briefing board): the server localId of every routed user message.
            try { this.emit('user-message-routed', { localId: sourceLocalId ?? null, message: userResult.data }); }
            catch (error) { logger.debug('[API] user-message-routed listener failed:', error); }
            if (this.pendingMessageCallback) {
                this.pendingMessageCallback(userResult.data);
            } else {
                this.pendingMessages.push(userResult.data);
            }
            return;
        }

        // Check for opaque file events from the app.
        const fileResult = FileEventMessageSchema.safeParse(message);
        if (fileResult.success) {
            logger.debug(`[API] Received file event: ${fileResult.data.content.data.ev.name} (ref: ${fileResult.data.content.data.ev.ref})`);
            if (this.pendingFileEventCallback) {
                this.pendingFileEventCallback(fileResult.data);
            } else {
                this.pendingFileEvents.push(fileResult.data);
            }
            return;
        }

        // B-460: a user-role envelope that fails the schema used to vanish
        // here without a trace. Log the shape so the next silent drop is
        // diagnosable from the session log alone.
        const role = typeof message === 'object' && message !== null ? (message as { role?: unknown }).role : undefined;
        if (role === 'user') {
            logger.debug('[API] Inbound user-role message did not match UserMessageSchema; forwarding as generic message', {
                sourceLocalId: sourceLocalId ?? null,
                issues: userResult.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`),
            });
        }
        this.emit('message', message);
    }

    private async fetchMessages() {
        // On reconnect, skip processing existing messages — just advance lastSeq
        const skipRouting = this.skipInitialMessages;
        if (skipRouting) {
            this.skipInitialMessages = false;
            logger.debug('[API] Reconnect mode: skipping existing messages, advancing lastSeq');
        }

        let afterSeq = this.lastSeq;
        while (true) {
            const response = await axios.get<V3GetSessionMessagesResponse>(
                `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                {
                    params: {
                        after_seq: afterSeq,
                        limit: 100
                    },
                    headers: this.authHeaders(),
                    timeout: 60000
                }
            );

            const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
            let maxSeq = afterSeq;

            for (const message of messages) {
                if (message.seq > maxSeq) {
                    maxSeq = message.seq;
                }

                if (skipRouting) continue;
                // B-806: the cursor only moves through handled seqs, so anything
                // at or below it was routed while this page was in flight (or is
                // our own output); our output above it is held at a gap.
                if (message.seq <= this.lastSeq || this.isOwnOutbound(message.seq, message.localId)) continue;

                // B-460: same rule as the socket echo — a relay-accepted
                // localId is only skipped when it was actually routed.
                const relayAccepted = !!message.localId && this.directInboundLocalIds.delete(message.localId);
                // Already routed off the socket fast path — never twice.
                if (message.localId && this.routedInboundLocalIds.has(message.localId)) {
                    continue;
                }
                if (relayAccepted) {
                    logger.debug(`[API] Routing relay-accepted message ${message.localId} from catch-up fetch (own persist still pending or failed)`);
                }

                if (message.content?.t !== 'encrypted') {
                    continue;
                }
                // B-940b: below the previous exit cursor only its held messages are routed again.
                if (this.skipsRedelivered(message.seq, message.localId)) continue;

                try {
                    const body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c));
                    this.routeIncomingMessage(body, message.localId, message.seq);
                    if (message.localId) this.rememberRoutedInbound(message.localId);
                } catch (error) {
                    logger.debug('[API] Failed to decrypt fetched message', {
                        sessionId: this.sessionId,
                        seq: message.seq,
                        error
                    });
                }
            }

            this.lastSeq = advanceInboundCursor(Math.max(this.lastSeq, maxSeq), this.handledSeqs).next;
            const hasMore = !!response.data.hasMore;
            if (hasMore && maxSeq === afterSeq) {
                logger.debug('[API] fetchMessages pagination stalled, stopping to avoid infinite loop', {
                    sessionId: this.sessionId,
                    afterSeq
                });
                break;
            }
            afterSeq = maxSeq;
            if (!hasMore) {
                break;
            }
        }
        this.awaitingInitialFetch = false;
        if (this.redeliver && this.lastSeq >= this.redeliver.upToSeq) {
            if (this.redeliver.localIds.size > 0) logger.debug(`[API] Exit redelivery: ${this.redeliver.localIds.size} held message(s) not found below seq ${this.redeliver.upToSeq}`);
            this.redeliver = null;
        }
    }

    /**
     * B-940b: a record at/below the previous wrapper's exit cursor is routed
     * again only when that wrapper listed it as held undelivered.
     */
    private skipsRedelivered(seq: number, localId: string | null | undefined): boolean {
        const redeliver = this.redeliver;
        if (!redeliver || seq > redeliver.upToSeq) return false;
        if (localId && redeliver.localIds.delete(localId)) {
            logger.debug(`[API] Re-delivering ${localId} (seq ${seq}): the previous wrapper exited before handing it to the agent`);
            return false;
        }
        return true;
    }

    private async flushOutbox() {
        // Send OLDEST first (FIFO). pendingOutbox is in creation order, and the
        // server allocates its per-session monotonic `seq` in the order messages
        // arrive within a batch — so flushing front-to-back makes server seq equal
        // creation order, which is THE authoritative ordering the client sorts by.
        // (The old "latest batch first" optimization inverted seq on any >50-msg
        // backlog — messages permanently out of order server-side, unfixable
        // client-side. The client re-sorts by seq anyway, so newest-first bought
        // nothing but the bug.)
        // B-880: batches are bounded by bytes as well as count (outboxBatch.ts).
        for (let plan = this.planOutbox(); plan; plan = this.planOutbox()) {
            if (plan.kind === 'oversize') {
                // The server rejects it on every retry; holding it would block every message behind it.
                this.replaceRejectedOutboxHead(plan.bytes, 'oversize');
                continue;
            }
            const batch = this.pendingOutbox.slice(0, plan.count);
            if (plan.backfill && this.backfillDeclaration === 'pending') await this.declareBackfill(this.pendingBackfillCount());

            let response;
            try {
                response = await axios.post<V3PostSessionMessagesResponse>(
                    `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                    {
                        messages: batch.map(({ content, localId }) => ({ content, localId }))
                    },
                    {
                        // B-880: marks a replayed transcript; the server honours it only for a declared backfill (spec PR-2).
                        headers: plan.backfill ? { ...this.authHeaders(), 'X-Happy-Message-Origin': 'backfill' } : this.authHeaders(),
                        timeout: 60000
                    }
                );
            } catch (error) {
                // B-942: a batch the server will never take must not hold back everything after it.
                const status = httpStatusOf(error);
                const action = classifyOutboxRejection(status, batch.length, (error as { response?: { data?: { error?: unknown } } }).response?.data?.error);
                if (action === 'retry') throw error;
                if (action === 'split') {
                    this.outboxCountCap = Math.max(1, Math.floor(batch.length / 2));
                    logger.warn(`[API] Server refused a batch of ${batch.length} messages (HTTP ${status}); retrying ${this.outboxCountCap} at a time`);
                    continue;
                }
                this.replaceRejectedOutboxHead(outboxItemBytes(batch[0]), status!);
                continue;
            }

            const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
            this.noteHandledSeqs(messages.map((message) => message.seq));
            this.pushCommittedMessagesToRelay(batch, messages);
            this.pendingOutbox.splice(0, batch.length);
            if (plan.backfill && this.backfillDeclaration === 'declared' && this.pendingBackfillCount() === 0) await this.closeBackfill();
        }
        this.outboxCountCap = null;
    }

    private planOutbox() {
        const cap = this.outboxCountCap;
        return planOutboxBatch(this.pendingOutbox, cap === null ? OUTBOX_BATCH_LIMITS : { ...OUTBOX_BATCH_LIMITS, maxCount: Math.min(cap, OUTBOX_BATCH_LIMITS.maxCount) });
    }

    /**
     * B-942: the head of the outbox is a message the server will never take
     * (too large, or refused on its own). It used to be retried forever (0.2.178:
     * 7 hours of 413s while the session answered prompts nobody saw), and after
     * B-880 the oversize case was dropped without a word. Now a short notice takes
     * its place, so the rest goes out and the reader can tell something is missing.
     * A refused notice is dropped: nothing smaller could take its place.
     */
    private replaceRejectedOutboxHead(bytes: number, status: number | 'oversize') {
        const [rejected] = this.pendingOutbox.splice(0, 1);
        if (!rejected) return;
        logger.warn(`[API] Server will not take an outbound message of ${bytes} bytes (${status === 'oversize' ? 'over the request limit' : `HTTP ${status}`}), localId ${rejected.localId}${rejected.notice ? '; it was already a notice, dropped' : '; replaced with a notice'}`);
        if (rejected.notice) return;
        const notice = {
            role: 'agent',
            content: {
                id: randomUUID(),
                type: 'event',
                data: { type: 'message', message: outboxRejectedNotice(bytes, status), kind: 'outbox-rejected' },
            },
        };
        this.pendingOutbox.unshift({
            content: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, notice)),
            localId: randomUUID(),
            notice: true,
            ...(rejected.backfill ? { backfill: true } : {}),
        });
        // B-951: a refused turn-start is rebuilt bare (marker only) ahead of the notice, so
        // the turn's turn-end still has its opening. Flagged notice: refused again → dropped.
        if (rejected.turnStart) {
            const { role, turn, subagent, time } = rejected.turnStart;
            const bare = { role: 'session', content: createEnvelope(role as SessionEnvelope['role'], { t: 'turn-start' }, { time, turn, subagent }), meta: { sentFrom: 'cli' } };
            this.pendingOutbox.unshift({
                content: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, bare)),
                localId: randomUUID(),
                notice: true,
                ...(rejected.backfill ? { backfill: true } : {}),
            });
        }
    }

    /**
     * B-880 PR-2: the server lets a replay use its backfill write budget only up
     * to what the session declared before its first message. Any answer
     * (accepted, refused, 404 from an older server) settles it: the replay then
     * uploads either way, on whichever budget the server picks. A network error
     * throws, so the outbox retries it with the batch.
     */
    private async declareBackfill(total: number) {
        const response = await axios.post(
            `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/backfill`,
            { total },
            { headers: this.authHeaders(), timeout: 15_000, validateStatus: () => true },
        );
        this.backfillDeclaration = response.status === 200 ? 'declared' : 'closed';
        logger.debug(`[API] Backfill of ${total} messages declared: HTTP ${response.status}`);
    }

    /** B-880 PR-2: the replay is uploaded; later backfill-tagged writes go to the live budget. Best effort. */
    private async closeBackfill() {
        this.backfillDeclaration = 'closed';
        try {
            await axios.post(
                `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/backfill`,
                { done: true },
                { headers: this.authHeaders(), timeout: 15_000, validateStatus: () => true },
            );
        } catch (error) {
            logger.debug('[API] Closing the backfill failed (the quota stays as declared):', error);
        }
    }

    /**
     * B-531: resolve once the server has accepted (POST answered, seq assigned)
     * every message that was in the outbox when this was called. Messages
     * enqueued later do not extend the wait. Returns false when the client was
     * closed first — the caller must not treat that as "committed". Retries are
     * the outbox's own (InvalidateSync backoff), so a server that keeps failing
     * keeps this pending rather than resolving early.
     */
    /**
     * B-880: enqueue a replayed transcript (import / fork). Everything `replay`
     * sends is uploaded as a history backfill: its own batches, its own server
     * rate budget, and counted by `pendingBackfillCount` for the progress the
     * Web shows. `replay` must be synchronous.
     */
    replayHistory<T>(replay: () => T): T {
        this.replayingHistory = true;
        try {
            return replay();
        } finally {
            this.replayingHistory = false;
            if (this.backfillDeclaration === null && this.pendingBackfillCount() > 0) this.backfillDeclaration = 'pending';
            // One flush once the whole replay is queued: full batches from the first POST.
            if (this.pendingOutbox.length > 0) this.sendSync.invalidate();
        }
    }

    /** B-880: replayed messages the server has not accepted yet. */
    pendingBackfillCount(): number {
        let count = 0;
        for (const item of this.pendingOutbox) if (item.backfill) count += 1;
        return count;
    }

    async drainOutbox(): Promise<boolean> {
        const target = new Set(this.pendingOutbox);
        while (this.pendingOutbox.some((item) => target.has(item))) {
            if (this.sendSync.stopped) return false;
            await this.sendSync.invalidateAndAwait();
        }
        return true;
    }

    /**
     * B-806: an ack proves only OUR messages exist. Hold them as handled and
     * move the cursor through a contiguous run; a gap below them (a Web
     * message whose update has not been applied) is filled by a fetch.
     */
    private noteHandledSeqs(seqs: readonly number[]) {
        for (const seq of seqs) {
            if (typeof seq === 'number' && seq > this.lastSeq) this.handledSeqs.add(seq);
        }
        this.advanceCursorThroughHandled();
    }

    private advanceCursorThroughHandled() {
        const { next, gap } = advanceInboundCursor(this.lastSeq, this.handledSeqs);
        this.lastSeq = next;
        if (gap) this.receiveSync.invalidate();
    }

    /** Our own output (acked, or still in flight) seen on the inbound path: never routed. */
    private isOwnOutbound(seq: number, localId: string | null | undefined): boolean {
        if (this.handledSeqs.has(seq)) return true;
        return !!localId && this.pendingOutbox.some((item) => item.localId === localId);
    }

    private rememberRoutedInbound(localId: string) {
        this.routedInboundLocalIds.add(localId);
        if (this.routedInboundLocalIds.size > 2_000) {
            const oldest = this.routedInboundLocalIds.values().next().value;
            if (oldest) this.routedInboundLocalIds.delete(oldest);
        }
    }

    private rememberDirectInbound(localId: string) {
        this.directInboundLocalIds.add(localId);
        if (this.directInboundLocalIds.size > 2_000) {
            const oldest = this.directInboundLocalIds.values().next().value;
            if (oldest) this.directInboundLocalIds.delete(oldest);
        }
    }

    private async connectSessionRelay() {
        const machineId = this.metadata?.machineId;
        if (!machineId || this.relaySocket?.connected) return;
        try {
            const response = await fetch(
                `${configuration.serverUrl}/v1/relays/sessions/${encodeURIComponent(this.sessionId)}/machines/${encodeURIComponent(machineId)}`,
                { headers: this.authHeaders(), cache: 'no-store' },
            );
            if (!response.ok) return;
            const assignment = RelayAssignmentResponseSchema.parse(await response.json()).assignment;
            if (!assignment) return;
            const relaySocket = io(assignment.url, {
                path: '/v1/relay',
                auth: { token: assignment.token, ...agentInstanceAuth },
                transports: ['websocket'],
                reconnection: true,
                reconnectionDelay: 500,
                reconnectionDelayMax: 5_000,
            });
            this.relaySocket?.close();
            this.relaySocket = relaySocket;
            relaySocket.on('session-superseded', (notice: SessionSupersededNotice) => {
                if (notice?.sessionId === this.sessionId) this.markSuperseded(notice);
            });
            relaySocket.on('connect', () => {
                if (this.relaySocket !== relaySocket) return;
                this.rpcHandlerManager.onSocketConnect(relaySocket);
                logger.debug(`[API] Session connected to regional relay ${assignment.relayId}`);
            });
            relaySocket.on('rpc-request', async (data: { method: string; params: string }, callback?: (response: string) => void) => {
                await answerSocketRequest<string>(
                    callback,
                    () => this.rpcHandlerManager.handleRequest(data),
                    drop => logger.debug(`[API] Relay RPC ${data?.method} unanswered — ${describeSocketAckDrop(drop)}`),
                );
            });
            relaySocket.on('session-message-deliver', async (data: {
                sessionId?: unknown;
                messages?: Array<{ localId?: unknown; content?: unknown }>;
                /** B-1009: relay-signed proof that a signed-in Web/App sent this batch; forwarded unchanged. */
                origin?: unknown;
            }, rawCallback?: (response: unknown) => void) => {
                // B-477: same optional-ack hazard as rpc-request, on the same
                // relay socket — answer through safeAck from every branch.
                const callback = safeAck<unknown>(rawCallback, drop => logger.debug(`[API] session-message-deliver unanswered — ${describeSocketAckDrop(drop)}`));
                if (data?.sessionId !== this.sessionId || !Array.isArray(data.messages) || data.messages.length === 0 || data.messages.length > 50) {
                    callback({ ok: false, error: 'Invalid session message request' });
                    return;
                }
                const unique = new Map<string, { localId: string; content: string }>();
                for (const item of data.messages) {
                    if (typeof item?.localId !== 'string' || !item.localId || typeof item.content !== 'string') {
                        callback({ ok: false, error: 'Invalid session message request' });
                        return;
                    }
                    if (!unique.has(item.localId)) unique.set(item.localId, { localId: item.localId, content: item.content });
                }
                const batch = Array.from(unique.values());
                for (const item of batch) this.rememberDirectInbound(item.localId);
                try {
                    // B-508: these are the CLIENT's messages (web/app via the relay), not this wrapper's own
                    // output — the origin header lets the server count them as the owner speaking.
                    const persisted = await axios.post<V3PostSessionMessagesResponse>(
                        `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                        { messages: batch },
                        {
                            headers: {
                                ...this.authHeaders(),
                                'X-Happy-Message-Origin': 'relay-client',
                                // B-1009: the server checks it against these exact bytes; without it the
                                // messages are recorded as `machine` (this wrapper's own token).
                                ...(relayMessageOriginHeader(data.origin) ?? {}),
                            },
                            timeout: 60_000,
                        },
                    );
                    const stored = Array.isArray(persisted.data.messages) ? persisted.data.messages : [];
                    const storedLocalIds = new Set(stored.map((message) => message.localId));
                    if (batch.some((item) => !storedLocalIds.has(item.localId))) {
                        throw new Error('Central persistence response omitted a session message');
                    }
                    const seqOf = new Map(stored.map((message) => [message.localId, message.seq]));
                    let deferred = 0;
                    for (const item of [...batch].sort((a, b) => seqOf.get(a.localId)! - seqOf.get(b.localId)!)) {
                        const seq = seqOf.get(item.localId)!;
                        if (this.routedInboundLocalIds.has(item.localId)) {
                            this.noteHandledSeqs([seq]);
                            continue;
                        }
                        // B-806b: above an unfilled gap (a Web message stored
                        // before ours whose update has not been applied) it
                        // waits for the catch-up fetch, which routes both in
                        // seq order. Routing it now would hand the agent the
                        // later message first, and an exit stamp (= lastSeq,
                        // below it) would replay it to the next wrapper — run
                        // twice. lastSeq 0 = history not read yet (a skipping
                        // first fetch would drop it): route as before.
                        if (this.lastSeq > 0 && seq > this.lastSeq + 1) {
                            deferred += 1;
                            continue;
                        }
                        this.noteHandledSeqs([seq]);
                        const body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(item.content));
                        this.routeIncomingMessage(body, item.localId, seq);
                        this.rememberRoutedInbound(item.localId);
                    }
                    if (deferred > 0) {
                        logger.debug(`[API] Relay-delivered message(s) above a seq gap wait for catch-up: ${deferred}`);
                        this.receiveSync.invalidate();
                    }
                    callback({ ok: true, messages: stored });
                } catch (error) {
                    // B-460: this used to be the silent end of the road for a
                    // message whose central echo had already been swallowed.
                    // The echo path now routes it; here we only report.
                    const routed = batch.filter((item) => this.routedInboundLocalIds.has(item.localId)).length;
                    logger.debug(`[API] Relay-delivered persist failed for ${batch.length} message(s) (${routed} already routed via central echo): ${error instanceof Error ? error.message : error}`);
                    for (const item of batch) this.directInboundLocalIds.delete(item.localId);
                    callback({ ok: false, error: error instanceof Error ? error.message : 'Failed to persist session messages' });
                }
            });
            relaySocket.on('disconnect', () => {
                if (this.relaySocket === relaySocket) this.rpcHandlerManager.onSocketDisconnect(relaySocket);
            });
        } catch (error) {
            logger.debug(`[API] Session regional relay unavailable: ${error instanceof Error ? error.message : error}`);
        }
    }

    private pushCommittedMessagesToRelay(
        batch: Array<{ content: string; localId: string }>,
        messages: V3PostSessionMessagesResponse['messages'],
    ) {
        if (!this.relaySocket?.connected || messages.length === 0) return;
        const contentByLocalId = new Map(batch.map((item) => [item.localId, item.content]));
        const committed = messages.flatMap((message) => {
            if (!message.localId) return [];
            const content = contentByLocalId.get(message.localId);
            if (!content) return [];
            return [{ ...message, content }];
        });
        if (committed.length > 0) {
            this.relaySocket.emit('session-message-committed', {
                sessionId: this.sessionId,
                messages: committed,
            });
        }
    }

    private enqueueMessage(content: unknown, invalidate: boolean = true, localId?: string, turnStart?: OutboxItem['turnStart']) {
        this.noteActivity();
        const encrypted = encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, content));
        this.pendingOutbox.push({
            content: encrypted,
            // Deterministic localIds (terminal mirror, B-105) ride the server's
            // @@unique([sessionId, localId]) for replay idempotency; everything
            // else keeps the fire-once random id.
            localId: localId ?? randomUUID(),
            ...(this.replayingHistory ? { backfill: true } : {}),
            ...(turnStart ? { turnStart } : {}),
        });
        if (invalidate && !this.replayingHistory) {
            this.sendSync.invalidate();
        }
    }

    /** B-332: emit a queue-cancel tombstone, mirroring the web's own signal. */
    sendQueueCancelReason(localKeys: string[], reason: QueueDiscardReason): void {
        // B-940b: a message handed to the next wrapper is replayed there, not lost.
        if (this.handedToNextWrapper.size > 0) localKeys = localKeys.filter((key) => !this.handedToNextWrapper.has(key));
        if (localKeys.length === 0) return;
        const envelope = createEnvelope('user', { t: 'queue-cancel', targetLocalKeys: localKeys, reason });
        this.sendSessionProtocolMessage(envelope);
    }

    /**
     * B-332 site ③: find queued user input this wrapper destroyed (it was still
     * in the previous wrapper's in-memory queue when it died) and tell the web.
     *
     * Walks NEWEST → OLDEST via `before_seq`, decrypting each page, and stops at
     * the first turn-end. The runner calls this on EVERY reconnect (runClaude /
     * runCodex), seeded or not: a cursor seeded at the server's latest seq skips
     * the undelivered tail just as thoroughly as skipExistingMessages does —
     * and the daemon's resume/restart always seeds, so gating on the skip path
     * would miss the common case. Best-effort: a failed scan must not take a
     * session down. Needs no socket; POSTs through the same session-message
     * channel so the web receives it identically to a cancel-button tombstone.
     */
    async cancelUndeliveredQueuedInputs(opts?: { maxSeq?: number; keep?: readonly string[] }): Promise<void> {
        const MAX_SCAN_PAGES = 10; // bounded; a healthy tail is ≪ 1000 records.
        // Dedup: tombstones we emit this run and ones the web already made.
        // B-940b: `keep` — held messages this wrapper re-delivers (never tombstoned).
        const canceled = new Set<string>(opts?.keep ?? []);
        const undelivered: string[] = [];
        let beforeSeq = 2_147_483_647; // same sentinel the web uses for "start at end"
        let reachedBoundary = false;
        let pages = 0;
        try {
            while (!reachedBoundary && pages < MAX_SCAN_PAGES) {
                pages += 1;
                const response = await axios.get<V3GetSessionMessagesResponse>(
                    `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                    {
                        params: { before_seq: beforeSeq, limit: 100 },
                        headers: this.authHeaders(),
                        timeout: 60000
                    },
                );
                const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
                if (messages.length === 0) break;
                const records = messages.map((message) => {
                    let body: unknown = null;
                    try {
                        body = message.content?.t === 'encrypted'
                            ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c))
                            : null;
                    } catch (error) {
                        logger.debug('[API] Failed to decrypt during undelivered scan:', error);
                    }
                    return { seq: message.seq, localId: message.localId, body };
                });
                const scan: UndeliveredScan & { canceled: Set<string> } = scanUndeliveredQueuedInputs(records, { canceled, replayAboveSeq: opts?.maxSeq });
                for (const key of scan.canceled) canceled.add(key);
                undelivered.push(...scan.undeliveredLocalKeys);
                reachedBoundary = scan.reachedBoundary;
                const oldest = records.at(-1)?.seq;
                if (oldest === undefined || messages.length < 100) break;
                beforeSeq = oldest;
            }
        } catch (error) {
            logger.debug('[API] cancelUndeliveredQueuedInputs scan failed:', error);
            return;
        }
        if (!reachedBoundary) {
            // No turn-end at all (very short / freshly cleared session). Safest
            // to report nothing — we cannot prove these were not consumed.
            logger.debug('[API] cancelUndeliveredQueuedInputs found no turn boundary; leaving messages as-is');
            return;
        }
        // Report oldest first for stable logs; the user typed them oldest→newest.
        undelivered.reverse();
        this.sendQueueCancelReason(undelivered, 'restarted');
    }

    /**
     * Send a message to session
     * @param body - Message body (can be MessageContent or raw content for agent messages)
     */
    sendClaudeSessionMessage(body: RawJSONLines, opts?: {
        /** Terminal mirror (B-105): deterministic per-envelope localId. The
         *  index argument is REQUIRED in the id — one transcript line maps to
         *  0..N envelopes and a per-line-only id would make the server's
         *  unique constraint swallow every envelope after the first. */
        localIdFor?: (envelopeIndex: number) => string;
    }) {
        // Passive observation tap (boardAnalyzer): every raw line headed for
        // the server, both the SDK pipeline (remote) and the JSONL scanner
        // (local). Listeners must be cheap and never throw into this path.
        this.emit('claude-session-message', body);
        const mapped = mapClaudeLogMessageToSessionEnvelopes(body, this.claudeSessionProtocolState);
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        for (const [envelopeIndex, envelope] of mapped.envelopes.entries()) {
            this.sendSessionProtocolMessage(envelope, opts?.localIdFor?.(envelopeIndex));
        }
        // Track usage from assistant messages (B-1084: key by message.id first
        // so multi-block assistant lines from the same API call never multiply)
        if (body.type === 'assistant' && body.message?.usage) {
            try {
                const messageId = typeof body.message.id === 'string' && body.message.id.length > 0
                    ? body.message.id
                    : undefined;
                const eventId = messageId ?? (typeof body.uuid === 'string' && body.uuid.length > 0 ? body.uuid : undefined);
                this.sendUsageData(body.message.usage, body.message.model, eventId);
            } catch (error) {
                logger.debug('[SOCKET] Failed to send usage data:', error);
            }
        }

        // B-1084: SDK result.modelUsage is the authoritative cumulative token &
        // cost record (includes real final output_tokens, subagents, compaction,
        // and SDK costUSD). Reconcile it on turn completion.
        if (body.type === 'result' && 'modelUsage' in body && body.modelUsage) {
            try {
                this.sendClaudeResultUsage(
                    body.modelUsage,
                    typeof body.total_cost_usd === 'number' ? body.total_cost_usd : undefined,
                );
            } catch (error) {
                logger.debug('[SOCKET] Failed to send Claude result usage:', error);
            }
        }

        // Update metadata with summary if this is a summary message
        if (body.type === 'summary' && 'summary' in body && 'leafUuid' in body) {
            this.applyAgentTitle(body.summary);
        }
    }

    /**
     * B-1022: the single funnel for agent / auto titles (change_title MCP,
     * title generator, Claude transcript `summary` lines). A title the user
     * set by hand (`summary.source === 'user'`) is never overwritten — checked
     * now and again inside the write, which replays on a version-mismatch
     * rebase, so a rename racing this write still wins.
     */
    applyAgentTitle(text: string): { applied: true } | { applied: false; lockedTitle: string } {
        const locked = userLockedTitle(this.metadata);
        if (locked !== null) {
            logger.debug(`[API] agent title ignored: the user set this title by hand (${text.length} chars)`);
            return { applied: false, lockedTitle: locked };
        }
        this.updateMetadata((metadata) => {
            if (!shouldApplyAgentTitle(metadata)) {
                logger.debug('[API] agent title ignored on rebase: the user set this title by hand');
                return metadata;
            }
            return { ...metadata, summary: { text, updatedAt: Date.now() } };
        });
        return { applied: true };
    }

    /**
     * Returns true when a `turn-end` envelope went out, false when no turn was
     * open to close (B-631: the web renders a failed turn-end's `error` as its
     * own line, so a launcher sends the matching session event only when this
     * says the turn-end did not carry it).
     */
    /**
     * B-495: close the turn a fork backfill left open. History, not a live
     * turn end — so no `turn-ended` tap (board analyzer, completion hooks).
     */
    /** B-980: where turn-end gets the request ids this session's tagging forwarder sent. */
    setModelRequestIdSource(take: (() => string[]) | undefined): void {
        this.claudeSessionProtocolState.takeModelRequestIds = take;
    }

    closeReplayedClaudeTurn(): void {
        const mapped = closeClaudeTurnWithStatus(this.claudeSessionProtocolState, 'completed');
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        for (const envelope of mapped.envelopes) {
            this.sendSessionProtocolMessage(envelope);
        }
    }

    closeClaudeSessionTurn(status: SessionTurnEndStatus = 'completed', meta?: { error?: string }): boolean {
        // Turn-end tap (boardAnalyzer): single choke point both launchers
        // (local + remote) route through, for every end status.
        this.emit('turn-ended', status);
        const mapped = closeClaudeTurnWithStatus(this.claudeSessionProtocolState, status, meta);
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        for (const envelope of mapped.envelopes) {
            this.sendSessionProtocolMessage(envelope);
        }
        return mapped.envelopes.some((envelope) => envelope.ev.t === 'turn-end');
    }

    sendCodexMessage(body: any) {
        let content = {
            role: 'agent',
            content: {
                type: 'codex',
                data: body  // This wraps the entire Claude message
            },
            meta: {
                sentFrom: 'cli'
            }
        };
        this.enqueueMessage(content);
    }

    private enqueueSessionProtocolEnvelope(envelope: SessionEnvelope, invalidate: boolean = true, localId?: string, model?: string) {
        const content = {
            role: 'session',
            content: envelope,
            meta: {
                sentFrom: 'cli',
                ...(model ? { model } : {}),
            }
        };

        const turnStart = envelope.ev.t === 'turn-start'
            ? { role: envelope.role, time: envelope.time, ...(envelope.turn ? { turn: envelope.turn } : {}), ...(envelope.subagent ? { subagent: envelope.subagent } : {}) }
            : undefined;
        this.enqueueMessage(content, invalidate, localId, turnStart);
    }

    sendSessionProtocolMessage(envelope: SessionEnvelope, localId?: string, model?: string) {
        this.enqueueSessionProtocolEnvelope(envelope, true, localId, model);
    }

    /**
     * Send a generic agent message to the session using ACP (Agent Communication Protocol) format.
     * Works for any agent type (Gemini, Codex, Claude, etc.) - CLI normalizes to unified ACP format.
     * 
     * @param provider - The agent provider sending the message (e.g., 'gemini', 'codex', 'claude')
     * @param body - The message payload (type: 'message' | 'reasoning' | 'tool-call' | 'tool-result')
     */
    sendAgentMessage(provider: 'gemini' | 'codex' | 'claude' | 'opencode' | 'openclaw', body: ACPMessageData) {
        let content = {
            role: 'agent',
            content: {
                type: 'acp',
                provider,
                data: body
            },
            meta: {
                sentFrom: 'cli'
            }
        };

        logger.debug(`[SOCKET] Sending ACP message from ${provider}:`, { type: body.type, hasMessage: 'message' in body });

        this.enqueueMessage(content);
    }

    sendSessionEvent(event: {
        type: 'switch', mode: 'local' | 'remote'
    } | {
        type: 'message', message: string, kind?: string
    } | {
        type: 'permission-mode-changed', mode: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'
    } | {
        type: 'ready'
    }, id?: string) {
        let content = {
            role: 'agent',
            content: {
                id: id ?? randomUUID(),
                type: 'event',
                data: event
            }
        };
        this.enqueueMessage(content);
        // B-915 tap: every runner reports `ready` when its turn is over (Claude also emits `turn-ended`).
        if (event.type === 'ready') {
            try { this.emit('agent-ready'); }
            catch (error) { logger.debug('[API] agent-ready listener failed:', error); }
        }
    }

    // ── B-587 hibernation support ──────────────────────────────────────────
    /** Last user/agent activity this wrapper saw (spec §2.1). */
    private lastActivity = Date.now();
    private inboundFrozen = false;
    private frozenInbound: Array<{ message: unknown; sourceLocalId?: string | null; seq?: number }> = [];
    private heartbeatsMuted = false;
    private lastHeartbeat = 0;

    get lastHeartbeatAt(): number {
        return this.lastHeartbeat;
    }

    muteHeartbeats(): void {
        this.heartbeatsMuted = true;
    }

    unmuteHeartbeats(): void {
        this.heartbeatsMuted = false;
    }
    private inboundRoutedDuringCommit = false;

    noteActivity(now: number = Date.now()): void {
        if (now > this.lastActivity) this.lastActivity = now;
    }

    get lastActivityAt(): number {
        return this.lastActivity;
    }

    /**
     * B-940b: an exiting wrapper's undelivered messages, by localId → the
     * stamp entries (those with a known seq at/below the cursor). The rest
     * cannot be replayed and is returned for a tombstone. From here on a
     * tombstone never targets a handed-over message (the next wrapper runs it).
     */
    handOverUndelivered(localIds: readonly string[]): { redeliver: ExitRedelivery[]; unreplayable: string[] } {
        const redeliver: ExitRedelivery[] = [];
        const unreplayable: string[] = [];
        for (const localId of new Set(localIds)) {
            const seq = this.routedSeqByLocalId.get(localId);
            if (typeof seq === 'number' && seq <= this.lastSeq && redeliver.length < EXIT_REDELIVER_LIMIT) redeliver.push({ seq, localId });
            else unreplayable.push(localId);
        }
        redeliver.sort((a, b) => a.seq - b.seq);
        for (const item of redeliver) this.handedToNextWrapper.add(item.localId);
        return { redeliver, unreplayable };
    }

    /** The message cursor (highest seq this wrapper has seen). */
    get messageCursor(): number {
        return this.lastSeq;
    }

    /** Start watching for inbound routed during the hibernation commit window. */
    beginHibernationCommit(): void {
        this.inboundRoutedDuringCommit = false;
    }

    /** Was any inbound message routed since beginHibernationCommit()? */
    inboundRoutedSinceCommit(): boolean {
        return this.inboundRoutedDuringCommit;
    }

    /** Stop routing inbound messages; the next wrapper replays them (spec §3/§4). */
    freezeInbound(): void {
        this.inboundFrozen = true;
    }

    /** An aborted hibernation: route whatever arrived while frozen, in order. */
    unfreezeInbound(): void {
        this.inboundFrozen = false;
        const held = this.frozenInbound;
        this.frozenInbound = [];
        for (const item of held) this.routeIncomingMessage(item.message, item.sourceLocalId, item.seq);
    }

    /**
     * Send a ping message to keep the connection alive
     */
    /** B-466: turn edges (and a periodic lease) reported to the local daemon so
     *  auto-update waits for "no turn in flight" instead of "no sessions". */
    private readonly turnReporter = new TurnReporter((event) => void notifyDaemonTurnEvent(this.sessionId, event)
        .catch((error) => logger.debug('[API] Failed to report turn event to daemon:', error)));

    /** B-507: background tasks in flight, published on change and renewed every
     *  60s to the daemon (`/session-event background_tasks`) and into agentState
     *  (`backgroundTasks: { updatedAt, tasks }`) — the two readers that outlive a
     *  single heartbeat. The heartbeat itself carries only the count. */
    private readonly backgroundTaskReporter = new BackgroundTaskReporter((tasks, now) => {
        void notifyDaemonBackgroundTasks(this.sessionId, tasks)
            .catch((error) => logger.debug('[API] Failed to report background tasks to daemon:', error));
        this.updateAgentState((state) => ({
            ...state,
            backgroundTasks: tasks.length > 0 ? { updatedAt: now, tasks } : undefined,
        }));
    });

    /**
     * B-913: record that this turn ended on a model / upstream API error
     * (agentState `turnFailure`, read by the web under TURN_FAILURE_CAPABILITY).
     */
    setTurnFailure(failure: TurnFailure): void {
        this.turnFailureSet = true;
        this.updateAgentState((state) => ({ ...state, turnFailure: failure }));
    }

    /**
     * B-913: a new turn started or a turn succeeded — the failure is over.
     * Writes only when one is recorded (here or in the agentState a restarted
     * wrapper inherited), so ordinary turns cost nothing.
     */
    clearTurnFailure(): void {
        if (!this.turnFailureSet && !this.agentState?.turnFailure) return;
        this.turnFailureSet = false;
        this.updateAgentState((state) => {
            if (!state.turnFailure) return state;
            const { turnFailure: _cleared, ...rest } = state;
            return { ...rest, turnFailure: null };
        });
    }

    private turnFailureSet = false;

    /**
     * B-953: the Codex thread's goal (`/goal`), null once cleared. Written only
     * when it changed — token accounting notifies many times a turn.
     */
    setCodexGoal(goal: import('@slopus/happy-wire').CodexGoal | null): void {
        const current = this.agentState?.codexGoal ?? null;
        if (!goal && !current) return;
        if (goal && current && goal.objective === current.objective && goal.status === current.status
            && goal.tokenBudget === current.tokenBudget && goal.tokensUsed === current.tokensUsed) return;
        this.updateAgentState((state) => ({ ...state, codexGoal: goal }));
    }

    /** B-963: context occupancy of the Codex thread; the caller spaces the writes. */
    setCodexContextUsage(usage: import('@slopus/happy-wire').CodexContextUsage | null): void {
        if (!usage && !this.agentState?.codexContextUsage) return;
        this.updateAgentState((state) => ({ ...state, codexContextUsage: usage }));
    }

    keepAlive(thinking: boolean, mode: 'local' | 'remote', backgroundTasks?: readonly BackgroundTaskInfo[]) {
        // B-587: a hibernating wrapper stops beating, so no beat can be
        // flushed by the server's presence batch after it went offline.
        if (this.heartbeatsMuted) return;
        this.lastHeartbeat = Date.now();
        if (process.env.DEBUG) { // too verbose for production
            logger.debug(`[API] Sending keep alive message: ${thinking}`);
        }
        this.turnReporter.observe(thinking);
        if (backgroundTasks) this.backgroundTaskReporter.observe(backgroundTasks);
        if (thinking || (backgroundTasks?.length ?? 0) > 0) this.noteActivity();
        this.socket.volatile.emit('session-alive', {
            sid: this.sessionId,
            time: Date.now(),
            thinking,
            mode,
            ...(backgroundTasks ? { backgroundTasks: backgroundTasks.length } : {}),
        });
    }

    /**
     * B-309: push one live stream frame (thinking/text delta or progress) to
     * this account's web clients.
     *
     * Encrypted with the SESSION key and relayed without being stored —
     * clipboard-push's shape, for clipboard-push's reasons: the relay must not
     * be able to read thinking text, and the session id is stamped by the
     * server from the authenticated connection rather than trusted from here.
     *
     * `volatile` on purpose. A draft that misses the wire while disconnected
     * is worth nothing — the persisted message is still coming, and replaying
     * stale deltas after a reconnect would paint text that has already landed.
     */
    sendStreamFrame(frame: SessionStreamFrame) {
        if (!this.socket.connected) return;
        try {
            this.socket.volatile.emit('session-stream', {
                // The frame object, NOT a JSON string: `encrypt` serializes
                // internally, so pre-stringifying would double-encode and
                // escape every quote in the streamed text.
                payload: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, frame)),
                enc: true,
            });
        } catch (error) {
            // A dropped draft is cosmetic; never let it surface into the turn.
            logger.debug(`[API] Failed to relay stream frame: ${error}`);
        }
    }

    /**
     * Send session death message
     */
    sendSessionDeath() {
        this.socket.emit('session-end', { sid: this.sessionId, time: Date.now() });
    }

    /**
     * Push text to the clipboard of every web client the user has open.
     * Encrypted with the SESSION key (same primitive the message stream uses,
     * proven to interop with the web's SessionEncryption.decryptRaw); the
     * server relays it to the user's web clients without reading it.
     * Returns delivery info for the MCP tool to report back to the model.
     */
    pushClipboard(text: string): { delivered: boolean; truncated: boolean; totalBytes: number } {
        const prepared = prepareClipboardText(text);
        const history = prepareClipboardHistoryText(text);
        if (!this.socket.connected) {
            return { delivered: false, truncated: prepared.truncated, totalBytes: prepared.totalBytes };
        }
        this.socket.emit('clipboard-push', {
            payload: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, prepared.text)),
            enc: true,
            historyPayload: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, history.text)),
            historyTruncated: history.truncated,
            truncated: prepared.truncated,
            totalBytes: prepared.totalBytes
        });
        return { delivered: true, truncated: prepared.truncated, totalBytes: prepared.totalBytes };
    }

    /**
     * B-131: ask every web client the user has open to preview a file.
     *
     * Only the PATH travels — encrypted with the session key exactly like
     * clipboard-push. The web client then reads the file over the existing
     * machine-level fs-read RPC. Two reasons: it adds no new file access
     * (fs-read is already exposed) and it keeps the relay payload tiny, so
     * large files / images / PDFs ride the existing chunked read instead of
     * the 1MB relay cap.
     *
     * The path is encrypted rather than sent in the clear because every other
     * payload on this channel is (clipboard, fs RPC) — and a path leaks
     * project/client names and directory structure.
     */
    pushFilePreview(path: string, mode: 'file' | 'diff' = 'file', intent?: 'download'): { delivered: boolean; error?: string } {
        if (!this.socket.connected) {
            return { delivered: false, error: 'not connected to the server' };
        }
        this.socket.emit('file-preview-push', {
            payload: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, path)),
            enc: true,
            mode,
            // B-562: only present for downloads, so a plain preview keeps the old wire shape.
            ...(intent ? { intent } : {}),
        });
        return { delivered: true };
    }

    private emitClaudeUsageReport() {
        const resultTokens = this.claudeResultLastRaw
            ? addUsageDimensions(this.claudeResultOffset.tokens, this.claudeResultLastRaw.tokens)
            : this.claudeResultOffset.tokens;
        let total = resultTokens.total + this.claudeAnonAssistantTotals.total;
        let input = (resultTokens.input ?? 0) + this.claudeAnonAssistantTotals.input;
        let output = (resultTokens.output ?? 0) + this.claudeAnonAssistantTotals.output;
        let cache_creation = (resultTokens.cache_creation ?? 0) + this.claudeAnonAssistantTotals.cache_creation;
        let cache_read = (resultTokens.cache_read ?? 0) + this.claudeAnonAssistantTotals.cache_read;
        const reasoning = resultTokens.reasoning;
        let costTotal = this.claudeResultOffset.costTotal + (this.claudeResultLastRaw?.costTotal ?? 0) + this.claudeAnonAssistantTotals.costTotal;
        let costInput = this.claudeResultOffset.costInput + (this.claudeResultLastRaw?.costInput ?? 0) + this.claudeAnonAssistantTotals.costInput;
        let costOutput = this.claudeResultOffset.costOutput + (this.claudeResultLastRaw?.costOutput ?? 0) + this.claudeAnonAssistantTotals.costOutput;

        for (const entry of this.claudeAssistantUsageById.values()) {
            total += entry.total;
            input += entry.input;
            output += entry.output;
            cache_creation += entry.cache_creation;
            cache_read += entry.cache_read;
            costTotal += entry.costTotal;
            costInput += entry.costInput;
            costOutput += entry.costOutput;
        }

        // One cumulative upsert per Happy session prevents the account-level
        // UsageReport quota from growing with every Claude API call.
        const usageReport = {
            // Keep the legacy key so upgrading replaces the old last-call row
            // instead of making old + new clients double-count one session.
            key: 'claude-session',
            sessionId: this.sessionId,
            tokens: {
                total,
                input,
                output,
                cache_creation,
                cache_read,
                ...(reasoning !== undefined && reasoning > 0 ? { reasoning } : {}),
            },
            cost: {
                total: costTotal,
                input: costInput,
                output: costOutput,
            }
        };
        logger.debugLargeJson('[SOCKET] Sending usage data:', usageReport);
        this.socket.emit('usage-report', usageReport);
    }

    /**
     * Send usage data to the server (per-message assistant usage, deduplicated
     * by message.id so multi-block responses never double-count; a later block
     * with a higher output/total count updates the existing entry in place).
     */
    sendUsageData(usage: Usage, model?: string, eventId?: string) {
        if (eventId && this.claudeFinalizedAssistantIds.has(eventId)) return;

        const cacheCreation = usage.cache_creation_input_tokens || 0;
        const cacheRead = usage.cache_read_input_tokens || 0;
        const totalTokens = usage.input_tokens + usage.output_tokens + cacheCreation + cacheRead;
        const costs = calculateCost(usage, model);

        if (eventId) {
            const existing = this.claudeAssistantUsageById.get(eventId);
            if (existing) {
                if (usage.output_tokens <= existing.output && totalTokens <= existing.total) return;
            }
            this.claudeAssistantUsageById.set(eventId, {
                total: totalTokens,
                input: usage.input_tokens,
                output: usage.output_tokens,
                cache_creation: cacheCreation,
                cache_read: cacheRead,
                costTotal: costs.total,
                costInput: costs.input,
                costOutput: costs.output,
            });
        } else {
            this.claudeAnonAssistantTotals.total += totalTokens;
            this.claudeAnonAssistantTotals.input += usage.input_tokens;
            this.claudeAnonAssistantTotals.output += usage.output_tokens;
            this.claudeAnonAssistantTotals.cache_creation += cacheCreation;
            this.claudeAnonAssistantTotals.cache_read += cacheRead;
            this.claudeAnonAssistantTotals.costTotal += costs.total;
            this.claudeAnonAssistantTotals.costInput += costs.input;
            this.claudeAnonAssistantTotals.costOutput += costs.output;
        }

        this.emitClaudeUsageReport();
    }

    /**
     * B-1084: Reconcile authoritative cumulative Claude SDK `result.modelUsage`
     * at turn end. Replaces pending in-turn assistant estimates so real final
     * output_tokens, subagent calls, and SDK total_cost_usd are recorded.
     */
    sendClaudeResultUsage(modelUsage: unknown, totalCostUsd?: number): boolean {
        const parsed = fromClaudeModelUsage(modelUsage, totalCostUsd);
        if (!parsed) return false;

        if (this.claudeResultLastRaw && parsed.tokens.total < this.claudeResultLastRaw.tokens.total) {
            this.claudeResultOffset.tokens = addUsageDimensions(this.claudeResultOffset.tokens, this.claudeResultLastRaw.tokens);
            this.claudeResultOffset.costTotal += this.claudeResultLastRaw.costTotal;
            this.claudeResultOffset.costInput += this.claudeResultLastRaw.costInput;
            this.claudeResultOffset.costOutput += this.claudeResultLastRaw.costOutput;
        }
        this.claudeResultLastRaw = {
            tokens: parsed.tokens,
            costTotal: parsed.cost.total,
            costInput: parsed.cost.input,
            costOutput: parsed.cost.output,
        };

        for (const id of this.claudeAssistantUsageById.keys()) {
            this.claudeFinalizedAssistantIds.add(id);
        }
        this.claudeAssistantUsageById.clear();
        this.claudeAnonAssistantTotals = {
            total: 0, input: 0, output: 0, cache_creation: 0, cache_read: 0,
            costTotal: 0, costInput: 0, costOutput: 0,
        };

        this.emitClaudeUsageReport();
        return true;
    }

    /**
     * Save a provider's cumulative session usage under one upsert key.
     * B-1084: accumulates per-turn events (`usageScope: 'turn'`, e.g. ACP
     * PromptResponse.usage) instead of overwriting prior turns, merges
     * session-cumulative events monotonically across resets, and forwards
     * provider-reported USD cost (e.g. Pi `get_session_stats`) when present.
     */
    sendAgentUsageSnapshot(agent: string, rawUsage: unknown): boolean {
        const normalized = normalizeAgentUsage(rawUsage);
        if (!normalized) return false;
        const key = `usage:${usageAgentKey(agent)}:session`;
        const scope = extractAgentUsageScope(rawUsage);
        const reportedCost = extractAgentUsageCost(rawUsage);

        let tokens: UsageDimensions;
        let costTotal = 0;
        if (scope === 'turn') {
            const prev = this.agentTurnUsageTotals.get(key);
            tokens = addUsageDimensions(prev?.tokens, normalized);
            costTotal = (prev?.costTotal ?? 0) + (reportedCost ?? 0);
            this.agentTurnUsageTotals.set(key, { tokens, costTotal });
        } else {
            let state = this.agentSessionUsageStates.get(key);
            if (!state) {
                state = createMonotonicUsageState();
                this.agentSessionUsageStates.set(key, state);
            }
            const merged = mergeMonotonicUsage(state, normalized, reportedCost ?? 0);
            tokens = merged.tokens;
            costTotal = merged.costTotal;
        }

        const usageReport = {
            key,
            sessionId: this.sessionId,
            tokens,
            cost: { total: costTotal },
        };
        logger.debugLargeJson('[SOCKET] Sending agent usage snapshot:', usageReport);
        this.socket.emit('usage-report', usageReport);
        return true;
    }

    // Read only for an actual browser task, using this session's own login.
    // A paired CLI need not possess the owner's account decryption key.
    readonly readBrowserTarget = () => readBrowserPreference(configuration.serverUrl, this.token, configuration.currentCliVersion);

    readonly callBrowserMachine: BrowserRpc = (machine, request) => browserRpc(this.token, machine, request);

    /**
     * Returns the latest session metadata known to the client.
     */
    getMetadata(): Metadata | null {
        return this.metadata;
    }

    /**
     * Returns the latest agent state known to the client (requests,
     * controlledByUser, etc.). Used by the notification producer to classify
     * turn-end events.
     */
    getAgentState(): AgentState | null {
        return this.agentState;
    }

    /**
     * Update session metadata
     * @param handler - Handler function that returns the updated metadata
     */
    suppressNextArchiveSignal() {
        this.ignoreArchiveSignal = true;
    }

    skipExistingMessages() {
        this.skipInitialMessages = true;
    }

    /**
     * B-544: the newest `limit` session records, decrypted, ascending seq.
     * Read-only (no routing, no lastSeq change) — rewind reconcile reads the
     * durable log with it. Undecryptable records come back with `body: null`.
     */
    async readLogTail(limit: number): Promise<Array<{ seq: number; localId: string | null; body: unknown }>> {
        const response = await axios.get<V3GetSessionMessagesResponse>(
            `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
            { params: { before_seq: 2147483647, limit }, headers: this.authHeaders(), timeout: 30_000 },
        );
        const messages = Array.isArray(response.data.messages) ? [...response.data.messages].reverse() : [];
        return messages.map((message) => {
            let body: unknown = null;
            if (message.content?.t === 'encrypted') {
                try { body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c)); } catch { body = null; }
            }
            return { seq: message.seq, localId: message.localId ?? null, body };
        });
    }

    updateMetadata(handler: (metadata: Metadata) => Metadata) {
        void this.writeMetadata(handler);
    }

    /**
     * B-587: the same write, awaitable with a ceiling — the hibernation stamp
     * must land before `session-end`. Resolves false on timeout (the write
     * itself keeps retrying in the background, exactly like updateMetadata).
     */
    async updateMetadataAndWait(handler: (metadata: Metadata) => Metadata, timeoutMs = 10_000): Promise<boolean> {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
        try {
            return await Promise.race([this.writeMetadata(handler).then(() => true as const), timeout]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    private writeMetadata(handler: (metadata: Metadata) => Metadata): Promise<void> {
        return this.metadataLock.inLock(async () => {
            // B-307: consecutive RATE refusals for this one write. The enclosing
            // backoff retries within a second and never gives up — correct for a
            // dropped packet, an amplifier against an account-wide bucket.
            let rateRefusals = 0;
            await backoff(async () => {
                let updated = handler(this.metadata!); // Weird state if metadata is null - should never happen but here we are
                const answer = await this.socket.emitWithAck('update-metadata', { sid: this.sessionId, expectedVersion: this.metadataVersion, metadata: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, updated)) });
                if (answer.result === 'success') {
                    this.metadata = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata));
                    this.metadataVersion = answer.version;
                    rateRefusals = 0;
                } else if (answer.result === 'version-mismatch') {
                    if (answer.version > this.metadataVersion) {
                        this.metadataVersion = answer.version;
                        this.metadata = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata));
                    }
                    throw new Error('Metadata version mismatch');
                } else if (answer.result === 'error') {
                    if (isRateQuotaCode(answer.error)) {
                        rateRefusals += 1;
                        await pauseForRateQuota({
                            label: 'session metadata',
                            code: answer.error,
                            attempt: rateRefusals,
                            sleep: delay,
                            log: (message) => logger.debug(message),
                        });
                    }
                    throw new Error('Metadata update failed');
                }
            });
        });
    }

    /**
     * Update session agent state
     * @param handler - Handler function that returns the updated agent state
     */
    updateAgentState(handler: (metadata: AgentState) => AgentState) {
        logger.debugLargeJson('Updating agent state', this.agentState);
        this.agentStateLock.inLock(async () => {
            let rateRefusals = 0; // B-307, same reasoning as updateMetadata
            await backoff(async () => {
                let updated = handler(this.agentState || {});
                const answer = await this.socket.emitWithAck('update-state', { sid: this.sessionId, expectedVersion: this.agentStateVersion, agentState: updated ? encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, updated)) : null });
                if (answer.result === 'success') {
                    this.agentState = answer.agentState ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.agentState)) : null;
                    this.agentStateVersion = answer.version;
                    rateRefusals = 0;
                    // B-587: a pending approval/question is activity.
                    if (Object.keys(this.agentState?.requests ?? {}).length > 0) this.noteActivity();
                    logger.debug('Agent state updated', this.agentState);
                } else if (answer.result === 'version-mismatch') {
                    if (answer.version > this.agentStateVersion) {
                        this.agentStateVersion = answer.version;
                        this.agentState = answer.agentState ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.agentState)) : null;
                    }
                    throw new Error('Agent state version mismatch');
                } else if (answer.result === 'error') {
                    // A transient server/transaction failure must not silently
                    // drop the newest state (notably permission requests).
                    // Throw so the enclosing backoff retries the same reducer
                    // against the last acknowledged version.
                    // B-307: a RATE refusal is not transient on that timescale —
                    // still retry (dropping a permission request is worse), but
                    // on the bucket's own timescale, not the packet-loss one.
                    if (isRateQuotaCode(answer.error)) {
                        rateRefusals += 1;
                        await pauseForRateQuota({
                            label: 'session agent state',
                            code: answer.error,
                            attempt: rateRefusals,
                            sleep: delay,
                            log: (message) => logger.debug(message),
                        });
                    }
                    throw new Error('Agent state update failed');
                }
            });
        });
    }

    /**
     * Wait for socket buffer to flush
     */
    async flush(): Promise<void> {
        await Promise.race([
            this.sendSync.invalidateAndAwait(),
            delay(10000)
        ]);
        if (!this.socket.connected) {
            return;
        }
        return new Promise((resolve) => {
            this.socket.emit('ping', () => {
                resolve();
            });
            setTimeout(() => {
                resolve();
            }, 10000);
        });
    }

    /** B-864: set once the server handed this session to a newer wrapper process. */
    private supersededAt: number | null = null;

    get superseded(): boolean {
        return this.supersededAt !== null;
    }

    private markSuperseded(notice: SessionSupersededNotice | null): void {
        if (this.supersededAt !== null) return;
        this.supersededAt = Date.now();
        const by = notice?.by ? ` by a wrapper started at ${new Date(notice.by.startedAt).toISOString()}${notice.by.happyClient ? ` (${notice.by.happyClient})` : ''}` : ' by a newer wrapper';
        const message = `Session ${this.sessionId} was taken over${by}; this process (pid ${process.pid}) stops driving it.`;
        logger.debug(`[API] [SUPERSEDED] ${message}`);
        console.error(message);
        // Held, never routed: whatever still arrives belongs to the successor.
        this.inboundFrozen = true;
        void this.close();
        this.emit('superseded', notice);
    }

    async close() {
        logger.debug('[API] socket.close() called');
        this.closedByClient = true;
        this.promptQueueDrain?.close();
        this.sendSync.stop();
        this.receiveSync.stop();
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            this.reconnectInterval = null;
        }
        this.socket.close();
        this.relaySocket?.close();
        this.relaySocket = null;
    }

    /**
     * B-854: set by close(). The socket's own `disconnect` ("io client
     * disconnect") must not reconnect a client its owner closed: a runner that
     * ends without `process.exit` (ACP) stayed alive on that socket — still
     * "active" for the daemon and the web, with no loop to run anything.
     */
    private closedByClient = false;

    private startSmartReconnect() {
        if (this.closedByClient) return;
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
                logger.debug('[API] Still not ready to reconnect');
                return;
            }
            logger.debug(decision === 'force'
                ? '[API] Still not ready after repeated checks — forcing a reconnect attempt'
                : '[API] Attempting reconnect');
            // B-543: never stack a second CONNECT on a pending one.
            connectGuarded(this.socket, 'reconnect-interval', guardOptions);
        }, 3000);

        if (shouldReconnect()) {
            logger.debug('[API] Network up + lid open — reconnecting in 1s');
            setTimeout(() => { connectGuarded(this.socket, 'reconnect-soon', guardOptions); }, 1000);
        }
    }
}
