import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserActionSchema, BrowserControlSchema, type BrowserLease } from '@slopus/happy-wire';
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
