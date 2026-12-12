import { connectionDiagnostics, startConnectionStage, connectionFailureOutcome, diagnosticRegion, type DiagnosticRegion } from './connectionDiagnostics';
import { fetchWithDeadline, type DeadlineRequestInit } from './requestDeadline';
import { isAuthLatched, isSocketTokenRejection, tripAuthLatch } from '@/auth/authLatch';
import { storedAccountToken } from '@/auth/authExpiry';
import { io, Socket } from 'socket.io-client';
import { AppState, Platform } from 'react-native';
import { getHappyClientId } from './happyClientId';
import { TokenStorage } from '@/auth/tokenStorage';
import { Encryption } from './encryption/encryption';
import { storage } from './storage';
import { ReleaseDrainNoticeSchema, type RelayAssignment, type ReleaseDrainNotice } from '@slopus/happy-wire';
import { discoverRelay } from './relayDiscovery';
import { isMachineRealtimeEvent, shouldIgnoreLegacyRealtime } from './machineRelayRouting';
import { decideAfterProbe, decideProbe, LIVENESS_PROBE_MS } from './socketLiveness';
import { getResumeVisibilityEpoch } from './resumeSync';
import { rpcDedupKey, RpcRateGate, RpcRateLimitedError } from './rpcRateGate';
import { OPERATOR_SESSION_METHODS, OperatorRpcError, readOperatorAck } from './operatorProtocol';

/**
 * Bound for the machineRPC relay preflight `relay-ping`. Short on purpose: it
 * exists to fail over to central FAST when the relay link is silently dead,
 * not to wait — one relay RTT is sub-100ms in practice, so 3s is generous.
 */
const RELAY_PREFLIGHT_MS = 3_000;
/** B-513: a relay delivery ack slower than this falls back to central HTTP (localId dedupes). */
const SESSION_DELIVERY_ACK_MS = 1_500;

// B-823: its own module so the boot prefetch (sessionListPrefetch.ts) can send it without loading the socket.
export { getHappyClientId } from './happyClientId';

/**
 * Compute the current "active" or "background" state for the current platform.
 * Mobile uses AppState. Web/desktop uses document.visibilityState + window focus —
 * "active" means the tab is visible AND has focus, so a backgrounded tab or an
 * unfocused window correctly counts as background and won't suppress mobile pushes.
 */
export function getCurrentAppState(): 'active' | 'background' {
    if (Platform.OS === 'web') {
        if (typeof document === 'undefined') {
            return 'active';
        }
        const visible = document.visibilityState === 'visible';
        const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
        return visible && focused ? 'active' : 'background';
    }
    return AppState.currentState === 'active' ? 'active' : 'background';
}

//
// Types
//

export interface SyncSocketConfig {
    endpoint: string;
    token: string;
}

export interface SyncSocketState {
    isConnected: boolean;
    connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
    lastError: Error | null;
}

export type SyncSocketListener = (state: SyncSocketState) => void;

export type MachineRelayStatus = {
    transport: 'legacy' | 'regional';
    state: 'connecting' | 'connected' | 'fallback';
    relayId?: string;
    region?: string;
    rttMs?: number;
};

export type LivenessResult = 'alive' | 'reconnected' | 'skipped';
export type ManualReconnectResult = 'connected' | 'offline' | 'unavailable' | 'handover' | 'refused' | 'failed' | 'timeout';

const MANUAL_RECONNECT_TIMEOUT_MS = 12_000;

export type SessionDeliveryResult = {
    ok: boolean;
    messages?: Array<{
        id: string;
        seq: number;
        localId: string | null;
        createdAt: number;
        updatedAt: number;
    }>;
    error?: string;
};

//
// Main Class
//

class ApiSocket {

    // State
    private socket: Socket | null = null;
    private config: SyncSocketConfig | null = null;
    private encryption: Encryption | null = null;
    private messageHandlers: Map<string, Set<(data: any) => void>> = new Map();
    private reconnectedListeners: Set<() => void | Promise<void>> = new Set();
    private recoveredListeners: Set<() => void> = new Set();
    private livenessInFlight: Promise<LivenessResult> | null = null;
    private livenessEpoch = -1;
    private manualReconnectInFlight: Promise<ManualReconnectResult> | null = null;
    private manualReconnectGeneration = 0;
    /**
     * B-803b: resume epoch in which the control socket's current connect
     * attempt began — at connect(), or when the manager's reconnect loop
     * started or moved on (disconnect, connect_error).
     */
    private connectAttemptEpoch = -1;
    private livenessAfterHandover = false;
    private statusListeners: Set<(status: 'disconnected' | 'connecting' | 'connected' | 'error') => void> = new Set();
    private currentStatus: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
    private relaySockets = new Map<string, Socket>();
    private relayConnecting = new Map<string, Promise<Socket | null>>();
    private relayRetryAfter = new Map<string, number>();
    private relayStatuses = new Map<string, MachineRelayStatus>();
    private relayStatusListeners = new Set<(machineId: string, status: MachineRelayStatus) => void>();
    private sessionRelayRetryAfter = new Map<string, number>();
    private handoverInFlight: Promise<void> | null = null;

    //
    // Initialization
    //

    initialize(config: SyncSocketConfig, encryption: Encryption) {
        connectionDiagnostics.configure({ ...config, client: getHappyClientId() });
        this.config = config;
        this.encryption = encryption;
        this.connect();
    }

    //
    // Connection Management
    //

    connect() {
        if (!this.config || this.socket) {
            return;
        }
        // B-490: a rejected token must not keep a reconnect loop alive.
        if (isAuthLatched()) {
            return;
        }

        connectionDiagnostics.configure({ ...this.config, client: getHappyClientId() });
        this.updateStatus('connecting');

        this.socket = this.createControlSocket();
        this.connectAttemptEpoch = getResumeVisibilityEpoch();

        this.setupEventHandlers(this.socket);
    }

    private createControlSocket(handover?: ReleaseDrainNotice): Socket {
        return io(this.config!.endpoint, {
            path: '/v1/updates',
            // Function form: socket.io re-evaluates it on EVERY connect, so a
            // reconnect (forced or automatic) carries the current focus state
            // and token instead of the values captured when the manager was
            // created. The server reads the same `handshake.auth` shape.
            auth: (cb) => cb({
                token: this.config!.token,
                clientType: 'user-scoped' as const,
                happyClient: getHappyClientId(),
                appState: getCurrentAppState(),
                // B-974 (DESIGN r5, server #1013): this Web understands plugin updates — the server
                // pushes plugin-install / plugin-widget / plugin attention items only to clients that ask.
                include: 'plugin',
                ...(handover ? { handoverEpoch: handover.epoch } : {}),
            }),
            ...(handover ? { query: { vh_slot: handover.candidateSlot }, forceNew: true } : {}),
            // Allow HTTP long-polling fallback (+ try every transport on the
            // first attempt) so the socket still connects when wss is blocked by
            // a proxy/VPN (e.g. Clash TUN) — websocket-only would silently hang.
            transports: ['websocket', 'polling'],
            tryAllTransports: true,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 5000,
            reconnectionAttempts: Infinity,
            ...(handover ? { autoConnect: false } : {}),
        });
    }

    disconnect() {
        connectionDiagnostics.configure(null);
        if (this.socket) {
            this.socket.disconnect();
            this.socket = null;
        }
        for (const socket of this.relaySockets.values()) socket.disconnect();
        this.relaySockets.clear();
        this.relayConnecting.clear();
        this.relayRetryAfter.clear();
        this.sessionRelayRetryAfter.clear();
        this.updateStatus('disconnected');
    }

    //
    // Listener Management
    //

    /** A returned promise holds a release handover until it settles (B-812: the candidate's sync-hello). */
    onReconnected = (listener: () => void | Promise<void>) => {
        this.reconnectedListeners.add(listener);
        return () => this.reconnectedListeners.delete(listener);
    };

    /**
     * `connect` with `socket.recovered === true` (connectionStateRecovery
     * replayed the server-side gap). onReconnected deliberately does NOT fire
     * then — but events emitted into the dead link BEFORE the server noticed
     * the disconnect were never delivered and are not in the replay, so the
     * current view still needs a bounded refetch. Spec §C.
     */
    onRecovered = (listener: () => void) => {
        this.recoveredListeners.add(listener);
        return () => this.recoveredListeners.delete(listener);
    };

    onStatusChange = (listener: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void) => {
        this.statusListeners.add(listener);
        // Immediately notify with current status
        listener(this.currentStatus);
        return () => this.statusListeners.delete(listener);
    };

    onMachineRelayStatus = (listener: (machineId: string, status: MachineRelayStatus) => void) => {
        this.relayStatusListeners.add(listener);
        return () => { this.relayStatusListeners.delete(listener); };
    };

    getMachineRelayStatus(machineId: string): MachineRelayStatus {
        return this.relayStatuses.get(machineId) ?? { transport: 'legacy', state: 'fallback' };
    }

    //
    // Message Handling
    //

    onMessage(event: string, handler: (data: any) => void) {
        let handlers = this.messageHandlers.get(event);
        if (!handlers) {
            handlers = new Set();
            this.messageHandlers.set(event, handlers);
        }
        handlers.add(handler);
        return () => this.offMessage(event, handler);
    }

    offMessage(event: string, handler: (data: any) => void) {
        const handlers = this.messageHandlers.get(event);
        if (!handlers) return;
        handlers.delete(handler);
        if (handlers.size === 0) this.messageHandlers.delete(event);
    }

    /**
     * RPC 超时（B-138）。此前两条 RPC 路径都用**裸 `emitWithAck`（无 timeout）**，
     * server 一旦不应答就是永久 pending —— UI 一直转圈而不是报错。所有 fs 操作、
     * 终端 open/list 都吃这个洞。
     *
     * 两个值刻意不同：machine RPC 全是 fs-list / fs-read / 终端操作，都该是秒级；
     * session RPC 会跑 bash，可以合法地跑几分钟，所以给一个宽松但**有界**的上限
     * ——重点不是卡得紧，是不能无限等。
     */
    static readonly MACHINE_RPC_TIMEOUT_MS = 60_000;
    static readonly SESSION_RPC_TIMEOUT_MS = 300_000;

    /**
     * T-014: one gate for every RPC emit. A server rate refusal closes the
     * refused ROUTE (control socket, or one machine's relay) for the server's
     * `retryAfterMs`; calls arriving meanwhile wait there (identical ones
     * collapse), get released paced, and the incident is announced once per
     * window. Policy and reasons in rpcRateGate.ts. The UI notice is wired by
     * sync.ts (`installRpcRateLimitNotice`): this module must stay free of
     * `@/text` / `@/ui` imports — their load chain touches localStorage and
     * breaks every node-side test that imports apiSocket.
     */
    readonly rpcGate = new RpcRateGate();

    private static readonly CONTROL_ROUTE = 'control';
    private static relayRoute(machineId: string): string { return `relay:${machineId}`; }

    /**
     * RPC call for sessions - uses session-specific encryption
     */
    async sessionRPC<R, A>(sessionId: string, method: string, params: A, opts?: { timeoutMs?: number }): Promise<R> {
        // B-619: a session shared WITH me has no RPC path at all (the server never
        // routes it, the UI hides every RPC-backed control). Fail here, before any
        // relay discovery, so a stray hook cannot start diagnostics against a
        // machine this account does not own (422 diagnostics_target_unavailable).
        const share = storage.getState().sessions[sessionId]?.share;
        if (share) {
            // B-867: an operator grantee reaches the allowlisted session methods
            // through the server broker (session key only, never the machine's).
            if (share.role === 'driver' && share.operate === true && OPERATOR_SESSION_METHODS.has(method)) {
                return this.operatorRPC<R, A>(sessionId, method, params, opts);
            }
            throw new Error(`Session ${sessionId} is shared with this account: RPC '${method}' is owner-only`);
        }
        const sessionEncryption = this.encryption!.getSessionEncryption(sessionId);
        if (!sessionEncryption) {
            throw new Error(`Session encryption not found for ${sessionId}`);
        }
        
        const encryptedParams = await sessionEncryption.encryptRaw(params);
        const machineId = storage.getState().sessions[sessionId]?.metadata?.machineId;
        const relayAllowed = typeof machineId === 'string' && (this.sessionRelayRetryAfter.get(sessionId) ?? 0) <= Date.now();
        const relayCandidate = relayAllowed ? await this.ensureMachineRelay(machineId) : null;
        // Re-check right before emitting: a relay that died between
        // ensureMachineRelay and here (resume liveness probe closing it, or a
        // ping-expired close) would park the packet in its sendBuffer forever
        // (`reconnection: false`) until the ack timer fires. Nothing has been
        // sent yet, so routing to control instead cannot double-execute.
        let relaySocket = relayCandidate?.connected ? relayCandidate : null;
        // B-527: the same preflight as machineRPC. A relay socket can be
        // `connected` yet dead end-to-end; without the probe a session RPC
        // parked there for the full SESSION_RPC_TIMEOUT_MS (5 min) — the
        // background-task × and the runtime dialog just spun (2026-10-02, the
        // tab's relay socket died one-way after the release; a fresh tab
        // worked at once). Nothing is emitted yet, so central cannot double-run.
        if (relaySocket && typeof machineId === 'string' && !(await this.relayPreflightOk(machineId, relaySocket))) {
            relaySocket = null;
        }
        const scopedMethod = `${sessionId}:${method}`;
        const callCentral = () => this.rpcGate.run(
            ApiSocket.CONTROL_ROUTE,
            rpcDedupKey(ApiSocket.CONTROL_ROUTE, scopedMethod, params),
            () => this.socket!
                .timeout(opts?.timeoutMs ?? ApiSocket.SESSION_RPC_TIMEOUT_MS)
                .emitWithAck('rpc-call', {
                    method: scopedMethod,
                    params: encryptedParams,
                }),
        );
        let result: any;
        if (relaySocket) {
            const relayRoute = ApiSocket.relayRoute(machineId as string);
            try {
                result = await this.rpcGate.run(
                    relayRoute,
                    rpcDedupKey(relayRoute, scopedMethod, params),
                    () => relaySocket
                        .timeout(opts?.timeoutMs ?? ApiSocket.SESSION_RPC_TIMEOUT_MS)
                        .emitWithAck('session-rpc-call', {
                            sessionId,
                            method: scopedMethod,
                            params: encryptedParams,
                        }),
                );
                if (!result?.ok && result?.error === 'Session unavailable') {
                    // The relay proved there was no runner to receive the
                    // request, so central fallback cannot double-execute it.
                    this.sessionRelayRetryAfter.set(sessionId, Date.now() + 30_000);
                    result = await callCentral();
                } else if (!result?.ok) {
                    throw new Error(result?.error || 'Regional session RPC failed');
                }
            } catch (error) {
                // A rate refusal is the ACCOUNT's budget, not this relay's
                // health: the request never reached the runner, and the central
                // socket meters the same account plus its own per-socket bucket.
                // Moving the traffic there is how the T-014 measurement saw one
                // refusal cascade into the second limiter. Keep the relay, let
                // the gate hold the route, surface the error.
                if (error instanceof RpcRateLimitedError) throw error;
                // The runner may have completed a mutating RPC even if its ack
                // was lost. Never replay the same call over control; put only
                // subsequent explicit calls on the compatibility path.
                // Only when this relay socket is still the current one: a
                // forced relay rebuild rejects in-flight acks synchronously and
                // must not re-arm the cooldown it just cleared.
                if (this.relaySockets.get(machineId as string) === relaySocket) {
                    this.sessionRelayRetryAfter.set(sessionId, Date.now() + 30_000);
                }
                throw error;
            }
        } else {
            result = await callCentral();
        }
        
        if (result.ok) {
            return await sessionEncryption.decryptRaw(result.result) as R;
        }
        // Keep the server's reason: 'RPC method not available' vs. a rate
        // refusal vs. a timeout are different things to a caller, and the old
        // constant string hid all of them behind one message.
        throw new Error(typeof result?.error === 'string' && result.error ? result.error : 'RPC call failed');
    }

    /**
     * B-878: one acknowledged event on the CENTRAL socket (never a relay) —
     * the terminal share broker lives on the server only. `offline` = no
     * connected socket; `no_ack` = nothing answered in time (an old server has
     * no handler for the event and never acks).
     */
    async centralEmitWithAck(event: string, payload: unknown, timeoutMs: number): Promise<{ ok: true; ack: unknown } | { ok: false; reason: 'offline' | 'no_ack' }> {
        const socket = this.socket;
        if (!socket?.connected) return { ok: false, reason: 'offline' };
        try {
            return { ok: true, ack: await socket.timeout(timeoutMs).emitWithAck(event, payload) };
        } catch {
            return { ok: false, reason: this.socket === socket && socket.connected ? 'no_ack' : 'offline' };
        }
    }

    /**
     * B-867: one call to the server's operator broker. Params and result are
     * sealed with the SESSION key (same format as sessionRPC); the broker
     * re-checks the grant and forwards with the owner's keys. Central socket
     * only — the regional relay has no grant database and no revoke path.
     * Errors carry the broker's stable code (OperatorRpcError), never params.
     */
    async operatorRPC<R, A>(sessionId: string, op: string, params: A, opts?: { timeoutMs?: number }): Promise<R> {
        const sessionEncryption = this.encryption!.getSessionEncryption(sessionId);
        if (!sessionEncryption) throw new OperatorRpcError('not_operator');
        const socket = this.socket;
        if (!socket?.connected) throw new OperatorRpcError('machine_offline');
        const encryptedParams = await sessionEncryption.encryptRaw(params);
        let ack: unknown;
        try {
            ack = await socket
                .timeout(opts?.timeoutMs ?? (op.startsWith('terminal.') ? ApiSocket.MACHINE_RPC_TIMEOUT_MS : ApiSocket.SESSION_RPC_TIMEOUT_MS))
                .emitWithAck('operator-rpc', { sessionId, op, params: encryptedParams });
        } catch {
            // No ack at all: a server without the broker never answers this event.
            throw new OperatorRpcError(this.socket === socket && socket.connected ? 'server_too_old' : 'machine_offline');
        }
        const read = readOperatorAck(ack);
        if (!read.ok) throw new OperatorRpcError(read.code);
        return await sessionEncryption.decryptRaw(read.result) as R;
    }

    /**
     * Deliver encrypted structured messages to the session runner through its
     * machine's regional relay. The runner durably writes the batch before it
     * acknowledges; null means the caller must use the central v3 endpoint.
     */
    async deliverSessionMessages(
        machineId: string,
        sessionId: string,
        messages: Array<{ localId: string; content: string }>,
        opts?: { onEmit?: () => void },
    ): Promise<SessionDeliveryResult | null> {
        if ((this.sessionRelayRetryAfter.get(sessionId) ?? 0) > Date.now()) return null;
        // B-513: never make a send wait for a relay to connect. Use it only if
        // it is already up; otherwise go central now and warm it for next time.
        const relaySocket = this.relaySockets.get(machineId);
        if (!relaySocket?.connected) {
            this.prepareMachineRelay(machineId);
            return null;
        }
        try {
            opts?.onEmit?.();
            const result = await relaySocket.timeout(SESSION_DELIVERY_ACK_MS).emitWithAck('session-message-deliver', {
                sessionId,
                messages,
            }) as SessionDeliveryResult;
            if (!result?.ok || !Array.isArray(result.messages)) {
                this.sessionRelayRetryAfter.set(sessionId, Date.now() + 30_000);
                return null;
            }
            this.sessionRelayRetryAfter.delete(sessionId);
            return result;
        } catch {
            // localId makes an ack-loss fallback idempotent at the central API.
            this.sessionRelayRetryAfter.set(sessionId, Date.now() + 30_000);
            return null;
        }
    }

    prepareMachineRelay(machineId: string) {
        void this.ensureMachineRelay(machineId);
    }

    /**
     * RPC call for machines - uses legacy/global encryption (for now)
     */
    async machineRPC<R, A>(machineId: string, method: string, params: A, opts?: { timeoutMs?: number; diagnosticAttemptId?: string; diagnosticEpoch?: number }): Promise<R> {
        const machineEncryption = this.encryption!.getMachineEncryption(machineId);
        if (!machineEncryption) {
            throw new Error(`Machine encryption not found for ${machineId}`);
        }

        const diagnostic = opts?.diagnosticAttemptId ? startConnectionStage('machine_rpc', machineId, opts.diagnosticAttemptId, opts.diagnosticEpoch) : null;
        let actualRegion: DiagnosticRegion = 'unknown';
        try {
        const relayCandidate = await this.ensureMachineRelay(machineId, { diagnosticAttemptId: opts?.diagnosticAttemptId, diagnosticEpoch: opts?.diagnosticEpoch });
        const encryptedParams = await machineEncryption.encryptRaw(params);
        // See sessionRPC: re-check after the async encrypt so a relay that died
        // meanwhile doesn't swallow the packet until the ack timer (10–60s).
        let relaySocket = relayCandidate?.connected ? relayCandidate : null;
        const attemptedRegion = relaySocket ? diagnosticRegion(this.getMachineRelayStatus(machineId).region) : 'unknown';
        // Preflight the relay before committing the RPC to it. A relay socket
        // can be `connected` at the ws layer yet silently dropped end-to-end
        // (proxy/VPN/half-open link) — and `ensureMachineRelay` returns a CACHED
        // socket without re-pinging, so a link that went dead after connect is
        // exactly this failure. Without the probe a bare emitWithAck parks for
        // the full MACHINE_RPC_TIMEOUT_MS (60s) — the terminal-open "timeout"
        // users see. One short relay-ping proves the round trip first; on
        // failure we retire the relay (cooldown) and take the central path,
        // which cannot double-execute because nothing has been sent yet.
        if (relaySocket && !(await this.relayPreflightOk(machineId, relaySocket, opts?.diagnosticAttemptId, opts?.diagnosticEpoch))) {
            relaySocket = null;
        }
        // Count every compatibility-path selection, including discovery errors,
        // no assignment and cooldown. This is route share, not failure rate.
        // Nothing has been emitted yet; a failed emitted RPC is never replayed.
        if (!relaySocket) diagnostic?.finish('fallback', attemptedRegion);
        actualRegion = relaySocket ? attemptedRegion : 'central';
        const scopedMethod = `${machineId}:${method}`;
        const call = (socket: Socket, route: string) => this.rpcGate.run(
            route,
            rpcDedupKey(route, scopedMethod, params),
            () => socket
                .timeout(opts?.timeoutMs ?? ApiSocket.MACHINE_RPC_TIMEOUT_MS)
                .emitWithAck('rpc-call', {
                    method: scopedMethod,
                    params: encryptedParams
                }),
        );
        let result: any;
        try {
            result = relaySocket
                ? await call(relaySocket, ApiSocket.relayRoute(machineId))
                : await call(this.socket!, ApiSocket.CONTROL_ROUTE);
            if (relaySocket && !result?.ok) throw new Error(result?.error || 'Regional relay RPC failed');
        } catch (error) {
            if (!relaySocket) throw error;
            // See sessionRPC: an account rate refusal is not relay ill-health
            // and must not retire the relay onto the (also metered) central path.
            if (error instanceof RpcRateLimitedError) throw error;
            // Cooldown + fallback only if this socket is still the current
            // relay. A forced rebuild (resume liveness) deletes the map entry
            // BEFORE closing, and its synchronous `_clearAcks` lands here — it
            // must not re-arm the 30s cooldown or overwrite the `connecting`
            // status it just published.
            const stillCurrent = this.relaySockets.get(machineId) === relaySocket;
            relaySocket.close();
            if (stillCurrent) {
                this.relaySockets.delete(machineId);
                this.relayRetryAfter.set(machineId, Date.now() + 30_000);
                this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
            }
            // The relay may have delivered a mutating RPC even when its ack was
            // lost. Retrying inside the same call could spawn/stop/write twice.
            // Fail this bounded call; the next explicit user action uses the
            // compatibility path during the cooldown.
            throw error;
        }

        if (result.ok) {
            const decoded = await machineEncryption.decryptRaw(result.result) as R;
            diagnostic?.finish('success', actualRegion);
            return decoded;
        }
        throw new Error(result.error || 'RPC call failed');
        } catch (error) {
            diagnostic?.finish(connectionFailureOutcome(error), actualRegion);
            throw error;
        }
    }

    /**
     * Sends app focus state to server for push notification routing.
     * Server uses this to suppress pushes when the mobile app is in foreground.
     */
    sendAppState(state: string) {
        this.socket?.emit('app-state', { state });
    }

    /**
     * Web resumed from background (spec `specs/2026-08-web-resume-sync.md` §B).
     * Decides in one place whether the control socket and the connected
     * regional relays are really alive, and forces exactly one
     * `disconnect(); connect()` per dead socket. Sequencing matters — see
     * socketLiveness.ts for why each step is where it is. Concurrent calls
     * share the in-flight run (one action per resume).
     */
    checkLiveness(): Promise<LivenessResult> {
        if (this.manualReconnectInFlight) return Promise.resolve('skipped');
        const epoch = getResumeVisibilityEpoch();
        if (this.livenessInFlight && this.livenessEpoch === epoch) return this.livenessInFlight;
        this.livenessEpoch = epoch;
        const run = this.runLiveness(epoch).finally(() => {
            if (this.livenessInFlight === run) this.livenessInFlight = null;
        });
        this.livenessInFlight = run;
        return run;
    }

    private isCurrentForeground(epoch: number): boolean {
        return epoch === getResumeVisibilityEpoch()
            && (typeof document === 'undefined' || document.visibilityState === 'visible');
    }

    private async runLiveness(epoch: number): Promise<LivenessResult> {
        if (!this.isCurrentForeground(epoch)) return 'skipped';
        const socket = this.socket;
        if (!socket) return 'skipped';
        const generation = this.manualReconnectGeneration;
        // Step 1: one emit. If the engine's ping deadline already passed while
        // we were frozen, socket.io-client closes it on the next microtask.
        this.sendAppState(getCurrentAppState());
        // Step 2: let that close chain (all synchronous inside one microtask) run.
        await Promise.resolve();
        if (generation !== this.manualReconnectGeneration) return 'skipped';
        // Step 3.
        const probe = decideProbe({
            connectedAfterEmit: socket.connected,
            handoverInFlight: this.handoverInFlight !== null,
            attemptFromEarlierEpoch: this.connectAttemptEpoch !== epoch,
        });
        // Relays are probed in parallel with the control socket; they don't
        // depend on its verdict (terminal output rides the relay when connected).
        const relays = this.probeRelays(epoch);
        if (probe === 'reconnect') {
            // B-803b: still connecting on a handshake (or backoff) begun while
            // hidden — likely on a dead path; open a fresh attempt now.
            if (this.isVerboseLogging()) console.log('🔌 SyncSocket: stale connect attempt on resume — reconnecting now');
            this.forceReconnect(socket);
            await relays;
            return 'reconnected';
        }
        if (probe === 'skip') {
            if (this.handoverInFlight) this.livenessAfterHandover = true;
            await relays;
            return 'skipped';
        }
        // Step 4: `ping` with NO payload — the server handler's first argument
        // is the ack callback (pingHandler.ts), a payload would shift it.
        let acked = false;
        try {
            await socket.timeout(LIVENESS_PROBE_MS).emitWithAck('ping');
            acked = true;
        } catch {
            acked = false;
        }
        // Step 5: re-validate before acting — a queued `close` may have
        // rejected the ack via _clearAcks, and the manager is then already
        // reconnecting; disconnecting again would kill its own attempt.
        if (generation !== this.manualReconnectGeneration) {
            await relays;
            return 'skipped';
        }
        const decision = decideAfterProbe({
            acked,
            sameSocket: this.socket === socket,
            connected: socket.connected,
            handoverInFlight: this.handoverInFlight !== null,
        });
        let result: LivenessResult = 'skipped';
        if (decision === 'alive') {
            result = 'alive';
        } else if (decision === 'reconnect' && this.isCurrentForeground(epoch)) {
            if (this.isVerboseLogging()) console.log('🔌 SyncSocket: liveness probe failed — forcing reconnect');
            // `disconnect()` clears the manager's backoff state and rejects
            // in-flight acks (never replayed: a daemon may have executed the
            // call). `connect()` opens immediately; the resulting `connect`
            // carries recovered=false → onReconnected does the full refetch.
            this.forceReconnect(socket);
            result = 'reconnected';
        }
        await relays;
        return result;
    }

    /**
     * B-803b: the user pressed 「重试」 while the control socket is not
     * connected — the manager may sit in a handshake on a dead path (20s
     * connect timeout) or a backoff wait; open a fresh attempt now. A
     * connected socket is left to the liveness probe. Returns whether it
     * reconnected.
     */
    reconnectIfDown(): boolean {
        const socket = this.socket;
        if (this.manualReconnectInFlight) return true;
        if (!socket || socket.connected || this.handoverInFlight) return false;
        if (this.isVerboseLogging()) console.log('🔌 SyncSocket: retry with the socket down — reconnecting now');
        this.forceReconnect(socket);
        return true;
    }

    /** An explicit retry, even if the current link still appears connected. */
    reconnectNow(): Promise<ManualReconnectResult> {
        if (this.manualReconnectInFlight) return this.manualReconnectInFlight;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve('offline');
        const socket = this.socket;
        if (!socket || isAuthLatched()) return Promise.resolve('unavailable');
        if (this.handoverInFlight) return Promise.resolve('handover');

        this.manualReconnectGeneration++;
        const run = Promise.resolve().then(() => new Promise<ManualReconnectResult>((resolve) => {
            if (this.socket !== socket || isAuthLatched()) { resolve('unavailable'); return; }
            if (this.handoverInFlight) { resolve('handover'); return; }

            const finish = (result: ManualReconnectResult) => {
                clearTimeout(timer);
                socket.off('connect', connected);
                socket.off('connect_error', failed);
                resolve(result);
            };
            // The control socket's existing connect handler runs first and starts catch-up.
            const connected = () => finish('connected');
            const failed = (error: Error) => {
                if (typeof navigator !== 'undefined' && navigator.onLine === false) finish('offline');
                else finish(isSocketTokenRejection(error) ? 'refused' : 'failed');
            };
            const timer = setTimeout(() => finish('timeout'), MANUAL_RECONNECT_TIMEOUT_MS);
            socket.on('connect', connected);
            socket.on('connect_error', failed);
            try {
                this.forceReconnect(socket);
            } catch {
                finish('failed');
            }
        })).finally(() => { this.manualReconnectInFlight = null; });
        this.manualReconnectInFlight = run;
        return run;
    }

    private forceReconnect(socket: Socket) {
        socket.disconnect();
        socket.connect();
        this.connectAttemptEpoch = getResumeVisibilityEpoch();
    }

    /**
     * Probe every connected regional relay with the existing `relay-ping` ack.
     * A relay that answers nothing is rebuilt WITHOUT the 30s legacy cooldown
     * (the cooldown exists for relays that refuse us, not for links the OS
     * silently dropped). Order inside forceRelayRebuild is load-bearing.
     */
    private async probeRelays(epoch: number): Promise<void> {
        const probes: Promise<void>[] = [];
        for (const [machineId, socket] of this.relaySockets) {
            if (!socket.connected) continue;
            probes.push(this.probeRelay(machineId, socket, epoch));
        }
        await Promise.allSettled(probes);
    }

    private async probeRelay(machineId: string, socket: Socket, epoch: number): Promise<void> {
        // Same emit → microtask → connected dance as the control socket: on a
        // relay whose ping deadline passed, this emit closes it and the buffered
        // ack is NOT rejected by _clearAcks — without the check we'd wait the
        // full probe window for nothing.
        const ack = socket.timeout(LIVENESS_PROBE_MS).emitWithAck('relay-ping', { sentAt: Date.now() }).then(() => true, () => false);
        await Promise.resolve();
        if (!socket.connected) {
            // The ordinary disconnect handler already ran (map entry gone, 30s
            // cooldown armed). Resume is not a refusal: clear it and reconnect.
            if (this.isCurrentForeground(epoch) && this.relaySockets.get(machineId) !== socket) {
                this.relayRetryAfter.delete(machineId);
                void this.ensureMachineRelay(machineId, { strictPing: true });
            }
            return;
        }
        const acked = await ack;
        if (acked || !this.isCurrentForeground(epoch)) return;
        if (this.relaySockets.get(machineId) !== socket || !socket.connected) return;
        this.forceRelayRebuild(machineId, socket);
    }

    private forceRelayRebuild(machineId: string, socket: Socket) {
        // 1. Unmap first so the socket's own `disconnect` handler (which runs
        //    synchronously inside close()) skips its cooldown/fallback write.
        this.relaySockets.delete(machineId);
        // 2. No cooldown: we are replacing a dropped link, not being refused.
        this.relayRetryAfter.delete(machineId);
        // 3. Publish the transition ourselves (the skipped handler won't), so
        //    the terminal chip shows connecting instead of a stale connected.
        this.updateRelayStatus(machineId, { transport: 'regional', state: 'connecting' });
        // 4. Close → rejects in-flight acks (a stuck catch-up RPC unblocks now).
        socket.close();
        // 5. Rebuild. strictPing: if the fresh socket also fails relay-ping, it
        //    takes the ordinary 30s cooldown — caps a wedged relay at one
        //    rebuild per resume instead of looping.
        void this.ensureMachineRelay(machineId, { strictPing: true });
    }

    send(event: string, data: any) {
        if (isMachineRealtimeEvent(event) && typeof data?.machineId === 'string') {
            const relay = this.relaySockets.get(data.machineId);
            if (relay?.connected) {
                relay.emit(event, data);
                return true;
            }
        }
        this.socket!.emit(event, data);
        return true;
    }

    /** B-812: the control socket is connected right now (a hello / subscribe can go out). */
    isControlConnected(): boolean {
        return this.socket?.connected === true;
    }

    /**
     * B-812: emit on the control socket with an ack deadline. Rejects on the
     * deadline, when the connection drops, or when there is no connected
     * socket (nothing is buffered for a later connect — that connect says
     * hello itself).
     */
    emitWithTimeout<T = unknown>(event: string, data: unknown, timeoutMs: number): Promise<T> {
        const socket = this.socket;
        if (!socket?.connected) return Promise.reject(new Error('Socket not connected'));
        return socket.timeout(timeoutMs).emitWithAck(event, data) as Promise<T>;
    }

    async emitWithAck<T = any>(event: string, data: any): Promise<T> {
        if (!this.socket) {
            throw new Error('Socket not connected');
        }
        return await this.socket.emitWithAck(event, data);
    }

    //
    // HTTP Requests
    //

    /**
     * `timeoutMs` (B-803): abort when the headers took that long, or (B-818)
     * the body then stalls that long, combined with any caller `signal`.
     * Catch-up reads pass SYNC_READ_TIMEOUT_MS; writes keep their own
     * deadlines (send outbox).
     */
    async request(path: string, options?: DeadlineRequestInit): Promise<Response> {
        if (!this.config) {
            throw new Error('SyncSocket not initialized');
        }

        const credentials = await TokenStorage.getCredentials();
        if (!credentials) {
            throw new Error('No authentication credentials');
        }

        const url = `${this.config.endpoint}${path}`;
        const headers = {
            'Authorization': `Bearer ${credentials.token}`,
            'X-Happy-Client': getHappyClientId(),
            ...options?.headers
        };

        return fetchWithDeadline(fetch, url, {
            ...options,
            headers
        });
    }

    //
    // Token Management
    //

    updateToken(newToken: string) {
        if (this.config && this.config.token !== newToken) {
            this.config.token = newToken;

            if (this.socket) {
                this.disconnect();
                this.connect();
            }
        }
    }

    //
    // Private Methods
    //

    private isVerboseLogging(): boolean {
        try {
            return storage.getState().localSettings.verboseLogging;
        } catch {
            return false;
        }
    }

    private updateStatus(status: 'disconnected' | 'connecting' | 'connected' | 'error') {
        if (this.currentStatus !== status) {
            this.currentStatus = status;
            this.statusListeners.forEach(listener => listener(status));
        }
    }

    private updateRelayStatus(machineId: string, status: MachineRelayStatus) {
        this.relayStatuses.set(machineId, status);
        for (const listener of this.relayStatusListeners) listener(machineId, status);
    }

    /**
     * Prove a round trip over `socket` (this machine's current relay) with a
     * short `relay-ping` before an RPC is committed to it. Returns true if the
     * relay answered; on failure it retires the relay exactly like machineRPC's
     * lost-ack path (close + 30s cooldown + legacy status, only when the socket
     * is still the current one) so the caller falls back to central and the
     * cooldown keeps the next calls off the dead link without re-probing.
     * Bounded by RELAY_PREFLIGHT_MS — the whole point is to fail fast instead
     * of waiting out the 60s RPC ack timer.
     */
    private async relayPreflightOk(machineId: string, socket: Socket, attemptId?: string, generation?: number): Promise<boolean> {
        const diagnostic = attemptId ? startConnectionStage('relay_probe', machineId, attemptId, generation, diagnosticRegion(this.getMachineRelayStatus(machineId).region)) : null;
        try {
            await socket.timeout(RELAY_PREFLIGHT_MS).emitWithAck('relay-ping', { sentAt: Date.now() });
            diagnostic?.finish('success');
            return true;
        } catch (error) {
            diagnostic?.finish(connectionFailureOutcome(error));
            if (this.relaySockets.get(machineId) === socket) {
                this.relaySockets.delete(machineId);
                this.relayRetryAfter.set(machineId, Date.now() + 30_000);
                this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
            }
            socket.close();
            return false;
        }
    }

    private async ensureMachineRelay(machineId: string, opts?: { strictPing?: boolean; diagnosticAttemptId?: string; diagnosticEpoch?: number }): Promise<Socket | null> {
        const existing = this.relaySockets.get(machineId);
        if (existing?.connected) return existing;
        if ((this.relayRetryAfter.get(machineId) ?? 0) > Date.now()) return null;
        const inFlight = this.relayConnecting.get(machineId);
        if (inFlight) return inFlight;
        const connecting = this.connectMachineRelay(machineId, opts).finally(() => this.relayConnecting.delete(machineId));
        this.relayConnecting.set(machineId, connecting);
        return connecting;
    }

    private async connectMachineRelay(machineId: string, opts?: { strictPing?: boolean; diagnosticAttemptId?: string; diagnosticEpoch?: number }): Promise<Socket | null> {
        if (!this.config) return null;
        this.updateRelayStatus(machineId, { transport: 'regional', state: 'connecting' });
        let assignment: RelayAssignment | null = null;
        const discovery = startConnectionStage('relay_discovery', machineId, opts?.diagnosticAttemptId, opts?.diagnosticEpoch);
        try {
            assignment = await discoverRelay(`${this.config.endpoint}/v1/relays/machines/${encodeURIComponent(machineId)}`, {
                Authorization: `Bearer ${this.config.token}`, 'X-Happy-Client': getHappyClientId(),
            });
            discovery.finish(assignment ? 'success' : 'fallback', assignment ? diagnosticRegion(assignment.region) : 'central');
        } catch (error) {
            discovery.finish(connectionFailureOutcome(error));
            this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
            return null;
        }
        if (!assignment) {
            this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
            return null;
        }

        const connection = startConnectionStage('relay_connect', machineId, discovery.attemptId, discovery.generation, diagnosticRegion(assignment.region));
        const socket = io(assignment.url, {
            path: '/v1/relay',
            auth: { token: assignment.token, happyClient: getHappyClientId() },
            transports: ['websocket'],
            reconnection: false,
            timeout: 5_000,
        });
        try {
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('relay connect timeout')), 5_000);
                socket.once('connect', () => { clearTimeout(timer); resolve(); });
                socket.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
            });
            connection.finish('success');
        } catch (error) {
            connection.finish(connectionFailureOutcome(error));
            socket.close();
            this.relayRetryAfter.set(machineId, Date.now() + 30_000);
            this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
            return null;
        }

        this.relaySockets.get(machineId)?.close();
        this.relaySockets.set(machineId, socket);
        socket.onAny((event, data) => {
            if (this.relaySockets.get(machineId) !== socket) return;
            const handlers = this.messageHandlers.get(event);
            if (handlers) {
                for (const h of handlers) h(data);
            }
        });
        socket.on('disconnect', () => {
            if (this.relaySockets.get(machineId) !== socket) return;
            this.relaySockets.delete(machineId);
            this.relayRetryAfter.set(machineId, Date.now() + 30_000);
            this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
        });
        const startedAt = performance.now();
        let rttMs: number | undefined;
        try {
            await socket.timeout(3_000).emitWithAck('relay-ping', { sentAt: Date.now() });
            rttMs = Math.max(0, performance.now() - startedAt);
        } catch {
            // Normally tolerated (connection itself is still usable). After a
            // forced rebuild it is the loop cap: a relay that accepted the
            // handshake but answers nothing goes to legacy for the usual 30s.
            if (opts?.strictPing && this.relaySockets.get(machineId) === socket) {
                this.relaySockets.delete(machineId);
                socket.close();
                this.relayRetryAfter.set(machineId, Date.now() + 30_000);
                this.updateRelayStatus(machineId, { transport: 'legacy', state: 'fallback' });
                return null;
            }
        }
        if (!socket.connected || this.relaySockets.get(machineId) !== socket) return null;
        this.relayRetryAfter.delete(machineId);
        this.updateRelayStatus(machineId, {
            transport: 'regional',
            state: 'connected',
            relayId: assignment.relayId,
            region: assignment.region,
            rttMs,
        });
        return socket;
    }

    private setupEventHandlers(socket: Socket) {
        let diagnostic = startConnectionStage('control', undefined, undefined, undefined, 'central');

        // Connection events
        socket.on('connect', () => {
            if (this.socket !== socket) return;
            if (this.isVerboseLogging()) {
                console.log('🔌 SyncSocket: Connected, recovered: ' + socket.recovered);
                console.log('🔌 SyncSocket: Socket ID:', socket.id);
            }
            diagnostic.finish('success');
            void connectionDiagnostics.flush();
            this.updateStatus('connected');
            if (!socket.recovered) {
                this.reconnectedListeners.forEach(listener => listener());
            } else {
                this.recoveredListeners.forEach(listener => listener());
            }
        });

        socket.on('disconnect', (reason) => {
            if (this.socket !== socket) return;
            if (this.isVerboseLogging()) {
                console.log('🔌 SyncSocket: Disconnected', reason);
            }
            diagnostic = startConnectionStage('control', undefined, undefined, undefined, 'central');
            // The manager starts its reconnect (backoff wait, then an attempt) now.
            this.connectAttemptEpoch = getResumeVisibilityEpoch();
            this.updateStatus('disconnected');
        });

        // Error events
        socket.on('connect_error', (error) => {
            if (this.socket !== socket) return;
            // B-825 / B-824 §6.2: the handshake rejected the CURRENT token — the same
            // "signed out" as a 401 (a rotated-away token is just a stale socket).
            if (isSocketTokenRejection(error) && this.config?.token === storedAccountToken()) {
                tripAuthLatch({ status: 401, path: 'socket' });
            }
            if (this.isVerboseLogging()) {
                console.error('🔌 SyncSocket: Connection error', error);
            }
            diagnostic.finish(connectionFailureOutcome(error));
            // Each retry needs a fresh attempt after the previous terminal result.
            diagnostic = startConnectionStage('control', undefined, undefined, undefined, 'central');
            this.connectAttemptEpoch = getResumeVisibilityEpoch();
            this.updateStatus('error');
        });

        socket.on('error', (error) => {
            if (this.socket !== socket) return;
            if (this.isVerboseLogging()) {
                console.error('🔌 SyncSocket: Error', error);
            }
            this.updateStatus('error');
        });

        // Message handling
        socket.on('server-draining', (data: unknown) => {
            if (this.socket !== socket) return;
            const parsed = ReleaseDrainNoticeSchema.safeParse(data);
            if (!parsed.success || parsed.data.deadline <= Date.now()) return;
            void this.startHandover(parsed.data);
        });

        socket.onAny((event, data) => {
            if (this.socket !== socket) return;
            if (this.isVerboseLogging()) {
                console.log(`📥 SyncSocket: Received event '${event}':`, JSON.stringify(data).substring(0, 200));
            }
            if (shouldIgnoreLegacyRealtime(event, data?.machineId,
                typeof data?.machineId === 'string' && this.relaySockets.get(data.machineId)?.connected === true)) return;
            const handlers = this.messageHandlers.get(event);
            if (handlers) {
                for (const h of handlers) h(data);
            }
        });
    }

    private startHandover(notice: ReleaseDrainNotice): Promise<void> {
        if (this.handoverInFlight) return this.handoverInFlight;
        this.handoverInFlight = this.handover(notice).finally(() => {
            this.handoverInFlight = null;
            // A resume that landed mid-handover skipped its probe; on a dead
            // link the candidate times out and `previous` is kept — nobody
            // else would ever probe it. Run the deferred check now.
            if (this.livenessAfterHandover) {
                this.livenessAfterHandover = false;
                void this.checkLiveness();
            }
        });
        return this.handoverInFlight;
    }

    private async handover(notice: ReleaseDrainNotice): Promise<void> {
        if (!this.config || !this.socket || notice.deadline <= Date.now()) return;
        const startedAt = Date.now();
        const previous = this.socket;
        const candidate = this.createControlSocket(notice);
        const timeoutMs = Math.max(1, Math.min(10_000, notice.deadline - Date.now()));
        try {
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('release handover timeout')), timeoutMs);
                candidate.once('connect', () => { clearTimeout(timer); resolve(); });
                candidate.once('connect_error', (error) => { clearTimeout(timer); reject(error); });
                candidate.connect();
            });
            if (this.socket !== previous) {
                candidate.disconnect();
                return;
            }
            this.socket = candidate;
            this.setupEventHandlers(candidate);
            this.updateStatus('connected');
            await Promise.allSettled([...this.reconnectedListeners].map((listener) => Promise.resolve(listener())));
            candidate.emit('release-handover-result', { result: 'success', durationMs: Date.now() - startedAt });
            previous.disconnect();
        } catch (error) {
            if (this.socket === candidate) this.socket = previous;
            candidate.disconnect();
            if (previous.connected) previous.emit('release-handover-result', { result: 'failed', durationMs: Date.now() - startedAt });
            if (this.isVerboseLogging()) console.error('🔌 SyncSocket: release handover failed', error);
        }
    }
}

//
// Singleton Export
//

export const apiSocket = new ApiSocket();
