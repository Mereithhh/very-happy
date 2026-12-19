import { randomBytes } from 'node:crypto';
import { createIdentity, type BrowserPairStore, type PairIdentity } from './pairing';
import { Incoming, transferId, type FileBytes } from './files';
import { BROWSER_CHUNK, BROWSER_FILE_LIMIT, BrowserLeaseSchema, BrowserPairRequestSchema, type BrowserAction, type BrowserFamily, type BrowserStatus, type BrowserReply } from '@slopus/happy-wire';
import { connectChrome, type ApprovedTabs } from './chrome';

type Pairing = {
    id: string;
    code: string;
    browser: BrowserFamily;
    controller: AbortController;
    deadline?: ReturnType<typeof setTimeout>;
    saved?: PairIdentity;
    connection?: ApprovedTabs;
};
type Entry = {
    controller: AbortController;
    timer?: ReturnType<typeof setTimeout>;
    pairing?: Pairing;
    tabs?: ApprovedTabs;
    action?: BrowserAction['action'];
    busy?: boolean;
    incoming?: Incoming;
    outgoing?: FileBytes & { transfer: string; offset: number };
};
const closed = { phase: 'idle', reason: 'closed' } as const;
const IDLE_MS = 10 * 60_000;

/** Target daemon. Only actions renew a lease, never UI polling. */
export class BrowserLeases {
    // Release and connect can arrive on different sockets in either order.
    private revoked = new Map<string, { until: number; expired: boolean }>();
    private entries = new Map<string, Entry>();
    constructor(private connect = connectChrome, private store?: BrowserPairStore) {
        const saved = this.store?.load();
        if (saved) this.pairing = { saved, id: saved.id, code: '', browser: saved.browser, controller: new AbortController() };
    }

    private pairing?: Pairing;

    private unpair(pairing: Pairing, forget = true) {
        if (this.pairing !== pairing) return;
        if (forget && pairing.saved) this.store?.forget();
        this.pairing = undefined;
        clearTimeout(pairing.deadline);
        for (const [key, entry] of this.entries) if (entry.pairing === pairing) this.release(key);
        pairing.controller.abort();
        pairing.connection?.close();
    }

    // Encrypted machine RPC, available to the owner in Settings only. No tool
    // can create a pairing. Pair IDs never grant access after disconnection.
    pair(raw: unknown): BrowserStatus {
        const request = BrowserPairRequestSchema.safeParse(raw);
        if (!request.success) return { phase: 'failed', reason: 'invalid' };
        const req = request.data;
        if (req.op === 'pair' && this.pairing?.id !== req.pairingId) {
            if (this.pairing) this.unpair(this.pairing);
            const pair: Pairing = { id: req.pairingId, code: randomBytes(4).toString('hex').toUpperCase(),
                browser: req.browser, controller: new AbortController() };
            this.pairing = pair;
            const drop = () => this.unpair(pair);
            pair.deadline = setTimeout(drop, 90_000);
            const identity = createIdentity(pair.id, pair.browser);
            void this.connect(pair.code, pair.controller.signal, drop, undefined, pair.browser, { mode: 'pair', identity }).then(connection => {
                if (this.pairing !== pair) { connection.close(); return; }
                clearTimeout(pair.deadline);
                if (connection.paired) {
                    this.store?.save(identity);
                    pair.saved = identity;
                }
                pair.connection = connection;
            }).catch(drop);
        }
        const pair = this.pairing;
        if (!pair || pair.id !== req.pairingId) return closed;
        if (req.op === 'unpair') { this.unpair(pair); return closed; }
        return pair.connection || pair.saved ? { phase: 'connected', browser: pair.browser, persistent: !!pair.saved,
            tabs: [...this.entries.values()].filter(e => e.pairing === pair && e.tabs).length }
            : { phase: 'pending', code: pair.code, browser: pair.browser };
    }

    private release(key: string, expired = false) {
        this.revoked.set(key, { until: Date.now() + 90_000, expired });
        if (this.revoked.size > 512) this.revoked.delete(this.revoked.keys().next().value!);
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        clearTimeout(entry.timer);
        entry.controller.abort();
        entry.tabs?.close();
    }

    shutdown() {
        if (this.pairing) this.unpair(this.pairing, false);
        for (const key of this.entries.keys()) this.release(key);
    }

    private arm(key: string, entry: Entry, ms: number) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this.release(key, ms === IDLE_MS), ms);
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
        if (req.op === 'open') {
            const pairing = this.pairing;
            if (!pairing || (!pairing.saved && !pairing.connection?.openPage) || pairing.id !== req.pairingId || (this.revoked.get(key)?.until ?? 0) > Date.now()) return closed;
            if (entry || this.entries.size >= 4) return { phase: 'failed', reason: 'busy' };
            const fresh: Entry = { controller: new AbortController(), pairing };
            this.entries.set(key, fresh);
            this.arm(key, fresh, 9_000);
            const drop = () => { if (this.entries.get(key) === fresh) this.release(key); };
            try {
                const tabs = pairing.saved
                    ? await this.connect(randomBytes(4).toString('hex').toUpperCase(), fresh.controller.signal, drop,
                        undefined, pairing.browser, { mode: 'open', identity: pairing.saved, revoked: () => this.unpair(pairing) })
                    : await pairing.connection!.openPage!(drop);
                if (this.entries.get(key) !== fresh) { tabs.close(); return closed; }
                fresh.tabs = tabs;
                this.arm(key, fresh, IDLE_MS);
                return { phase: 'connected', tabs: tabs.count() };
            } catch {
                drop();
                return { phase: 'failed', reason: 'unavailable' };
            }
        }
        if (req.op === 'connect') {
            if ((this.revoked.get(key)?.until ?? 0) > Date.now()) return closed;
            if (entry || this.entries.size >= 4) return { phase: 'failed', reason: 'busy' };
            const pending: Entry = { controller: new AbortController() };
            this.entries.set(key, pending);
            this.arm(key, pending, 90_000);
            const drop = () => { if (this.entries.get(key) === pending) this.release(key); };
            void this.connect(req.code, pending.controller.signal, drop, undefined, req.browser).then(tabs => {
                if (this.entries.get(key) !== pending) { tabs.close(); return; }
                pending.tabs = tabs;
                this.arm(key, pending, IDLE_MS);
            }).catch(drop);
            return { phase: 'pending' };
        }
        if (!entry) return this.revoked.get(key)?.expired ? { phase: 'idle', reason: 'expired' } : closed;
        const tabs = entry.tabs;
        if (!tabs) return { phase: 'pending' };
        const status = () => ({
            phase: 'connected' as const, tabs: tabs.count(), action: entry.action, recording: tabs.recording?.(), busy: !!entry.busy,
        });
        if (req.op === 'status') return status();
        if (entry.busy) return { ...status(), reason: 'busy' };
        if (req.op === 'put') {
            entry.incoming ??= new Incoming();
            return entry.incoming.accept(req) ? status() : { ...status(), reason: 'file' };
        }
        if (req.op === 'read') {
            const file = entry.outgoing;
            if (!file || file.transfer !== req.transfer || file.offset !== req.offset) return { ...status(), reason: 'file' };
            const part = file.bytes.subarray(req.offset, req.offset + BROWSER_CHUNK);
            file.offset += part.length;
            if (file.offset >= file.bytes.length) entry.outgoing = undefined;
            return { ...status(), data: part.toString('base64') };
        }
        const upload = entry.incoming?.complete();
        if (req.input.action === 'upload') {
            if (!upload || upload.transfer !== req.transfer || upload.file !== req.input.file) return { ...status(), reason: 'file' };
            entry.incoming?.clear();
        }
        entry.busy = true;
        entry.action = req.input.action;
        // Even a hung transport must not keep a tool alive past the relay deadline.
        this.arm(key, entry, 18_000);
        try {
            const { output, ...result } = await tabs.run(req.input, req.input.action === 'upload' ? upload : undefined);
            if (this.entries.get(key) !== entry) return closed;
            if (output) {
                if (!output.bytes.length || output.bytes.length > BROWSER_FILE_LIMIT) return { ...status(), reason: 'file' };
                const transfer = transferId();
                entry.outgoing = { ...output, transfer, offset: 0 };
                return { ...status(), busy: false, asset: { transfer, file: output.file, size: output.bytes.length } };
            }
            return this.entries.get(key) === entry ? { ...status(), busy: false, ...result } : closed;
        } catch {
            return this.entries.get(key) === entry ? { ...status(), busy: false, reason: 'action_failed' } : closed;
        } finally {
            entry.busy = false;
            if (this.entries.get(key) === entry) this.arm(key, entry, IDLE_MS);
        }
    }
}
