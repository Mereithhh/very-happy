/**
 * B-974c: wires the plugin pieces into the daemon — registry, `/plugin/v1`,
 * offline queue, events, panel forwarding — and keeps local install state in
 * step with the server (r4 §5.10: `install.sync` on connect and on every
 * `plugin-install-changed { installId }` notice; `plugin-events-due` → pull).
 */
import { z } from 'zod';
import { OfficialRunner, preflight, verifiedOfficial } from './officialRunner';
import { PluginInstallSyncItemSchema, isOfficialPluginId } from '@slopus/happy-wire';
import { logger } from '@/ui/logger';
import type { LogEntry } from '@/sessions/turnState';
import { PLUGIN_PERMISSIONS, type PluginPermission } from './manifest';
import { PluginRegistry } from './registry';
import { PluginStore, SERVER_INSTALL_STATES, applyServerInstall, effectiveState, isLiveState, type ServerInstallState } from './store';
import { OfflineQueue, type QueuedOp } from './offlineQueue';
import { PluginEventHub } from './events';
import { PluginApi, type LocalSessionMessage, type LocalSessions, type ServerOp, type ServerPluginSupport, type PluginApiRequest, type PluginApiResponse } from './localApi';
import { PluginHttpForwarder } from './pluginHttp';
import { PLUGINS_DISABLED } from './serverOp';

export type InstallView = { installId: string; pluginId: string; state: ServerInstallState; grants: PluginPermission[]; manifestHash: string | null; manifest?: unknown };

/** One `install.sync` item (r4: `{ id, pluginId, state, grants, manifest, manifestHash, pending, disabledBy? }`); unknown grants dropped. */
export function parseInstallView(raw: unknown): InstallView | null {
    const parsed = PluginInstallSyncItemSchema.safeParse(raw);
    if (!parsed.success) return null;
    const r = parsed.data;
    if (!(SERVER_INSTALL_STATES as readonly string[]).includes(r.state)) return null;
    const grants = r.grants.filter((g): g is PluginPermission => (PLUGIN_PERMISSIONS as readonly string[]).includes(g));
    return { installId: r.id, pluginId: r.pluginId, state: r.state as ServerInstallState, grants, manifestHash: r.manifestHash, ...(r.manifest ? { manifest: r.manifest } : {}) };
}

/** Refusals that mean "never send this again" while replaying the queue (r2). */
const DROP_ON_REPLAY = new Set(['plugin_disabled', 'permission_denied', 'plugin_rejected', 'plugin_pending', 'disabled_by_operator', 'invalid_request', 'not_found', 'session_not_on_machine', 'limit_exceeded', 'version_conflict']);

export class PluginRuntime {
    readonly store: PluginStore;
    readonly registry: PluginRegistry;
    readonly queue: OfflineQueue;
    readonly events: PluginEventHub;
    readonly api: PluginApi;
    readonly forwarder: PluginHttpForwarder;
    private readonly runner: OfficialRunner;
    private stopped = false;
    private syncTail = Promise.resolve(false);
    private apiBase: string | null = null;
    private syncing: Promise<void> | null = null;
    private support: ServerPluginSupport = 'unknown';
    private originHosts = new Map<string, string>();
    private readonly serverOp: ServerOp;

    constructor(private readonly deps: {
        home: string;
        machineId: () => string;
        serverOp: ServerOp;
        sessions: LocalSessions;
        /** r2 capability gate: does the server publish `plugins-v1`? */
        probeServerSupport: () => Promise<ServerPluginSupport>;
        /** P3-9: installId → origin host (`GET /v1/plugins/installs`), read after each install sync; best-effort. */
        fetchOriginHosts?: () => Promise<Map<string, string>>;
    }) {
        // r4/r6: `plugins_disabled` from any op = the switch is off → same as an old server: 503, nothing queued.
        const serverOp: ServerOp = async (installId, op, payload, requestId) => {
            const result = await deps.serverOp(installId, op, payload, requestId);
            if (result.kind === 'error' && result.error === PLUGINS_DISABLED) {
                this.markUnsupported();
                return { kind: 'error', status: 503, error: 'server_too_old', details: { queued: false } };
            }
            return result;
        };
        this.serverOp = serverOp;
        this.store = new PluginStore(deps.home);
        this.runner = new OfficialRunner(deps.home, () => {
            try { this.reload(); } catch (error) { logger.debug('[PLUGINS] refresh failed', error); }
        });
        this.registry = new PluginRegistry(this.store);
        this.queue = new OfflineQueue((installId, items) => this.persistFor(installId, 'queue.json', items));
        this.events = new PluginEventHub({ registry: this.registry, serverOp });
        this.api = new PluginApi({ registry: this.registry, queue: this.queue, events: this.events, serverOp, sessions: deps.sessions, machineId: deps.machineId, serverSupport: () => this.support });
        this.forwarder = new PluginHttpForwarder(this.registry, { originHost: (installId) => this.originHosts.get(installId) ?? null });
    }

    private persistFor(installId: string, file: string, value: unknown): void {
        const entry = this.registry.byInstallId(installId);
        if (!entry) return;
        try { this.store.writeFileJson(entry.id, file, value); } catch (error) { logger.debug(`[PLUGINS] persist ${file} failed`, error); }
    }

    /** Daemon start: load everything and point each plugin at this port. */
    start(controlPort: number): void {
        this.apiBase = `http://127.0.0.1:${controlPort}/plugin/v1`;
        this.reload();
        for (const entry of this.registry.list()) {
            const queued = this.store.readFileJson(entry.id, 'queue.json');
            if (Array.isArray(queued)) this.queue.load(entry.record.installId, queued as QueuedOp[]);
        }
        this.events.start();
    }

    stop(): void {
        this.stopped = true;
        this.runner.stopExcept(new Set());
        this.events.stop();
        this.forwarder.shutdown();
    }

    /** Re-read disk (after a CLI change or a server update) and refresh runtime.json. */
    reload(): ReturnType<PluginRegistry['reload']> {
        const entries = this.registry.reload();
        const keep = new Set<string>();
        for (const entry of entries) {
            const { installId, approvedManifestHash, source } = entry.record;
            if (source?.startsWith('builtin:') && isLiveState(entry.state)) {
                if (verifiedOfficial(entry.id, entry.manifest, approvedManifestHash)) keep.add(installId);
                if (!keep.has(installId) || !this.runner.ready(installId, approvedManifestHash)) entry.state = 'disabled';
            }
            if (!isLiveState(entry.state)) this.forwarder.closeInstall(entry.record.installId);
            try { this.store.writeRuntime(entry.id, { api: this.apiBase, installId: entry.record.installId, state: entry.state }); } catch (error) { logger.debug('[PLUGINS] runtime.json write failed', error); }
        }
        this.runner.stopExcept(keep);
        return entries;
    }

    handleApi(req: PluginApiRequest): Promise<PluginApiResponse> { return this.api.handle(req); }

    serverSupport(): ServerPluginSupport { return this.support; }

    /** One row of `install.sync`. */
    applyInstallView(view: InstallView): boolean {
        const id = this.store.listIds().find((pid) => this.store.readInstall(pid)?.installId === view.installId);
        if (!id || id !== view.pluginId) return false;
        const before = this.store.readInstall(id);
        const { record, promoted, credentialsCreated } = applyServerInstall(this.store, id, view);
        if (promoted || credentialsCreated || before?.state !== record.state) logger.debug(`[PLUGINS] ${id}: ${before?.state ?? '-'} → ${record.state}${promoted ? ' (approved manifest)' : ''}${credentialsCreated ? ' (credentials created)' : ''}`);
        return true;
    }

    /** On every (re)connect: capability check, install sync, queue replay, then events. */
    onConnected(): Promise<void> {
        if (this.syncing) return this.syncing;
        this.syncing = this.connectSequence().finally(() => { this.syncing = null; });
        return this.syncing;
    }

    /** `plugin-install-changed { installId }`: re-sync (the notice carries no state). */
    async onInstallChanged(installId: string): Promise<void> {
        // The first approved install has no local record yet.
        if (!installId || this.stopped) return;
        await this.syncInstalls();
    }

    /** `plugin-events-due { installId }`. */
    onEventsDue(installId: string): Promise<void> { return this.events.onDue(installId); }

    private async connectSequence(): Promise<void> {
        this.support = await this.deps.probeServerSupport().catch(() => 'unknown' as const);
        if (this.support === 'no') { this.markUnsupported(); return; }
        // r2 order: state first (disable / revoke / approve), then the queue.
        if (!await this.syncInstalls()) return;
        for (const entry of this.registry.list()) {
            const installId = entry.record.installId;
            if (!isLiveState(entry.state)) { this.queue.clear(installId); continue; }
            await this.queue.drain(installId, async (item) => {
                const r = await this.serverOp(installId, item.op, item.payload, `q_${installId}_${item.queuedAt}_${item.key}`.slice(0, 128));
                if (r.kind === 'offline') return 'offline';
                if (r.kind === 'error') logger.warn(`[PLUGINS] ${entry.id}: queued ${item.op} (${item.key}) ${DROP_ON_REPLAY.has(r.error) ? 'refused' : 'failed'} by the server (${r.error}); dropped`);
                return 'sent';
            });
        }
        for (const entry of this.registry.list()) if (isLiveState(entry.state)) void this.events.onDue(entry.record.installId);
    }

    /** r2: an old server (or plugins switched off) never takes plugin writes; do not pile them up. */
    private markUnsupported(): void {
        this.support = 'no';
        this.runner.stopExcept(new Set());
        this.reload();
        for (const entry of this.registry.list()) if (this.queue.size(entry.record.installId) > 0) {
            logger.debug(`[PLUGINS] server has no plugins-v1; dropping ${this.queue.size(entry.record.installId)} queued writes of ${entry.id}`);
            this.queue.clear(entry.record.installId);
        }
    }

    private syncInstalls(): Promise<boolean> {
        // Serialise socket notices and browser retries so an older snapshot cannot re-enable a plugin.
        const next = this.syncTail.then(() => this.syncSnapshot());
        this.syncTail = next.catch(() => false);
        return next;
    }

    private async syncSnapshot(): Promise<boolean> {
        if (this.stopped || this.support === 'no') return false;
        const res = await this.serverOp(null, 'install.sync', {}, `sync_${Date.now()}`);
        if (this.stopped || this.serverSupport() === 'no' || res.kind !== 'ok' || !Array.isArray(res.result.installs)) return false;
        const views = res.result.installs.map(parseInstallView);
        const seen = new Set<string>();
        const starts: Array<() => Promise<unknown>> = [];
        for (const view of views) {
            if (!view) continue;
            const id = view.pluginId;
            if (isOfficialPluginId(id)) {
                const old = this.store.readInstall(id);
                const managed = old?.source?.startsWith('builtin:');
                const manifest = verifiedOfficial(id, view.manifest, view.manifestHash);
                if (manifest?.official && view.manifestHash) {
                    if (old?.state === 'removed' && old.localDisabled && old.installId === view.installId) continue;
                    if (old && old.state !== 'removed' && !managed) {
                        // A manual local installation is never adopted, even on an id collision.
                        seen.add(old.installId);
                        continue;
                    }
                    if (old && old.state !== 'removed' && old.installId !== view.installId) {
                        this.queue.clear(old.installId);
                        this.forwarder.closeInstall(old.installId);
                    }
                    if (!old || old.installId !== view.installId || old.state === 'removed' || !verifiedOfficial(id, this.store.readApprovedManifest(id), view.manifestHash)) {
                        if (old?.installId !== view.installId) this.store.deleteCredentials(id);
                        if (old && old.installId !== view.installId) this.store.writeFileJson(id, 'queue.json', []);
                        this.store.writePending(id, manifest);
                        this.store.writeInstall(id, { installId: view.installId, pluginId: id, state: 'pending',
                            approvedManifestHash: null, grants: [], updatedAt: Date.now(), source: 'builtin:' + manifest.official.digest });
                    }
                    if (!this.applyInstallView(view)) continue;
                    seen.add(view.installId);
                    const current = this.store.readInstall(id);
                    if (current && effectiveState(current) === 'enabled' && current.approvedManifestHash === view.manifestHash) {
                        const { installId, manifestHash } = view;
                        const { repository } = manifest.official;
                        starts.push(() => this.runner.start(installId, { pluginId: id, repository }, manifestHash));
                    }
                    continue;
                }
                if (old && managed) {
                    // Never keep serving a previously approved digest after a mismatch.
                    this.store.deleteCredentials(id);
                    this.store.writeInstall(id, { ...old, state: 'removed', updatedAt: Date.now() });
                    this.queue.clear(old.installId);
                    continue;
                }
            }
            if (this.applyInstallView(view)) seen.add(view.installId);
        }
        // Never infer removal from a partial or malformed snapshot.
        if (!views.includes(null)) for (const id of this.store.listIds()) {
            const record = this.store.readInstall(id);
            if (record && !seen.has(record.installId) && record.state !== 'removed') {
                if (record.source?.startsWith('builtin:')) this.store.deleteCredentials(id);
                this.store.writeInstall(id, { ...record, state: 'removed', updatedAt: Date.now() });
                this.queue.clear(record.installId);
            }
        }
        this.reload();
        await Promise.all([...starts.map(start => start()), this.refreshOriginHosts()]);
        return !this.stopped;
    }

    async official(params: unknown) {
        const check = z.object({ op: z.literal('check'), selection: z.unknown(), manifestHash: z.string(), upgradeId: z.string().min(1).max(128).optional() }).strict().safeParse(params);
        if (check.success) return preflight(this.store, check.data.selection, check.data.manifestHash, check.data.upgradeId);
        const request = z.object({ op: z.enum(['activate', 'status']), installId: z.string().min(1).max(128) }).strict().safeParse(params);
        if (!request.success) return { ok: false, error: 'invalid_request' };
        const { op, installId } = request.data;
        if (op === 'activate' && !await this.syncInstalls()) return { ok: false, error: 'unavailable' };
        const entry = this.registry.byInstallId(installId);
        if (entry?.record.localDisabled) return { ok: false, error: 'local_disabled' };
        if (entry?.record.state === 'removed') return { ok: false, error: 'incompatible' };
        return this.runner.status(installId);
    }

    /** P3-9: keep the last good map when the read fails (the origin of an install never changes). */
    private async refreshOriginHosts(): Promise<void> {
        if (!this.deps.fetchOriginHosts) return;
        try {
            const fresh = await this.deps.fetchOriginHosts();
            for (const [installId, host] of fresh) this.originHosts.set(installId, host);
        } catch (error) {
            logger.debug('[PLUGINS] origin read failed; X-Forwarded-Host falls back to request headers', error);
        }
    }

    /** Test hook / diagnostics. */
    originHostOf(installId: string): string | null { return this.originHosts.get(installId) ?? null; }

    /** `very-happy plugin list/show` through the daemon. */
    describe(): Array<{ id: string; installId: string; state: string; grants: string[]; queued: number; pendingEvents: number }> {
        return this.registry.list().map((e) => ({
            id: e.id,
            installId: e.record.installId,
            state: e.state,
            grants: e.record.grants,
            queued: this.queue.size(e.record.installId),
            pendingEvents: this.events.pendingCount(e.record.installId),
        }));
    }
}

/**
 * The panel RPCs (§4.5), registered as ordinary encrypted handlers; the RPC
 * manager scopes them to `${machineId}:plugin-http` etc. (r4).
 */
export function pluginRpcHandlers(runtime: PluginRuntime): Record<string, (params: unknown) => Promise<unknown>> {
    return {
        'plugin-official': params => runtime.official(params),
        'plugin-http': async (params) => runtime.forwarder.handle(params as never),
        'plugin-http-body': async (params) => runtime.forwarder.acceptBodyChunk((params ?? {}) as never),
        'plugin-http-pull': async (params) => runtime.forwarder.pull((params ?? {}) as never),
    };
}

function squash(text: string): string { return text.replace(/\s+/g, ' ').trim(); }

function nonEmpty(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function positive(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

/**
 * §5.7: text only — user prompts and agent replies; no tool input/output,
 * no thinking, no attachments. Bodies are the decrypted session log entries.
 */
export function messageFromLogEntry(entry: LogEntry): LocalSessionMessage | null {
    const b = entry.body as Record<string, any> | null;
    if (!b || typeof b !== 'object') return null;
    const at = entry.createdAt ?? 0;
    const make = (role: 'user' | 'agent', text: unknown) => {
        const t = typeof text === 'string' ? squash(text) : '';
        return t.length > 0 ? { id: String(entry.seq), role, text: t, createdAt: at } : null;
    };
    if (b.role === 'user' && b.content?.type === 'text') return make('user', b.content.text);
    if (b.role === 'session' && b.content?.ev?.t === 'text' && !b.content.ev.thinking) return make(b.content.role === 'user' ? 'user' : 'agent', b.content.ev.text);
    if (b.role === 'agent' && b.content?.type === 'acp' && b.content.data?.type === 'message') return make('agent', b.content.data.message);
    if (b.role === 'agent' && b.content?.type === 'output' && Array.isArray(b.content.data?.message?.content)) {
        const texts = b.content.data.message.content.filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text);
        return make(b.content.data.message.role === 'user' ? 'user' : 'agent', texts.join(' '));
    }
    return null;
}

/** Sessions on this machine, as the plugin API sees them (§5.4 ownership, §5.7). */
export function trackedPluginSessions(opts: {
    machineId: string;
    children: () => Array<{ happySessionId?: string; happySessionMetadataFromLocalWebhook?: { path?: string; name?: string; summary?: { text: string; updatedAt: number }; flavor?: string; machineId?: string; lifecycleState?: string } }>;
    isTurnActive: (sessionId: string) => boolean;
    /** Decrypted log entries (ascending seq) with seq < beforeSeq, read with this machine's session key. */
    readLog: (sessionId: string, limit: number, beforeSeq: number) => Promise<LogEntry[]>;
    /**
     * P3-10: the session's current title and last update from the server (decrypted here). The daemon's own
     * metadata is the spawn-time snapshot — no title yet, no update time — so without this the list said
     * `title: null, updatedAt: 0`. Best-effort, cached for `liveTtlMs`.
     */
    liveInfo?: (sessionId: string) => Promise<{ title?: string; updatedAt?: number } | null>;
    liveTtlMs?: number;
    now?: () => number;
}): LocalSessions {
    const now = opts.now ?? Date.now;
    const ttl = opts.liveTtlMs ?? 60_000;
    const cache = new Map<string, { at: number; info: { title?: string; updatedAt?: number } | null }>();
    const live = async (sessionId: string): Promise<{ title?: string; updatedAt?: number } | null> => {
        if (!opts.liveInfo) return null;
        const hit = cache.get(sessionId);
        if (hit && now() - hit.at < ttl) return hit.info;
        let info: { title?: string; updatedAt?: number } | null = null;
        try { info = await opts.liveInfo(sessionId); } catch { info = hit?.info ?? null; }
        cache.set(sessionId, { at: now(), info });
        return info;
    };
    const local = () => opts.children().filter((c) => typeof c.happySessionId === 'string' && c.happySessionId.length > 0
        && (c.happySessionMetadataFromLocalWebhook?.machineId === undefined || c.happySessionMetadataFromLocalWebhook.machineId === opts.machineId));
    return {
        isLocal: (sessionId) => local().some((c) => c.happySessionId === sessionId),
        list: async () => {
            const children = local();
            const ids = new Set(children.map((c) => c.happySessionId!));
            for (const key of cache.keys()) if (!ids.has(key)) cache.delete(key);
            const infos = await mapLimit(children, 8, (c) => live(c.happySessionId!));
            return children.map((c, i) => {
                const m = c.happySessionMetadataFromLocalWebhook;
                const id = c.happySessionId!;
                const fresh = infos[i];
                const title = nonEmpty(fresh?.title) ?? nonEmpty(m?.summary?.text) ?? nonEmpty(m?.name);
                const updatedAt = positive(fresh?.updatedAt) ?? positive(m?.summary?.updatedAt);
                return {
                    id,
                    ...(title ? { title } : {}),
                    cwd: m?.path ?? null,
                    agent: m?.flavor ?? null,
                    status: m?.lifecycleState === 'archived' ? 'archived' as const : opts.isTurnActive(id) ? 'running' as const : 'idle' as const,
                    ...(updatedAt ? { updatedAt } : {}),
                };
            });
        },
        readMessages: async (sessionId, limit, before) => {
            const beforeSeq = before ? Number(before) : 2147483647;
            // Over-read: most log entries are tool calls / lifecycle, not text.
            const entries = await opts.readLog(sessionId, Math.min(500, limit * 10), beforeSeq);
            const messages = entries.map(messageFromLogEntry).filter((m): m is LocalSessionMessage => m !== null).slice(-limit);
            const oldestSeq = entries.length > 0 ? entries[0].seq : null;
            return { messages, cursor: oldestSeq !== null && oldestSeq > 1 && entries.length >= Math.min(500, limit * 10) ? String(oldestSeq) : null };
        },
    };
}
