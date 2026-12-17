import { BrowserLeaseSchema, type BrowserAction, type BrowserReply } from '@slopus/happy-wire';
import { connectChrome, type ApprovedTabs } from './chrome';

type Entry = {
    controller: AbortController;
    timer?: ReturnType<typeof setTimeout>;
    tabs?: ApprovedTabs;
    action?: BrowserAction['action'];
    busy?: boolean;
};
const closed = { phase: 'idle', reason: 'closed' } as const;
const IDLE_MS = 10 * 60_000;

/** Target daemon. Only actions renew a lease, never UI polling. */
export class BrowserLeases {
    // Release and connect can arrive on different sockets in either order.
    private revoked = new Map<string, number>();
    private entries = new Map<string, Entry>();
    constructor(private connect = connectChrome) {}

    private release(key: string) {
        this.revoked.set(key, Date.now() + 90_000);
        if (this.revoked.size > 512) this.revoked.delete(this.revoked.keys().next().value!);
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        clearTimeout(entry.timer);
        entry.controller.abort();
        entry.tabs?.close();
    }

    shutdown() {
        for (const key of this.entries.keys()) this.release(key);
    }

    private arm(key: string, entry: Entry, ms: number) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this.release(key), ms);
        entry.timer.unref();
    }

    async handle(raw: unknown): Promise<BrowserReply> {
        const parsed = BrowserLeaseSchema.safeParse(raw);
        if (!parsed.success) return { phase: 'failed', reason: 'invalid' };
        const req = parsed.data;
        const key = req.lease;
        const entry = this.entries.get(key);
        if (req.op === 'release') {
            this.release(key);
            return { phase: 'idle' };
        }
        if (req.op === 'connect') {
            if ((this.revoked.get(key) ?? 0) > Date.now()) return closed;
            if (entry || this.entries.size >= 4) return { phase: 'failed', reason: 'busy' };
            const pending: Entry = { controller: new AbortController() };
            this.entries.set(key, pending);
            this.arm(key, pending, 90_000);
            const drop = () => { if (this.entries.get(key) === pending) this.release(key); };
            void this.connect(req.code, pending.controller.signal, drop).then(tabs => {
                if (this.entries.get(key) !== pending) { tabs.close(); return; }
                pending.tabs = tabs;
                this.arm(key, pending, IDLE_MS);
            }).catch(drop);
            return { phase: 'pending' };
        }
        if (!entry) return closed;
        const tabs = entry.tabs;
        if (!tabs) return { phase: 'pending' };
        const status = () => ({
            phase: 'connected' as const, tabs: tabs.count(), action: entry.action, busy: !!entry.busy,
        });
        if (req.op === 'status') return status();
        if (entry.busy) return { ...status(), reason: 'busy' };
        entry.busy = true;
        entry.action = req.input.action;
        // Even a hung transport must not keep a tool alive past the relay deadline.
        this.arm(key, entry, 18_000);
        try {
            const result = await tabs.run(req.input);
            return this.entries.get(key) === entry ? { ...status(), busy: false, ...result } : closed;
        } catch {
            return this.entries.get(key) === entry ? { ...status(), busy: false, reason: 'action_failed' } : closed;
        } finally {
            entry.busy = false;
            if (this.entries.get(key) === entry) this.arm(key, entry, IDLE_MS);
        }
    }
}
