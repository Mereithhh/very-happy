import { randomBytes } from 'node:crypto';
import {
    BROWSER_LEASE, BrowserControlSchema, BrowserReplySchema, BrowserStatusSchema,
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

type Target = { machineId: string; lease: string; code: string; revoked: boolean; approvalScope?: symbol };
const idle = { phase: 'idle' } as const;

/** Never let a model supply its own routing, or reuse a revoked binding. */
export class BrowserSession {
    private current?: Target;
    constructor(private call: BrowserRpc) {}

    // Process-local identity, never the lease or the short code shown to the user.
    approvalScope(): symbol | undefined {
        return this.current?.revoked ? undefined : this.current?.approvalScope;
    }

    private async release(target: Target): Promise<BrowserStatus> {
        target.revoked = true;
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
        if (req.op === 'connect' && !this.current) {
            this.current = { machineId: req.machineId, lease: randomBytes(32).toString('hex'),
                code: randomBytes(4).toString('hex').toUpperCase(), revoked: false };
            const target = this.current;
            try {
                const result = await this.call(target.machineId, { op: 'connect', lease: target.lease, code: target.code });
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
        return { ...status, code: target.code, machineId: target.machineId };
    }

    async act(input: BrowserAction): Promise<BrowserReply> {
        const target = this.current;
        if (!target || target.revoked || !browserEligible()) return idle;
        try {
            const result = await this.call(target.machineId, { op: 'act', lease: target.lease, input });
            if (target !== this.current || target.revoked) return idle;
            if (result.phase === 'idle') this.current = undefined;
            return result;
        } catch {
            return { phase: 'failed', reason: 'unavailable' };
        }
    }
}
