import { rpcCallTimeout } from './rpcDeadline';
import { log } from "@/utils/log";
import { Server, Socket } from "socket.io";
import type { RemoteSocket } from "socket.io";
import type { DefaultEventsMap } from "socket.io/dist/typed-events";
import { Counter, Histogram, register } from 'prom-client';
import { AccountTerminalRateLimiter, relayPayloadBytes, rpcRateLimitAck } from './terminalRateLimit';
import { isLocalOrphan } from './socketOrphans';

// RPC routing uses Socket.IO rooms. A daemon registering method M for user U
// joins room `rpc:U:M`. Callers look the daemon up cross-replica via
// io.in(room).fetchSockets() — supplied by the cluster adapter (the streams
// adapter inherits from ClusterAdapterWithHeartbeat, which implements both
// fetchSockets-cross-replica and broadcast-ack-cross-replica).
//
// No Redis keys, no TTLs, no Lua, no keep-alive refresh path. On disconnect
// Socket.IO removes the socket from all rooms automatically.

const RPC_ROOM_PREFIX = 'rpc:';

const RPC_PRESENCE_POLL_MS = 2_000;
// Timeouts for cross-replica fetchSockets during the reconnect grace window.
// Exponential backoff: 2s → 4s → 8s. Reduces stream pressure under load
// (fewer timed-out requests flooding the stream) while giving later attempts
// more time to succeed when Redis is slow.
const RPC_LOOKUP_FETCH_TIMEOUTS_MS = [2_000, 4_000, 8_000];
// Timeout for in-flight presence-poll fetchSockets. Must be << RPC_CALL_TIMEOUT_MS
// so a dead replica doesn't stall each poll for the full adapter heartbeatTimeout
// (10s). 500ms keeps daemon-death detection responsive (~1s).
const RPC_PRESENCE_FETCH_TIMEOUT_MS = 500;
// How long an rpc-call waits for the daemon socket to appear in the room when
// the room is empty at call time (e.g. brief daemon reconnect window). With
// exponential backoff (2s, 4s, 8s) + 200ms sleep, iterations take 2.2s, 4.2s,
// 8.2s. 15s gives ~3 iterations with increasing timeouts — fewer requests
// under load while still catching a daemon mid-reconnect.
const RPC_RECONNECT_GRACE_MS = 15_000;
const RPC_RECONNECT_POLL_MS = 200;

const rpcCallCounter = new Counter({
    name: 'rpc_calls_total',
    help: 'Total RPC calls by method and outcome',
    labelNames: ['method', 'result'] as const,
    registers: [register]
});

const rpcCallDuration = new Histogram({
    name: 'rpc_call_duration_seconds',
    help: 'RPC call duration from receipt to response',
    labelNames: ['method', 'result'] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15, 30],
    registers: [register]
});

const rpcLookupRetries = new Histogram({
    name: 'rpc_lookup_retries',
    help: 'Number of grace-window polls before finding daemon (0 = instant)',
    labelNames: ['method'] as const,
    buckets: [0, 1, 2, 3, 4, 5, 6, 7],
    registers: [register]
});

const rpcFetchSocketsTimeouts = new Counter({
    name: 'rpc_fetchsockets_timeouts_total',
    help: 'Cross-replica fetchSockets timeouts by context',
    labelNames: ['context'] as const,
    registers: [register]
});

export function rpcRoom(userId: string, method: string): string {
    return `${RPC_ROOM_PREFIX}${userId}:${method}`;
}

/**
 * Strip the scope prefix (machineId/sessionId) from a prefixed method name and
 * map it to a finite metric-label allowlist. Unknown strings collapse to
 * `other`; non-strings collapse to `invalid`, preventing both exceptions and
 * attacker-controlled Prometheus cardinality.
 */
const RPC_METRIC_METHODS = new Set([
    'abort',
    'bash',
    'claude-duplicate-session',
    'claude-rewind-before-message',
    'codex-rewind-before-message',
    'claude-fork-completed-turns',
    'codex-fork-completed-turns',
    'prepare-acp-branch',
    'agy-rewind-before-message',
    'claude-fork-session',
    'claude-list-rewind-points',
    'codex-duplicate-thread',
    'codex-fork-thread',
    'codex-list-rewind-points',
    'difftastic',
    'fs-list',
    'fs-read',
    'getDirectoryTree',
    'kill-terminal',
    'killSession',
    'list-terminals',
    'listDirectory',
    'mirror-terminal-send',
    'open-terminal',
    'openclaw-retry-pairing',
    'permission',
    'readFile',
    'resume-happy-session',
    'ripgrep',
    'set-terminal-title',
    // B-506: cross-machine session ops, called by a CLI on another machine of
    // the same account and answered by the owning daemon in plaintext.
    'sessions.list',
    'sessions.read',
    'sessions.send',
    'sessions.peers',
    'sessions.message',
    'spawn-happy-session',
    'stop-daemon',
    'stop-session',
    'switch',
    'terminal-history',
    'terminal-paste',
    'terminal-scroll',
    'todo-complete',
    'todo-create',
    'todo-list',
    'uploadFile',
    'uploadFileChunk',
    'writeFile',
]);

export function rpcMetricMethod(prefixedMethod: unknown): string {
    if (typeof prefixedMethod !== 'string') return 'invalid';
    const lastColon = prefixedMethod.lastIndexOf(':');
    const method = lastColon >= 0 ? prefixedMethod.substring(lastColon + 1) : prefixedMethod;
    return RPC_METRIC_METHODS.has(method) ? method : 'other';
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type RoomSockets = RemoteSocket<DefaultEventsMap, any>[];

/**
 * fetchSockets(room) wrapped with a caller-specified timeout. Returns `[]`
 * and logs on failure (cluster-adapter request timeout, peer replica
 * unresponsive). Use RPC_LOOKUP_FETCH_TIMEOUT_MS for daemon lookups (initial
 * + grace window) and RPC_PRESENCE_FETCH_TIMEOUT_MS for in-flight presence
 * polling.
 */
async function fetchRoomSockets(io: Server, room: string, timeoutMs: number, context: 'lookup' | 'presence' = 'lookup'): Promise<RoomSockets> {
    try {
        return await io.in(room)
            .timeout(timeoutMs)
            .fetchSockets();
    } catch (error) {
        rpcFetchSocketsTimeouts.inc({ context });
        log({ module: 'websocket', roomId: room, timeoutMs, error }, 'RPC socket lookup failed');
        return [];
    }
}

/**
 * Poll fetchRoomSockets until it returns at least one socket OR `maxMs`
 * elapses. Uses exponential backoff on fetch timeouts (2s, 4s, 8s) to
 * reduce stream pressure when Redis is slow — fewer requests in flight
 * means less amplification of the timeout → retry → timeout spiral.
 */
async function waitForRoomMember(io: Server, room: string, maxMs: number, metricMethod: string): Promise<RoomSockets> {
    const deadline = Date.now() + maxMs;
    let polls = 0;
    while (true) {
        const timeoutMs = RPC_LOOKUP_FETCH_TIMEOUTS_MS[Math.min(polls, RPC_LOOKUP_FETCH_TIMEOUTS_MS.length - 1)];
        const sockets = await fetchRoomSockets(io, room, timeoutMs);
        if (sockets.length > 0) {
            rpcLookupRetries.observe({ method: metricMethod }, polls);
            return sockets;
        }
        if (Date.now() >= deadline) {
            rpcLookupRetries.observe({ method: metricMethod }, polls);
            return sockets;
        }
        polls++;
        await sleep(RPC_RECONNECT_POLL_MS);
    }
}

function handoverEpochOf(socket: { data?: any }): string {
    return typeof socket.data?.handoverEpoch === 'string' ? socket.data.handoverEpoch : '';
}

function connectedAtOf(socket: { handshake?: { issued?: unknown } }): number {
    const issued = socket.handshake?.issued;
    return typeof issued === 'number' && Number.isFinite(issued) ? issued : 0;
}

export type RpcTargetSelectionKind = 'single' | 'handover' | 'same-epoch-duplicate';

/**
 * Pick ONE socket from an RPC room (B-543):
 *  1. drop LOCAL orphans — a socket whose engine client routes inbound packets
 *     to another socket can deliver the request but never receive the ack
 *     (`socketOrphans.ts`); only if every candidate is an orphan are they kept;
 *  2. highest `handoverEpoch` first (make-before-break release handover);
 *  3. newest connection first (`handshake.issued`).
 * `kind` separates a real handover (different epochs) from a same-epoch
 * duplicate, which is an anomaly worth its own log line.
 */
export function selectRpcTarget<T extends { data?: any; handshake?: { issued?: unknown } }>(targets: readonly T[]): {
    target: T;
    kind: RpcTargetSelectionKind;
    orphansDropped: number;
} {
    const live = targets.filter((socket) => !isLocalOrphan(socket));
    const candidates = live.length > 0 ? live : [...targets];
    const ordered = [...candidates].sort((left, right) => {
        const byEpoch = handoverEpochOf(right).localeCompare(handoverEpochOf(left));
        if (byEpoch !== 0) return byEpoch;
        return connectedAtOf(right) - connectedAtOf(left);
    });
    let kind: RpcTargetSelectionKind = 'single';
    if (ordered.length > 1) {
        kind = new Set(ordered.map(handoverEpochOf)).size > 1 ? 'handover' : 'same-epoch-duplicate';
    }
    return { target: ordered[0], kind, orphansDropped: live.length > 0 ? targets.length - live.length : 0 };
}

export type RpcRouteResult =
    | { ok: true; code: 'success'; result: unknown }
    | { ok: false; code: 'not_available' | 'self_call' | 'target_disconnected' | 'timeout'; error: string };

/**
 * Deliver one `rpc-request` to the daemon socket registered in `room` and wait
 * for its ack (cross-replica via the adapter). Shared by the account's own
 * `rpc-call` and the B-867 operator broker, which routes into the OWNER's
 * room after its own authorization. `callerSocketId` refuses self-calls.
 */
export async function routeRpcToRoom(io: Server, room: string, method: string, params: unknown, callerSocketId?: string): Promise<RpcRouteResult> {
    // 1. Find the daemon socket(s) cross-replica via the adapter.
    // If the room is empty OR fetchSockets fails (peer replica
    // unresponsive — fetchRoomSockets logs and returns []) fall
    // through to the wait-for-reconnect grace window.
    let targets = await fetchRoomSockets(io, room, RPC_LOOKUP_FETCH_TIMEOUTS_MS[0]);
    if (targets.length === 0) {
        targets = await waitForRoomMember(io, room, RPC_RECONNECT_GRACE_MS, rpcMetricMethod(method));
    }

    if (targets.length === 0) {
        return { ok: false, code: 'not_available', error: 'RPC method not available' };
    }
    const selection = selectRpcTarget(targets);
    if (selection.kind === 'handover') {
        log({ module: 'websocket', level: 'warn', roomId: room, socketCount: targets.length, orphansDropped: selection.orphansDropped },
            'Multiple RPC sockets found during handover (different epochs); preferring the epoch owner');
    } else if (selection.kind === 'same-epoch-duplicate') {
        log({ module: 'websocket', level: 'warn', roomId: room, socketCount: targets.length, orphansDropped: selection.orphansDropped },
            'Same-epoch duplicate RPC sockets (anomaly); preferring the newest connection');
    } else if (selection.orphansDropped > 0) {
        log({ module: 'websocket', level: 'warn', roomId: room, socketCount: targets.length, orphansDropped: selection.orphansDropped },
            'Dropped orphan RPC sockets (B-543) before routing');
    }
    const target = selection.target;
    if (callerSocketId !== undefined && target.id === callerSocketId) {
        return { ok: false, code: 'self_call', error: 'Cannot call RPC on the same socket' };
    }

    // 2. Single-target emit with timeout — works cross-replica via adapter.
    //
    // Race against a presence poll that aborts fast if the target leaves
    // the room. WHY: emitWithAck has no idea the target socket is dead;
    // when the daemon's pod gets killed mid-call, the cluster adapter's
    // outgoing BROADCAST request is queued waiting for a BROADCAST_ACK
    // that will never come, and the request only times out at the user-
    // method deadline. Heartbeat-based pod liveness
    // detection in the adapter takes ~10s and doesn't proactively
    // cancel pending broadcasts. Polling fetchSockets is the only way
    // to detect "the target socket is gone" and abort fast (~2-4s).
    //
    // Requires 2 consecutive empty polls before declaring disconnect
    // to avoid false positives from transient Redis/adapter timeouts.
    const ackPromise = target.timeout(rpcCallTimeout(method))
        .emitWithAck('rpc-request', { method, params });

    let presenceAlive = true;
    const presencePoll = (async () => {
        let consecutiveMisses = 0;
        while (presenceAlive) {
            await sleep(RPC_PRESENCE_POLL_MS);
            if (!presenceAlive) return;
            const stillThere = await fetchRoomSockets(io, room, RPC_PRESENCE_FETCH_TIMEOUT_MS, 'presence');
            if (!stillThere.some(s => s.id === target.id)) {
                consecutiveMisses++;
                if (consecutiveMisses >= 2) {
                    throw new Error('RPC target disconnected');
                }
            } else {
                consecutiveMisses = 0;
            }
        }
    })();

    try {
        const response = await Promise.race([ackPromise, presencePoll]);
        return { ok: true, code: 'success', result: response };
    } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'RPC call failed';
        return { ok: false, code: errorMsg === 'RPC target disconnected' ? 'target_disconnected' : 'timeout', error: errorMsg };
    } finally {
        presenceAlive = false;
    }
}

export function rpcHandler(
    userId: string,
    socket: Socket,
    io: Server,
    registrationScope?: string,
    accountRateLimiter?: AccountTerminalRateLimiter,
    releaseTracking?: { begin: () => () => void },
) {

    const parsedPayloadLimit = Number.parseInt(process.env.RPC_MAX_PAYLOAD_BYTES || '', 10);
    const parsedCallLimit = Number.parseInt(process.env.RPC_MAX_CALLS_PER_MINUTE || '', 10);
    const parsedRegistrationLimit = Number.parseInt(process.env.RPC_MAX_REGISTERED_METHODS_PER_SOCKET || '', 10);
    const maxPayloadBytes = Number.isFinite(parsedPayloadLimit) && parsedPayloadLimit >= 0 ? parsedPayloadLimit : 256 * 1024;
    const maxCallsPerMinute = Number.isFinite(parsedCallLimit) && parsedCallLimit >= 0 ? parsedCallLimit : 120;
    const maxRegisteredMethods = Number.isFinite(parsedRegistrationLimit) && parsedRegistrationLimit >= 0
        ? parsedRegistrationLimit
        : 256;
    const registeredMethods = new Set<string>();
    // Per-socket call budget as a TOKEN BUCKET: burst = RPC_MAX_CALLS_PER_MINUTE,
    // refill = the same number spread over a minute. Same env variable, same
    // sustained rate as the fixed window it replaces (T-014) — but no cliff at
    // the window edge, and a refusal can say how long until the next token
    // (`retryAfterMs`) instead of leaving the client to guess. This bucket is
    // the per-connection fairness guard; the account-wide guard shared with the
    // regional relay is `accountRateLimiter` below (resolveRpcRelayLimit).
    const socketCallLimiter = maxCallsPerMinute > 0
        ? new AccountTerminalRateLimiter({
            bytesPerSecond: 0,
            burstBytes: 0,
            eventsPerSecond: maxCallsPerMinute / 60,
            burstEvents: maxCallsPerMinute,
        })
        : null;

    socket.on('rpc-register', (data: any) => {
        try {
            const { method } = data ?? {};
            if (!registrationScope) {
                socket.emit('rpc-error', { type: 'register', error: 'Authenticated RPC scope required' });
                return;
            }
            if (!method || typeof method !== 'string' || method.length > 128) {
                socket.emit('rpc-error', { type: 'register', error: 'Invalid method name' });
                return;
            }
            if (!method.startsWith(`${registrationScope}:`)) {
                socket.emit('rpc-error', { type: 'register', error: 'Method is outside authenticated connection scope' });
                return;
            }
            if (registeredMethods.has(method)) {
                socket.emit('rpc-registered', { method });
                return;
            }
            if (maxRegisteredMethods > 0 && registeredMethods.size >= maxRegisteredMethods) {
                socket.emit('rpc-error', { type: 'register', error: 'RPC registration limit reached' });
                socket.disconnect(true);
                return;
            }
            socket.join(rpcRoom(userId, method));
            registeredMethods.add(method);
            socket.emit('rpc-registered', { method });
        } catch (error) {
            log({ module: 'websocket', level: 'error', error }, 'Error in rpc-register');
            socket.emit('rpc-error', { type: 'register', error: 'Internal error' });
        }
    });

    socket.on('rpc-unregister', (data: any) => {
        try {
            const { method } = data ?? {};
            if (!registrationScope) {
                socket.emit('rpc-error', { type: 'unregister', error: 'Authenticated RPC scope required' });
                return;
            }
            if (!method || typeof method !== 'string' || method.length > 128) {
                socket.emit('rpc-error', { type: 'unregister', error: 'Invalid method name' });
                return;
            }
            if (!method.startsWith(`${registrationScope}:`)) {
                socket.emit('rpc-error', { type: 'unregister', error: 'Method is outside authenticated connection scope' });
                return;
            }
            socket.leave(rpcRoom(userId, method));
            registeredMethods.delete(method);
            socket.emit('rpc-unregistered', { method });
        } catch (error) {
            log({ module: 'websocket', level: 'error', error }, 'Error in rpc-unregister');
            socket.emit('rpc-error', { type: 'unregister', error: 'Internal error' });
        }
    });

    socket.on('rpc-call', async (data: any, callback: (response: any) => void) => {
        const endReleaseTracking = releaseTracking?.begin();
        const startTime = Date.now();
        const { method, params } = data ?? {};

        const finish = (result: 'success' | 'rate_limit' | 'account_rate_limit' | 'payload_limit' | 'invalid_params' | 'not_available' | 'self_call' | 'target_disconnected' | 'timeout' | 'internal_error') => {
            const durationSec = (Date.now() - startTime) / 1000;
            const m = rpcMetricMethod(method);
            rpcCallCounter.inc({ method: m, result });
            rpcCallDuration.observe({ method: m, result }, durationSec);
            if (result !== 'success') {
                // The room is a stable hashed correlation target, not a claimed
                // machine/session identity. Never log the raw method or params.
                log({
                    module: 'websocket', event: 'rpc-failed', userId, socketId: socket.id,
                    roomId: typeof method === 'string' && method.length <= 128 ? rpcRoom(userId, method) : undefined,
                    method: m, code: result, durationMs: Math.max(0, Math.round(durationSec * 1000)),
                }, 'RPC failed');
            }
        };

        try {
            const socketVerdict = socketCallLimiter?.tryConsume(socket.id, 0) ?? { ok: true as const };
            if (!socketVerdict.ok) {
                finish('rate_limit');
                callback?.(rpcRateLimitAck('socket', socketVerdict.retryAfterMs));
                return;
            }
            let payloadBytes = maxPayloadBytes + 1;
            try { payloadBytes = Buffer.byteLength(JSON.stringify(data)); } catch { /* invalid payload */ }
            // Charge the complete authenticated but untrusted body before any
            // per-call rejection. Otherwise callers can bypass the account
            // bucket by repeatedly sending payloadLimit+1 byte requests.
            const accountVerdict = accountRateLimiter?.tryConsume(userId, relayPayloadBytes(data)) ?? { ok: true as const };
            if (!accountVerdict.ok) {
                finish('account_rate_limit');
                callback?.(rpcRateLimitAck('account', accountVerdict.retryAfterMs));
                return;
            }
            if (maxPayloadBytes > 0 && payloadBytes > maxPayloadBytes) {
                finish('payload_limit');
                callback?.({ ok: false, error: 'RPC payload too large' });
                return;
            }
            if (!method || typeof method !== 'string' || method.length > 128) {
                finish('invalid_params');
                callback?.({ ok: false, error: 'Invalid parameters: method is required' });
                return;
            }

            const routed = await routeRpcToRoom(io, rpcRoom(userId, method), method, params, socket.id);
            // B-867b: only the owner's own mode change moves an operator's cap
            // (operators route through operatorBroker, never this handler).
            if (routed.ok) void import('@/app/session/operatorBroker').then((broker) => broker.noteOwnerModeRpc(userId, method, params)).catch((error) => log({ module: 'operator', errorName: error instanceof Error ? error.name : typeof error }, 'operator mode cap update failed'));
            finish(routed.code);
            callback?.(routed.ok ? { ok: true, result: routed.result } : { ok: false, error: routed.error });
        } catch (error) {
            finish('internal_error');
            log({ module: 'websocket', level: 'error', error }, 'Error in rpc-call');
            callback?.({ ok: false, error: 'Internal error' });
        } finally {
            endReleaseTracking?.();
        }
    });

    // No disconnect handler — Socket.IO removes the socket from all rooms
    // automatically, and the cluster adapter syncs the removal to other replicas.
}
