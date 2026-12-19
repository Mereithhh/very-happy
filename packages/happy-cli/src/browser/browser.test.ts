import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserPairStore, createIdentity, publicId } from './pairing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerBrowserTool } from './tool';
import { Incoming, safeDownloadName } from './files';
import { browserList } from './chrome';
import { safeLog } from './pageTools';
import { BROWSER_FILE_LIMIT, BrowserActionSchema, BrowserControlSchema, type BrowserLease } from '@slopus/happy-wire';
import { BrowserLeases } from './leases';
import { BrowserSession, browserEligible } from './session';
import { isSafeHappyMcpTool } from '@/utils/safeHappyMcpTools';

const grant = { op: 'connect', lease: 'a'.repeat(64), code: 'ABCDEF12' } as const;
const target = { op: 'connect', machineId: 'desktop' } as const;
const status = { op: 'status', lease: grant.lease };
const tabs = { action: 'tabs' } as const;
const act = { op: 'act', lease: grant.lease, input: tabs };
const remote = () => ({ count: () => 1, run: vi.fn(async () => ({ text: 'private' })), close: vi.fn() });

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('browser authority', () => {
    it('rejects non-page capabilities, non-web URLs, forged destinations and stale selectors', () => {
        for (const bad of ['file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'https://a:b@site.test']) {
            expect(BrowserActionSchema.safeParse({ action: 'navigate', tab: 1, url: bad }).success).toBe(false);
        }
        expect(BrowserActionSchema.safeParse({ action: 'click', tab: 1, ref: 'e2 >> css=body' }).success).toBe(false);
        expect(BrowserActionSchema.safeParse({ action: 'tabs', lease: grant.lease }).success).toBe(false);
        expect(BrowserActionSchema.safeParse({ action: 'eval' }).success).toBe(false);
        expect(BrowserControlSchema.safeParse({ ...target, machineId: 'm:other' }).success).toBe(false);
        expect(isSafeHappyMcpTool('mcp__happy__browser')).toBe(false);
        for (const key of ['VH_ORG_ID', 'VH_ORG_ROOM_ID', 'VH_TEAM_SCOPE_FILE', 'VH_ORG_DELEGATED', 'VH_ORG_READONLY']) {
            expect(browserEligible({ [key]: '1' })).toBe(false);
        }
    });

    it('limits simultaneous approvals, expires unapproved and idle grants even if polled', async () => {
        vi.useFakeTimers();
        const mock = remote();
        const daemon = new BrowserLeases(async code => code === grant.code ? mock : new Promise(() => {}));
        await daemon.handle(grant);
        for (const k of 'bcd') await daemon.handle({ ...grant, lease: k.repeat(64), code: '00000000' });
        expect(await daemon.handle({ ...grant, lease: 'e'.repeat(64) })).toMatchObject({ reason: 'busy' });
        expect(await daemon.handle({ ...act, lease: 'b'.repeat(64) })).toEqual({ phase: 'pending' });
        await vi.advanceTimersByTimeAsync(90001);
        expect(await daemon.handle({ ...status, lease: 'b'.repeat(64) })).toMatchObject({ phase: 'idle' });
        expect(await daemon.handle(status)).toMatchObject({ phase: 'connected' });
        await vi.advanceTimersByTimeAsync(510000);
        expect(await daemon.handle(act)).toMatchObject({ phase: 'idle' });
        expect(mock.close).toHaveBeenCalledTimes(1);
    });

    it('isolates two wrappers, omits private results from status, and binds release to the current code', async () => {
        const daemon = new BrowserLeases(async () => remote());
        const call = vi.fn(async (_id: string, req: BrowserLease) => daemon.handle(req));
        const a = new BrowserSession(call), b = new BrowserSession(call);
        const { code } = await a.control(target);
        expect(await a.act(tabs)).toMatchObject({ text: 'private' });
        expect(await b.act(tabs)).toEqual({ phase: 'idle' });
        const stale = await a.control({ op: 'release', code: code === '01020304' ? '11110000' : '01020304' });
        expect(stale).toMatchObject({ phase: 'connected', code });
        expect(stale).not.toHaveProperty('lease');
        expect(stale).not.toHaveProperty('text');
        expect(await a.control({ op: 'release', code })).toEqual({ phase: 'idle' });
        expect(await a.act(tabs)).toEqual({ phase: 'idle' });
        daemon.shutdown();
    });

    it('rejects parallel tools and ignores a result arriving after takeover', async () => {
        let finish!: (value: { text: string }) => void;
        const mock = remote();
        mock.run.mockImplementation(() => new Promise(r => { finish = r; }));
        const daemon = new BrowserLeases(async () => mock);
        await daemon.handle(grant);
        const inflight = daemon.handle(act);
        expect(await daemon.handle(act)).toMatchObject({ reason: 'busy' });
        await daemon.handle({ ...status, op: 'release' });
        finish({ text: 'private' });
        expect(await inflight).toEqual({ phase: 'idle', reason: 'closed' });
        expect(mock.close).toHaveBeenCalledTimes(1);
    });

    it('never replays an action and locally revokes if the machine fails to acknowledge release', async () => {
        const call = vi.fn().mockResolvedValueOnce({ phase: 'pending' }).mockRejectedValue(new Error('offline'));
        const session = new BrowserSession(call);
        const { code } = await session.control(target);
        expect(await session.act(tabs)).toMatchObject({ reason: 'unavailable' });
        expect(await session.control({ op: 'release', code })).toMatchObject({ phase: 'failed', code });
        expect(await session.act(tabs)).toEqual({ phase: 'idle' });
        expect(call).toHaveBeenCalledTimes(3);
    });

    it('does not open a window if release arrives before a delayed connect', async () => {
        const launch = vi.fn(async () => remote());
        const daemon = new BrowserLeases(launch);
        await daemon.handle({ ...status, op: 'release' });
        expect(await daemon.handle(grant)).toMatchObject({ phase: 'idle' });
        expect(launch).not.toHaveBeenCalled();
    });

    it('closes a delayed handshake that lost the race with cancellation', async () => {
        let finish!: (value: ReturnType<typeof remote>) => void;
        const daemon = new BrowserLeases(() => new Promise(r => { finish = r; }));
        await daemon.handle(grant);
        daemon.shutdown();
        const mock = remote();
        finish(mock);
        await Promise.resolve();
        expect(mock.close).toHaveBeenCalledOnce();
        expect(await daemon.handle(act)).toMatchObject({ phase: 'idle' });
    });
});

describe('browser files and diagnostics', () => {
    it('keeps text arrays and object-shaped MCP results in sync and refuses broken lists', async () => {
        let text = '[]';
        const session = new BrowserSession(async () => ({ phase: 'connected', text }));
        await session.control(target);
        const server = new McpServer({ name: 'test-browser', version: '1' });
        registerBrowserTool(server, session);
        const client = new Client({ name: 'test-harness', version: '1' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(a), client.connect(b)]);
        const call = (args: object) => client.callTool({ name: 'browser', arguments: { ...args } });
        try {
            for (const action of ['tabs', 'console', 'network']) {
                const args = action === 'tabs' ? { action } : { action, tab: 1 };
                for (text of ['[]', '[{"tab":1}]']) {
                    const result = await call(args);
                    expect(result.content).toEqual([{ type: 'text', text }]);
                    expect(result.structuredContent).toEqual({ [action]: JSON.parse(text) });
                }
                for (text of ['[{"tab":', '{}', 'null']) {
                    const result = await call(args);
                    expect(result.isError).toBe(true);
                    expect(result.structuredContent).toBeUndefined();
                }
            }
        } finally {
            await client.close();
            await server.close();
        }
    });

    const part = { file: 'sample.txt', transfer: 'a'.repeat(32), offset: 0, data: 'YQ==', size: 2 };
    it('rejects paths, commands, unrecognized browsers and oversized files', () => {
        for (const file of ['/etc/passwd', '..', '.env', 'dir/file.txt', 'C:\\windows', 'a\nb']) {
            expect(BrowserActionSchema.safeParse({ action: 'upload', tab: 1, file }).success).toBe(false);
        }
        expect(BrowserControlSchema.safeParse({ ...target, browser: '/bin/sh' }).success).toBe(false);
        expect(BrowserControlSchema.safeParse({ ...target, browser: 'edge' }).success).toBe(true);
        expect(BrowserControlSchema.safeParse({ op: 'stage', ...part, code: grant.code, size: BROWSER_FILE_LIMIT + 1 }).success).toBe(false);
        expect(BrowserActionSchema.safeParse({ action: 'download', tab: 1, ref:'e1', url:'https://example.org' }).success).toBe(false);
        expect(safeDownloadName('../../test.command')).toBe('test.command.bin');
        expect(safeDownloadName('nul.txt')).toBe('download.bin');
        expect(safeLog('https://host.example/foo?token=abcd')).not.toContain('abcd');
        expect(safeLog('cookie: abcdef')).not.toContain('abcdef');
    });

    it('limits list replies without cutting encoded strings or partial rows', () => {
        const row = { text: '\u0001'.repeat(640) };
        const rows = Array.from({ length: 60 }, () => row);
        const encoded = browserList(rows);
        const kept = JSON.parse(encoded);
        expect(encoded.length).toBeLessThanOrEqual(65536);
        expect(kept.length).toBeGreaterThan(0);
        expect(kept.length).toBeLessThan(rows.length);
        expect(kept).toEqual(rows.slice(0, kept.length));
        expect(browserList([])).toBe('[]');
    });

    it('never combines partial, reordered or unrelated transfers', () => {
        const file = new Incoming();
        expect(file.accept({ ...part, offset: 1 })).toBe(false);
        expect(file.accept({ ...part, data: 'YQ=' })).toBe(false);
        expect(file.accept(part)).toBe(true);
        expect(file.accept({ ...part, transfer:'different', offset:1 })).toBe(false);
        expect(file.accept({ ...part, file:'renamed', offset:1 })).toBe(false);
        expect(file.complete()).toBeUndefined();
        expect(file.accept({ ...part, offset:1 })).toBe(true);
        expect(file.complete()?.bytes.toString()).toBe('aa');
        file.clear();
        expect(file.complete()).toBeUndefined();
    });

    it('requires a live grant to stage, list, preview and send a file', async () => {
        const mock = remote();
        const daemon = new BrowserLeases(async () => mock);
        const session = new BrowserSession(async (_id, req) => daemon.handle(req));
        const { code } = await session.control({ ...target, browser:'edge' });
        const stage = { op:'stage', ...part, size:1, code };
        await expect(session.control(stage)).rejects.toThrow();
        expect(await session.control({op:'status'})).toMatchObject({phase:'connected', browser:'edge'});
        await expect(session.control({ ...stage, code: code === grant.code ? 'FFFFFFFF' : grant.code })).rejects.toThrow();
        await expect(session.control({op:'show', code, file:'secret.txt'})).rejects.toThrow();
        expect(await session.control(stage)).toMatchObject({staged:part.file});
        expect(await session.control({op:'clear',code})).not.toHaveProperty('staged',part.file);
        expect(await session.act({action:'upload',tab:1,file:part.file})).toMatchObject({reason:'file'});
        await session.control(stage);
        daemon.shutdown();
        expect(await session.act({action:'files'})).toMatchObject({phase:'idle'});
        expect(mock.run).not.toHaveBeenCalled();
    });

    it('cancels an upload between chunks and never dispatches it after takeover', async () => {
        let finish!: () => void;
        const mock = remote();
        const daemon = new BrowserLeases(async () => mock);
        const session = new BrowserSession(async (_id, req) => {
            if (req.op === 'put') await new Promise<void>(r => { finish = r; });
            return daemon.handle(req);
        });
        const { code } = await session.control(target);
        await session.control({op:'status'});
        await session.control({op:'stage', ...part, size:1, code});
        const action = session.act({action:'upload',tab:1,file:part.file});
        await session.control({op:'release', code});
        finish();
        expect(await action).toMatchObject({phase:'idle'});
        expect(mock.run).not.toHaveBeenCalled();
        daemon.shutdown();
    });
});

it('revokes immediately and refuses another connection after a guest prompt', async () => {
    const rpc = vi.fn(async (_id: string, req: BrowserLease) => req.op === 'release'
        ? { phase: 'idle' as const } : { phase: 'connected' as const, tabs: 1 });
    const session = new BrowserSession(rpc);
    expect((await session.control(target)).phase).toBe('connected');
    session.onSharedMessage();
    expect(await session.act(tabs)).toEqual({ phase: 'idle' });
    expect(await session.control(target)).toEqual({ phase: 'failed', reason: 'denied' });
    expect(rpc.mock.calls.map(([, req]) => req.op)).toEqual(['connect', 'release']);
});

describe('browser pairing', () => {
    const choice = { machineId: 'desktop', browser: 'chrome', pairingId: 'a'.repeat(32) } as const;

    it('keeps the device identity private and scoped to a relay and machine', () => {
        const home = mkdtempSync(join(tmpdir(), 'vh-pair-'));
        try {
            const store = new BrowserPairStore(home, 'relay', 'desktop');
            const identity = createIdentity(choice.pairingId, 'chrome');
            store.save(identity);
            if (process.platform !== 'win32') expect(statSync(join(home, readdirSync(home)[0])).mode & 0o777).toBe(0o600);
            expect(publicId(new BrowserPairStore(home, 'relay', 'desktop').load()!)).toEqual(publicId(identity));
            expect(new BrowserPairStore(home, 'relay', 'other').load()).toBeUndefined();
            expect(new BrowserPairStore(home, 'other', 'desktop').load()).toBeUndefined();
            store.forget();
            expect(store.load()).toBeUndefined();
        } finally { rmSync(home, { recursive: true, force: true }); }
    });

    it('reads preferences only on demand, coalesces opens and stops on offline revocation', async () => {
        const read = vi.fn(async (): Promise<typeof choice | null> => choice);
        const rpc = vi.fn(async (_id: string, req: BrowserLease) =>
            req.op === 'release' ? { phase: 'idle' as const } : { phase: 'connected' as const });
        const session = new BrowserSession(rpc, undefined, undefined, read);
        await session.control({ op: 'status' });
        await session.act({ action: 'snapshot', tab: 1 });
        expect(read).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
        await Promise.all([session.act(tabs), session.act(tabs)]);
        expect(rpc.mock.calls.filter(([, r]) => r.op === 'open')).toHaveLength(1);
        read.mockResolvedValue(null);
        expect(await session.act(tabs)).toMatchObject({ phase: 'idle' });
        expect(rpc.mock.calls.map(([, r]) => r.op)).toEqual(['open', 'act', 'release']);
        expect(await session.act(tabs)).toMatchObject({ phase: 'idle' });
        expect(rpc).toHaveBeenCalledTimes(3);
    });

    it('does not open if a shared message arrives while looking up the device', async () => {
        const rpc = vi.fn();
        const session = new BrowserSession(rpc, undefined, undefined, async () => choice);
        const pending = session.act(tabs);
        session.onSharedMessage();
        expect(await pending).toMatchObject({ phase: 'idle' });
        expect(await session.control({ op: 'open' })).toMatchObject({ reason: 'denied' });
        expect(rpc).not.toHaveBeenCalled();
    });

    it('opens a new page after inactivity, but waits for explicit resume after takeover', async () => {
        vi.useFakeTimers();
        const openPage = vi.fn(async () => remote());
        const daemon = new BrowserLeases(async () => ({ ...remote(), openPage }));
        daemon.pair({ op: 'pair', browser: 'chrome', pairingId: choice.pairingId });
        await vi.advanceTimersByTimeAsync(1);
        const session = new BrowserSession((_, req) => daemon.handle(req), undefined, undefined, async () => choice);
        expect(await session.act(tabs)).toMatchObject({ text: 'private' });
        await vi.advanceTimersByTimeAsync(600001);
        expect(await session.act(tabs)).toMatchObject({ text: 'private' });
        const state = await session.control({ op: 'status' });
        await session.control({ op: 'release', code: state.code });
        expect(await session.act(tabs)).toMatchObject({ phase: 'idle' });
        expect(openPage).toHaveBeenCalledTimes(2);
        expect(await session.control({ op: 'open' })).toMatchObject({ phase: 'connected' });
        daemon.pair({ op: 'unpair', pairingId: choice.pairingId });
        expect(await session.act(tabs)).toMatchObject({ phase: 'idle' });
        daemon.shutdown();
    });
});
