import { basename } from 'node:path';
import { Incoming, saveResult, transferId } from './files';
import { randomBytes } from 'node:crypto';
import {
    BROWSER_CHUNK, BROWSER_LEASE, type BrowserFamily, BrowserControlSchema, BrowserReplySchema, BrowserStatusSchema,
    type BrowserAction, type BrowserTarget, type BrowserLease, type BrowserReply, type BrowserStatus,
} from '@slopus/happy-wire';
import { openUserScopedSocket } from '@/api/userSocket';

export type BrowserRpc = (machine: string, request: BrowserLease) => Promise<BrowserReply>;

/** Use the account that authenticated this wrapper, even if the CLI subsequently changes accounts. */
export async function browserRpc(token: string, machine: string, request: BrowserLease): Promise<BrowserReply> {
    const socket = await openUserScopedSocket(token, { connectTimeoutMs: 4000 });
    try {
        const ack = await socket.rpcCall({ method: machine + ':' + BROWSER_LEASE, params: JSON.stringify(request) },
            request.op === 'act' ? 20_000 : request.op === 'open' ? 12_000 : 6000);
        if (!ack.ok || typeof ack.result !== 'string') throw new Error('Browser machine unavailable');
        return BrowserReplySchema.parse(JSON.parse(ack.result));
    } finally { socket.close(); }
}

export function browserEligible(env: NodeJS.ProcessEnv = process.env): boolean {
    return !env.VH_TEAM_SCOPE_FILE && !env.VH_ORG_ROOM_ID && !env.VH_ORG_ID &&
        env.VH_ORG_DELEGATED !== '1' && env.VH_ORG_READONLY !== '1';
}

type Target = { pairingId?: string; machineId: string; lease: string; code: string; revoked: boolean; approvalScope?: symbol;
    browser?: BrowserFamily; incoming: Incoming; saved?: string; transferring?: boolean };
const idle = { phase: 'idle' } as const;

/** Never let a model supply its own routing, or reuse a revoked binding. */
export class BrowserSession {
    // Harnesses may queue or combine prompts. A later ready event cannot prove
    // that a shared prompt has finished. Do not grant this wrapper a fresh lease.
    private shared = false;
    onSharedMessage() {
        this.shared = true;
        this.stop();
    }

    private paused?: string;
    private opening?: Promise<BrowserStatus>;
    private current?: Target;
    constructor(private call: BrowserRpc, private cwd = process.cwd(),
        private preview?: (path: string) => Promise<boolean>,
        private readTarget?: () => Promise<BrowserTarget | null>) {}

    // Process-local identity, never the lease or the short code shown to the user.
    approvalScope(): symbol | undefined {
        return this.current?.revoked ? undefined : this.current?.approvalScope;
    }

    private async release(target: Target): Promise<BrowserStatus> {
        target.revoked = true;
        target.incoming.clear();
        try {
            const result = await this.call(target.machineId, { op: 'release', lease: target.lease });
            if (result.phase !== 'idle') throw new Error('Unconfirmed');
            if (this.current === target) this.current = undefined;
            return idle;
        } catch {
            return { phase: 'failed', reason: 'unavailable', machineId: target.machineId, code: target.code };
        }
    }

    private stopped = false;
    stop() {
        this.stopped = true;
        if (this.current) void this.release(this.current);
    }

    // Read on first real use (including sessions with no Web client attached).
    // A concurrent open joins the same request. No selector is model-controlled.
    private async openPreferred(manual = false): Promise<BrowserStatus> {
        if (!this.readTarget || this.shared || !browserEligible()) return idle;
        if (this.opening) return this.opening;
        if (this.current) return this.control({ op: 'status' });
        const read = this.readTarget;
        this.opening = (async (): Promise<BrowserStatus> => {
            let pref: BrowserTarget | null;
            try { pref = await read(); }
            catch { return { phase: 'failed', reason: 'unavailable' }; }
            if (!pref || this.shared || !browserEligible() || this.stopped) return idle;
            if (this.current) return this.control({ op: 'status' });
            if (manual) this.paused = undefined;
            if (this.paused === '*' || this.paused === pref.pairingId) return idle;
            return this.start(pref, pref.pairingId);
        })();
        try { return await this.opening; }
        finally { this.opening = undefined; }
    }

    private async start(req: { machineId: string; browser?: BrowserFamily }, pairingId?: string): Promise<BrowserStatus> {
        const target: Target = { machineId: req.machineId, browser: req.browser, pairingId, incoming: new Incoming(),
            lease: randomBytes(32).toString('hex'), code: randomBytes(4).toString('hex').toUpperCase(), revoked: false };
        this.current = target;
        try {
            const result = await this.call(target.machineId, pairingId
                ? { op: 'open', lease: target.lease, pairingId }
                : { op: 'connect', lease: target.lease, code: target.code, ...(target.browser ? { browser: target.browser } : {}) });
            if (this.current !== target || target.revoked) return this.release(target);
            return this.view(target, result);
        } catch {
            target.revoked = true;
            const status = await this.release(target);
            return { ...status, phase: 'failed', reason: 'unavailable' };
        }
    }

    async control(raw: unknown): Promise<BrowserStatus> {
        const parsed = BrowserControlSchema.safeParse(raw);
        if (!parsed.success || !browserEligible()) return { phase: 'failed', reason: 'denied' };
        const req = parsed.data;
        if ((this.shared || this.stopped) && (req.op === 'connect' || req.op === 'open')) return { phase: 'failed', reason: 'denied' };
        if (req.op === 'open') return this.openPreferred(true);
        if (req.op === 'connect' && !this.current) return this.start(req);
        const target = this.current;
        if (!target) return idle;
        if (req.op === 'release' && req.code === target.code) {
            this.paused = target.pairingId ?? '*';
            const released = this.release(target);
            if (!target.pairingId && this.readTarget) {
                // Taking over a manual session must not suppress a later pairing.
                const choice = await this.readTarget().catch(() => undefined);
                if (this.paused === '*' && choice !== undefined) this.paused = choice?.pairingId;
            }
            return released;
        }
        if (target.revoked) return this.release(target);
        if (req.op === 'stage' || req.op === 'clear' || req.op === 'show') {
            if (!target.approvalScope || req.code !== target.code) throw Error('Inactive browser grant');
            if (req.op === 'stage' && !target.incoming.accept(req)) throw Error('Invalid file chunk');
            if (req.op === 'clear') target.incoming.clear();
            if (req.op === 'show' && (!target.saved || req.file !== basename(target.saved) || !await this.preview?.(target.saved)))
                throw Error('Preview unavailable');
            if (this.current !== target || target.revoked) return idle;
            return this.view(target, { phase: 'connected' });
        }
        try {
            return this.view(target, await this.call(target.machineId, { op: 'status', lease: target.lease }));
        } catch {
            return { phase: 'failed', reason: 'unavailable', code: target.code, machineId: target.machineId };
        }
    }

    private view(target: Target, reply: BrowserReply): BrowserStatus {
        if (this.current !== target || target.revoked) return idle;
        const status = BrowserStatusSchema.parse(reply);
        if (status.phase === 'idle' || status.phase === 'failed') {
            if (target.pairingId && status.reason === 'closed') this.paused = target.pairingId;
            this.current = undefined;
            return status;
        }
        if (status.phase === 'connected') target.approvalScope ??= Symbol();
        return { ...status, code: target.code, machineId: target.machineId, browser: target.browser,
            staged: target.incoming.complete()?.file, saved: target.saved && basename(target.saved) };
    }

    async act(input: BrowserAction): Promise<BrowserReply> {
        return this.perform(input, true);
    }

    private async perform(input: BrowserAction, retry: boolean): Promise<BrowserReply> {
        if (input.action === 'tabs' && (!this.current || this.opening) && !this.shared && !this.stopped && browserEligible()) {
            const started = await this.openPreferred();
            if (started.phase !== 'connected') return started;
        }
        const target = this.current;
        if (!target || target.revoked || this.shared || !browserEligible()) return idle;
        if (target.transferring) return { phase: 'connected', reason: 'busy' };
        const active = () => this.current === target && !target.revoked && browserEligible();
        const call = (req: BrowserLease) => this.call(target.machineId, req);
        const { lease } = target;
        target.transferring = true;
        try {
            // An offline device may have missed the explicit release. Before
            // every paired action verify that the account still selects it.
            if (target.pairingId) {
                const selected = await this.readTarget?.();
                if (!active()) return idle;
                if (selected?.pairingId !== target.pairingId || selected.machineId !== target.machineId) {
                    await this.release(target);
                    return idle;
                }
            }
            const staged = target.incoming.complete();
            if (input.action === 'files') {
                const status = this.view(target, await call({ op: 'status', lease }));
                if (status.phase !== 'connected' || !active()) return status;
                const file = target.incoming.complete();
                return { phase: 'connected', text: JSON.stringify({
                    upload: file ? { file: file.file, size: file.bytes.length } : null, saved: target.saved,
                }) };
            }
            let transfer: string | undefined;
            if (input.action === 'upload') {
                if (!staged || staged.file !== input.file) return { phase: 'connected', reason: 'file' };
                transfer = transferId();
                for (let offset = 0; offset < staged.bytes.length; offset += BROWSER_CHUNK) {
                    if (!active() || staged !== target.incoming.complete()) return idle;
                    const data = staged.bytes.subarray(offset, offset + BROWSER_CHUNK).toString('base64');
                    const part = await call({ op: 'put', lease, transfer, offset, data, size: staged.bytes.length, file: staged.file });
                    if (part.phase !== 'connected' || part.reason) return part;
                }
                if (!active() || staged !== target.incoming.complete()) return idle;
            }
            const result = await call({ op: 'act', lease, input, ...(transfer ? { transfer } : {}) });
            if (!active()) return idle;
            if (result.phase === 'idle') {
                this.view(target, result);
                if (retry && target.pairingId && result.reason === 'expired' && input.action === 'tabs') {
                    return this.perform(input, false);
                }
            }
            if (result.phase !== 'connected' || result.reason) return result;
            if (transfer && staged === target.incoming.complete()) target.incoming.clear();
            if (!result.asset) return result;
            if (input.action !== 'download' && input.action !== 'record_stop') throw Error('Unexpected result');
            const asset = result.asset;
            const incoming = new Incoming();
            for (let offset = 0; offset < asset.size; offset += BROWSER_CHUNK) {
                if (!active()) return idle;
                const part = await call({ op: 'read', lease, transfer: asset.transfer, offset });
                if (!active() || part.phase !== 'connected') return idle;
                if (part.reason || !part.data || !incoming.accept({ ...asset, data: part.data, offset })) throw Error('Incomplete download');
            }
            const content = incoming.complete();
            if (!content) throw Error('Truncated file');
            const path = await saveResult(this.cwd, content, active);
            target.saved = path;
            return { phase: 'connected', text: JSON.stringify({ path, size: asset.size }) };
        } catch {
            return active() ? { phase: 'failed', reason: 'unavailable' } : idle;
        } finally {
            target.transferring = false;
        }
    }
}
