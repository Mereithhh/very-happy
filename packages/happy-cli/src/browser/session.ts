import { basename } from 'node:path';
import { Incoming, saveResult, transferId } from './files';
import { randomBytes } from 'node:crypto';
import {
    BROWSER_CHUNK, BROWSER_LEASE, type BrowserFamily, BrowserControlSchema, BrowserReplySchema, BrowserStatusSchema,
    type BrowserAction, type BrowserLease, type BrowserReply, type BrowserStatus,
} from '@slopus/happy-wire';
import { openUserScopedSocket } from '@/api/userSocket';

export type BrowserRpc = (machine: string, request: BrowserLease) => Promise<BrowserReply>;

/** Use the account that authenticated this wrapper, even if the CLI subsequently changes accounts. */
export async function browserRpc(token: string, machine: string, request: BrowserLease): Promise<BrowserReply> {
    const socket = await openUserScopedSocket(token, { connectTimeoutMs: 4000 });
    try {
        const ack = await socket.rpcCall({ method: machine + ':' + BROWSER_LEASE, params: JSON.stringify(request) },
            request.op === 'act' ? 20_000 : 6000);
        if (!ack.ok || typeof ack.result !== 'string') throw new Error('Browser machine unavailable');
        return BrowserReplySchema.parse(JSON.parse(ack.result));
    } finally { socket.close(); }
}

export function browserEligible(env: NodeJS.ProcessEnv = process.env): boolean {
    return !env.VH_TEAM_SCOPE_FILE && !env.VH_ORG_ROOM_ID && !env.VH_ORG_ID &&
        env.VH_ORG_DELEGATED !== '1' && env.VH_ORG_READONLY !== '1';
}

type Target = { machineId: string; lease: string; code: string; revoked: boolean; approvalScope?: symbol;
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

    private current?: Target;
    constructor(private call: BrowserRpc, private cwd = process.cwd(),
        private preview?: (path: string) => Promise<boolean>) {}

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

    stop() {
        if (this.current) void this.release(this.current);
    }

    async control(raw: unknown): Promise<BrowserStatus> {
        const parsed = BrowserControlSchema.safeParse(raw);
        if (!parsed.success || !browserEligible()) return { phase: 'failed', reason: 'denied' };
        const req = parsed.data;
        if (this.shared && req.op === 'connect') return { phase: 'failed', reason: 'denied' };
        if (req.op === 'connect' && !this.current) {
            this.current = { machineId: req.machineId, browser: req.browser, incoming: new Incoming(), lease: randomBytes(32).toString('hex'),
                code: randomBytes(4).toString('hex').toUpperCase(), revoked: false };
            const target = this.current;
            try {
                const result = await this.call(target.machineId, { op: 'connect', lease: target.lease, code: target.code, ...(target.browser ? { browser: target.browser } : {}) });
                // A release may have overtaken the initial call on a second socket.
                if (this.current !== target || target.revoked) return this.release(target);
                return this.view(target, result);
            } catch {
                // Delivery is uncertain. No actions are allowed until explicitly connected again.
                target.revoked = true;
                const status = await this.release(target);
                return { ...status, phase: 'failed', reason: 'unavailable' };
            }
        }
        const target = this.current;
        if (!target) return idle;
        if (req.op === 'release' && req.code === target.code) return this.release(target);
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
            this.current = undefined;
            return status;
        }
        if (status.phase === 'connected') target.approvalScope ??= Symbol();
        return { ...status, code: target.code, machineId: target.machineId, browser: target.browser,
            staged: target.incoming.complete()?.file, saved: target.saved && basename(target.saved) };
    }

    async act(input: BrowserAction): Promise<BrowserReply> {
        const target = this.current;
        if (!target || target.revoked || !browserEligible()) return idle;
        if (target.transferring) return { phase: 'connected', reason: 'busy' };
        const active = () => this.current === target && !target.revoked && browserEligible();
        const call = (req: BrowserLease) => this.call(target.machineId, req);
        const { lease } = target;
        target.transferring = true;
        try {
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
            if (result.phase === 'idle') this.current = undefined;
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
