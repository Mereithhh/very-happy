import { describe, expect, it, vi } from 'vitest';
import { createAutoRestart, type AutoRestartDeps, type AutoRestartTracked } from './autoRestart';
import { AUTO_RESTART_BACKOFF_MS, AUTO_RESTART_MIN_GAP_MS, AUTO_RESTART_QUIET_MS, LEGACY_CHECK_IN_GRACE_MS, type AutoRestartLanding } from '@/update/autoRestartPolicy';
import type { WrapperIdleSnapshot } from '@/hibernation/hibernationPolicy';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve)).then(() => new Promise<void>((resolve) => setImmediate(resolve)));

function setup(overrides: Partial<AutoRestartDeps> = {}, sessions: Record<string, AutoRestartTracked> = {}) {
    let now = 10 * AUTO_RESTART_QUIET_MS;
    const published: Array<Record<string, unknown>> = [];
    const live: Record<string, AutoRestartTracked> = {
        a: { live: true, wrapperVersion: '0.2.188', flavor: 'claude', capabilities: ['agent-hibernation-v1'] },
        b: { live: true, wrapperVersion: '0.2.188', flavor: 'codex', capabilities: ['agent-hibernation-v1'] },
        ...sessions,
    };
    const restart = vi.fn<AutoRestartDeps['restart']>(async (sessionId) => {
        live[sessionId] = { ...live[sessionId], wrapperVersion: '0.2.190' };
        return { ok: true };
    });
    const deps: AutoRestartDeps = {
        enabled: () => true,
        daemonVersion: '0.2.190',
        installedAgentVersion: () => null,
        tracked: (sessionId) => live[sessionId] ?? null,
        liveSessions: () => Object.entries(live).map(([sessionId, t]) => ({ sessionId, ...t })),
        turnActive: () => false,
        backgroundTasks: () => 0,
        automationRunning: () => false,
        resumable: async () => true,
        restart,
        publish: (sessions) => { published.push(sessions); },
        now: () => now,
        random: () => 0,
        ...overrides,
    };
    const scheduler = createAutoRestart(deps);
    const report = (o: Partial<WrapperIdleSnapshot> = {}): WrapperIdleSnapshot => ({
        flavor: 'claude', resumable: true, uiSession: true, keepAwake: false, thinking: false, queuedInputs: 0,
        waitingForInput: true, pendingRequests: 0, backgroundTasks: 0, lastActivityAt: now - AUTO_RESTART_QUIET_MS, ...o,
    });
    return { scheduler, restart, published, live, report, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe('B-852 createAutoRestart', () => {
    it('an idle stale wrapper checking in is restarted (after the reply), then dropped from status', async () => {
        const { scheduler, restart, report } = setup();
        const reply = await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        expect(reply.restarting).toBe(true);
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a?.state).toBe('restarting');
        await flush();
        expect(restart).toHaveBeenCalledWith('a', { kind: 'cli', from: '0.2.188', target: '0.2.190' });
        expect(scheduler.statuses().a).toBeUndefined();
    });

    it('a current wrapper is never touched', async () => {
        const { scheduler, restart, report } = setup({}, { a: { live: true, wrapperVersion: '0.2.190', flavor: 'claude' } });
        expect(await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).toEqual({ nextCheckMs: null, restarting: false });
        expect(restart).not.toHaveBeenCalled();
    });

    it('busy → waits with a reason and asks for the next check at the right time; restarts once it is idle', async () => {
        const { scheduler, restart, report, advance } = setup();
        const busy = await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report({ lastActivityAt: 0 + 10 * AUTO_RESTART_QUIET_MS - 60_000 }) });
        expect(busy).toEqual({ nextCheckMs: AUTO_RESTART_QUIET_MS - 60_000, restarting: false });
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'recent-activity', target: '0.2.190' });
        const since = scheduler.statuses().a!.since;
        advance(AUTO_RESTART_QUIET_MS);
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report({ backgroundTasks: 1 }) });
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'background-tasks', since });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('one restart at a time per machine, then a gap', async () => {
        let release!: () => void;
        const { scheduler, report, advance } = setup({ restart: vi.fn(() => new Promise<{ ok: true }>((resolve) => { release = () => resolve({ ok: true }); })) });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(true);
        await flush();
        expect(await scheduler.onCheckIn({ sessionId: 'b', pid: 2, report: report({ flavor: 'codex' }) })).toEqual({ nextCheckMs: AUTO_RESTART_MIN_GAP_MS, restarting: false });
        release();
        await flush();
        expect((await scheduler.onCheckIn({ sessionId: 'b', pid: 2, report: report({ flavor: 'codex' }) })).restarting).toBe(false);
        advance(AUTO_RESTART_MIN_GAP_MS);
        expect((await scheduler.onCheckIn({ sessionId: 'b', pid: 2, report: report({ flavor: 'codex' }) })).restarting).toBe(true);
    });

    it('a second check-in while restarting cannot double-start', async () => {
        const { scheduler, restart, report } = setup();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('turn started between the check-in and the stop → no stop, no attempt burned', async () => {
        let turn = false;
        const { scheduler, restart, report } = setup({ turnActive: () => turn });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        turn = true;
        await flush();
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a?.state).toBe('waiting');
    });

    it('failure → backoff → second failure → failed with the reason; never a third try', async () => {
        const { scheduler, report, advance } = setup({ restart: vi.fn(async () => ({ ok: false as const, error: 'restart-precheck:cwd-missing: /x' })) });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'backoff' });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).nextCheckMs).toBe(AUTO_RESTART_BACKOFF_MS);
        advance(AUTO_RESTART_BACKOFF_MS);
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(scheduler.statuses().a).toMatchObject({ state: 'failed', reason: 'restart-precheck:cwd-missing: /x' });
        advance(100 * AUTO_RESTART_BACKOFF_MS);
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(false);
        expect(scheduler.statuses().a?.state).toBe('failed');
    });

    it('a thrown restart counts as a failure (no unhandled rejection, slot released)', async () => {
        const { scheduler, report } = setup({ restart: vi.fn(async () => { throw new Error('boom'); }) });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(scheduler.inFlight()).toBe(0);
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'backoff' });
    });

    it('sweep: never-reporting wrappers are manual at once, reporting ones wait; caught-up and gone ones disappear', () => {
        const { scheduler, live } = setup({}, {
            team: { live: true, wrapperVersion: '0.2.150', flavor: 'claude', capabilities: ['agent-hibernation-v1'], spawnedBy: 'teams' },
            old: { live: true, wrapperVersion: '0.2.150', flavor: 'claude', capabilities: [] },
        });
        scheduler.sweep();
        expect(scheduler.statuses()).toMatchObject({
            a: { state: 'waiting', reason: 'awaiting-check-in' },
            team: { state: 'manual', reason: 'no-report' },
            old: { state: 'manual' },
        });
        delete live.old;
        live.team = { ...live.team, wrapperVersion: '0.2.190' };
        scheduler.sweep();
        expect(Object.keys(scheduler.statuses()).sort()).toEqual(['a', 'b']);
    });

    // B-882 (dev-sg pids 3057331 / 3509601): 0.2.187 wrappers spawned with an
    // origin refuse locally as `spawn-origin` and never POST, while the
    // recovered daemon tracking lost that origin and waited for them forever.
    it('sweep: a legacy wrapper that never checks in is handed to the user after the grace; a v1 one keeps waiting', () => {
        const { scheduler, advance } = setup({}, {
            v1: { live: true, wrapperVersion: '0.2.188', flavor: 'claude', capabilities: ['agent-hibernation-v1', 'auto-restart-v1'] },
        });
        scheduler.sweep();
        advance(LEGACY_CHECK_IN_GRACE_MS - 1);
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'awaiting-check-in' });
        advance(1);
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'no-check-in', target: '0.2.190' });
        expect(scheduler.statuses().v1).toMatchObject({ state: 'waiting', reason: 'awaiting-check-in' });
    });

    it('sweep: a legacy wrapper that checked in is judged on its check-in, never by the grace', async () => {
        const { scheduler, advance, report } = setup({ turnActive: () => true });
        scheduler.sweep();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        advance(LEGACY_CHECK_IN_GRACE_MS);
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'turn-active' });
    });

    it('sweep: a no-check-in wrapper that checks in later is still restarted when idle', async () => {
        const { scheduler, advance, report, restart } = setup();
        scheduler.sweep();
        advance(LEGACY_CHECK_IN_GRACE_MS);
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'no-check-in' });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledWith('a', expect.objectContaining({ target: '0.2.190' }));
    });

    it('sweep: an origin learned after the first sweep (wrapper echo) turns awaiting-check-in into manual at once', () => {
        const { scheduler, live } = setup();
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'awaiting-check-in' });
        live.a = { ...live.a, spawnedBy: 'artifact-rules' };
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'no-report' });
    });

    it('switch off → no restart and nothing published as waiting', async () => {
        const { scheduler, restart, report } = setup({ enabled: () => false });
        scheduler.sweep();
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(false);
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses()).toEqual({});
    });

    it('a conversation that is not on disk (server metadata) is handed to the user', async () => {
        const { scheduler, restart, report } = setup({ resumable: async () => false });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(false);
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'not-resumable' });
    });

    it('two sessions passing the cheap rules at once still start only one restart', async () => {
        let release!: () => void;
        const gate = new Promise<boolean>((resolve) => { release = () => resolve(true); });
        const { scheduler, report } = setup({ resumable: () => gate });
        const a = scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        const b = scheduler.onCheckIn({ sessionId: 'b', pid: 2, report: report({ flavor: 'codex' }) });
        release();
        const results = await Promise.all([a, b]);
        expect(results.filter((r) => r.restarting)).toHaveLength(1);
    });

    it('publishes only on change', () => {
        const { scheduler, published } = setup();
        scheduler.sweep();
        scheduler.sweep();
        expect(published).toHaveLength(1);
    });

    // QA25 P2-1: a terminal wrapper never runs the probe, so it never checks in.
    it('sweep: a session started in the user\'s terminal is manual at once (local-terminal), even if it was waiting', () => {
        const { scheduler, live } = setup({}, {
            lt: { live: true, wrapperVersion: '0.2.188', flavor: 'claude', capabilities: ['agent-hibernation-v1', 'auto-restart-v1'] },
        });
        scheduler.sweep();
        expect(scheduler.statuses().lt).toMatchObject({ state: 'waiting', reason: 'awaiting-check-in' });
        live.lt = { ...live.lt, startedBy: 'terminal' };
        scheduler.sweep();
        expect(scheduler.statuses().lt).toMatchObject({ state: 'manual', reason: 'local-terminal', target: '0.2.190' });
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'awaiting-check-in' });
    });

    // QA25 P2-2: the old wrapper is stopped and the new one never comes up.
    function offlineSetup(serverSession: AutoRestartDeps['serverSession'] = async () => ({ active: false, archived: false })) {
        const timers: Array<{ fn: () => void; ms: number }> = [];
        const restart = vi.fn(async (sessionId: string) => { delete ctx.live[sessionId]; return { ok: false as const, error: 'Agent process exited during startup (code 1)' }; });
        const ctx = setup({ serverSession, schedule: (fn, ms) => { timers.push({ fn, ms }); }, restart });
        return { ...ctx, restart, timers };
    }

    it('offline failure: a failed status with the reason survives the sweep, one retry after the backoff, then left to Restore', async () => {
        const { scheduler, report, advance, timers, restart } = offlineSetup();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        const first = scheduler.statuses().a;
        expect(first).toMatchObject({ state: 'failed', reason: 'Agent process exited during startup (code 1)', offline: true });
        expect(first?.retryAt).toBeGreaterThan(0);
        expect(timers).toHaveLength(1);
        expect(timers[0].ms).toBe(AUTO_RESTART_BACKOFF_MS);
        scheduler.sweep();
        scheduler.forget('a');
        expect(scheduler.statuses().a).toMatchObject({ state: 'failed', offline: true });
        advance(AUTO_RESTART_BACKOFF_MS);
        timers.shift()!.fn();
        await flush(); await flush();
        expect(restart).toHaveBeenCalledTimes(2);
        const second = scheduler.statuses().a;
        expect(second).toMatchObject({ state: 'failed', offline: true, since: first!.since });
        expect(second?.retryAt).toBeUndefined();
        expect(timers).toHaveLength(0);
        scheduler.sweep();
        expect(scheduler.statuses().a?.state).toBe('failed');
    });

    it('offline failure: no retry once the user restored or archived it; a Restore clears the record', async () => {
        for (const server of [{ active: true, archived: false }, { active: false, archived: true }, null]) {
            const { scheduler, report, advance, timers, restart } = offlineSetup(async () => server);
            await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
            await flush();
            advance(AUTO_RESTART_BACKOFF_MS);
            timers.shift()!.fn();
            await flush();
            expect(restart).toHaveBeenCalledTimes(1);
            expect(scheduler.statuses().a).toMatchObject({ state: 'failed', offline: true });
            expect(scheduler.statuses().a?.retryAt).toBeUndefined();
        }
        const { scheduler, report, live, timers, restart } = offlineSetup();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        live.a = { live: true, wrapperVersion: '0.2.190', flavor: 'claude', capabilities: ['auto-restart-v1'] };
        scheduler.sweep();
        expect(scheduler.statuses().a).toBeUndefined();
        timers.shift()!.fn();
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('offline failure: back online but still behind (e.g. an old binary) → classified afresh, not left failed', async () => {
        const { scheduler, report, live, now } = offlineSetup();
        const t0 = now();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        live.a = { live: true, wrapperVersion: '0.2.188', flavor: 'claude', capabilities: ['auto-restart-v1'] };
        scheduler.sweep();
        expect(scheduler.statuses().a).toEqual({ state: 'waiting', reason: 'awaiting-check-in', since: t0, target: '0.2.190' });
    });

    // QA25 P2-3: the switch must not stretch the cadence or restart the clock.
    it('switch off then on keeps the waiting clock', async () => {
        let on = true;
        const { scheduler, report, advance } = setup({ enabled: () => on });
        scheduler.sweep();
        const since = scheduler.statuses().a!.since;
        on = false;
        advance(20 * 60_000);
        scheduler.sweep();
        expect(scheduler.statuses()).toEqual({});
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report({ thinking: true }) });
        on = true;
        advance(20 * 60_000);
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', since });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report({ thinking: true }) });
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'turn-active', since });
    });

    it('a session first seen while the switch is off starts its clock then', async () => {
        let on = false;
        const { scheduler, report, advance, now } = setup({ enabled: () => on });
        const t0 = now();
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        advance(30 * 60_000);
        on = true;
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ since: t0 });
    });

    it('Codex whose agent binary was updated since it started (B-487) is restarted too', async () => {
        const { scheduler, restart, report } = setup({ installedAgentVersion: (flavor) => (flavor === 'codex' ? '0.155.0' : null) }, {
            b: { live: true, wrapperVersion: '0.2.190', flavor: 'codex', capabilities: ['agent-hibernation-v1', 'auto-restart-v1'] },
        });
        expect((await scheduler.onCheckIn({ sessionId: 'b', pid: 2, report: { ...report({ flavor: 'codex' }), agentVersion: '0.154.0' } })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledWith('b', { kind: 'agent', from: '0.154.0', target: '0.155.0' });
    });
});

describe('B-856 no restart onto a daemon that is about to be replaced', () => {
    it('Release24 cmvuj7gkd: while waiting_idle for 0.2.191 the 0.2.190 daemon does not restart a 0.2.189 wrapper', async () => {
        let pending: string | null = '0.2.191';
        const resumable = vi.fn(async () => true);
        const { scheduler, restart, report } = setup({ upgradePending: () => pending, resumable }, { a: { live: true, wrapperVersion: '0.2.189', flavor: 'claude', capabilities: ['agent-hibernation-v1'] } });
        const reply = await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        expect(reply).toEqual({ nextCheckMs: null, restarting: false });
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'upgrade-pending', target: '0.2.190' });
        await flush();
        expect(restart).not.toHaveBeenCalled();
        expect(resumable).not.toHaveBeenCalled();
        // The install failed (this daemon stays): restarts resume.
        pending = null;
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('an upgrade queued between the decision and the stop: no stop, no attempt burned', async () => {
        let pending: string | null = null;
        const { scheduler, restart, report } = setup({ upgradePending: () => pending });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(true);
        pending = '0.2.191';
        await flush();
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'upgrade-pending' });
        expect(scheduler.inFlight()).toBe(0);
    });

    it('the pending check is re-read after the async resumable check', async () => {
        let pending: string | null = null;
        const { scheduler, restart, report } = setup({ upgradePending: () => pending, resumable: async () => { pending = '0.2.191'; return true; } });
        expect((await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() })).restarting).toBe(false);
        await flush();
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a).toMatchObject({ state: 'waiting', reason: 'upgrade-pending' });
    });
});

describe('B-911 stuck wrappers (manual / no-report, no-check-in) are announced once', () => {
    it('onStuck fires once per (session, target) entering manual; onUnstuck when it catches up or leaves', () => {
        const onStuck = vi.fn<NonNullable<AutoRestartDeps['onStuck']>>();
        const onUnstuck = vi.fn<NonNullable<AutoRestartDeps['onUnstuck']>>();
        const { scheduler, live } = setup({ onStuck, onUnstuck }, {
            team: { live: true, wrapperVersion: '0.2.181', flavor: 'claude', capabilities: ['agent-hibernation-v1'], spawnedBy: 'teams' },
            term: { live: true, wrapperVersion: '0.2.181', flavor: 'claude', startedBy: 'terminal' },
            main: { live: true, wrapperVersion: '0.2.181', flavor: 'agy', capabilities: ['auto-restart-v1'], variant: 'assistant' },
        });
        scheduler.sweep();
        scheduler.sweep();
        expect(onStuck).toHaveBeenCalledTimes(1);
        expect(onStuck.mock.calls[0][0]).toBe('team');
        expect(onStuck.mock.calls[0][1]).toMatchObject({ state: 'manual', reason: 'no-report', target: '0.2.190' });
        expect(onStuck.mock.calls[0][2]).toMatchObject({ wrapperVersion: '0.2.181' });
        // A terminal session is manual too, but the daemon can never restart it: no card.
        expect(onStuck.mock.calls.map(c => c[0])).not.toContain('term');
        // B-1079: assistant (main agent) sessions are manual too, never auto-restarted and never post a card.
        expect(onStuck.mock.calls.map(c => c[0])).not.toContain('main');
        expect(scheduler.statuses().main).toMatchObject({ state: 'manual', reason: 'assistant', target: '0.2.190' });
        // Caught up (restarted onto the daemon's version) → unstuck once.
        live.team = { ...live.team, wrapperVersion: '0.2.190' };
        scheduler.sweep();
        expect(onUnstuck).toHaveBeenCalledTimes(1);
        expect(onUnstuck).toHaveBeenCalledWith('team');
        scheduler.sweep();
        expect(onUnstuck).toHaveBeenCalledTimes(1);
    });

    it('a stuck wrapper that exits is unstuck (forget); a no-check-in wrapper that checks in after all too', async () => {
        const onStuck = vi.fn();
        const onUnstuck = vi.fn();
        const { scheduler, advance, report } = setup({ onStuck, onUnstuck, checkInGraceMs: 1000 }, {
            team: { live: true, wrapperVersion: '0.2.181', flavor: 'claude', capabilities: ['agent-hibernation-v1'], spawnedBy: 'teams' },
        });
        scheduler.sweep();
        advance(2000);
        scheduler.sweep();
        // `a` (0.2.188, hibernation-capable, no origin) became no-check-in after the grace.
        expect(onStuck.mock.calls.map(c => [c[0], c[1].reason])).toEqual(expect.arrayContaining([['team', 'no-report'], ['a', 'no-check-in']]));
        scheduler.forget('team');
        expect(onUnstuck).toHaveBeenCalledWith('team');
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report({ thinking: true }) });
        expect(onUnstuck).toHaveBeenCalledWith('a');
    });
});

describe('B-931 an agent restart that changes nothing is not repeated', () => {
    const codex = { c: { live: true, wrapperVersion: '0.2.190', flavor: 'codex', capabilities: ['agent-hibernation-v1', 'auto-restart-v1'] } };
    function memoryStore() {
        let saved: Record<string, AutoRestartLanding> = {};
        return { read: () => structuredClone(saved), write: (l: Record<string, AutoRestartLanding>) => { saved = structuredClone(l); }, peek: () => saved };
    }
    const codexReport = (r: (o?: Partial<WrapperIdleSnapshot>) => WrapperIdleSnapshot, agentVersion: string) => ({ ...r({ flavor: 'codex' }), agentVersion });

    it('the installed binary never changes: one restart over several check-in cycles, one log line, no repeat after a daemon restart', async () => {
        const store = memoryStore();
        const log = vi.fn();
        const { scheduler, restart, report, advance } = setup({ installedAgentVersion: () => '0.167.2', landings: store, log }, codex);
        for (let cycle = 0; cycle < 4; cycle++) {
            await scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(report, '0.154.0') });
            await flush();
            scheduler.sweep();
            advance(10 * 60 * 1000);
        }
        expect(restart).toHaveBeenCalledTimes(1);
        expect(scheduler.statuses().c).toMatchObject({ state: 'failed', reason: 'no-effect: still 0.154.0 after a restart onto 0.167.2', target: '0.167.2' });
        expect(log.mock.calls.filter(([m]) => String(m).includes('did not change')).length).toBe(1);
        expect(store.peek().c).toMatchObject({ kind: 'agent', from: '0.154.0', target: '0.167.2', noEffect: true });

        // A new daemon (handover / restart) reads the record: still no restart.
        const next = setup({ installedAgentVersion: () => '0.167.2', landings: store, log }, codex);
        await next.scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(next.report, '0.154.0') });
        await flush();
        expect(next.restart).not.toHaveBeenCalled();
        expect(next.scheduler.statuses().c?.state).toBe('failed');
    });

    it('the first check-in of the new wrapper without an agent version does not drop the record', async () => {
        const store = memoryStore();
        const { scheduler, restart, report } = setup({ installedAgentVersion: () => '0.167.2', landings: store }, codex);
        await scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(report, '0.154.0') });
        await flush();
        await scheduler.onCheckIn({ sessionId: 'c', pid: 2, report: report({ flavor: 'codex' }) });
        scheduler.sweep();
        expect(store.peek().c).toBeDefined();
        await scheduler.onCheckIn({ sessionId: 'c', pid: 2, report: codexReport(report, '0.154.0') });
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
    });

    it('the version really changed: the record is dropped and the next upgrade restarts normally', async () => {
        const store = memoryStore();
        let installed = '0.167.2';
        const { scheduler, restart, report, advance } = setup({ installedAgentVersion: () => installed, landings: store }, codex);
        await scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(report, '0.154.0') });
        await flush();
        await scheduler.onCheckIn({ sessionId: 'c', pid: 2, report: codexReport(report, '0.167.2') });
        expect(scheduler.statuses().c).toBeUndefined();
        expect(store.peek()).toEqual({});
        installed = '0.168.0';
        advance(AUTO_RESTART_MIN_GAP_MS + 1);
        expect((await scheduler.onCheckIn({ sessionId: 'c', pid: 2, report: codexReport(report, '0.167.2') })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledTimes(2);
    });

    it('a fresh probe that disagrees with the stale snapshot wins: no restart onto a version that is not installed', async () => {
        const probe = vi.fn(async () => '0.154.0');
        const { scheduler, restart, report } = setup({ installedAgentVersion: () => '0.167.2', probeInstalledAgentVersion: probe }, codex);
        expect((await scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(report, '0.154.0') })).restarting).toBe(false);
        await flush();
        expect(probe).toHaveBeenCalledWith('codex');
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().c).toBeUndefined();
    });

    it('snapshot higher than the binary and the probe cannot tell: the reported version decides, one restart only', async () => {
        const store = memoryStore();
        const probe = vi.fn(async () => null);
        const { scheduler, restart, report, advance } = setup({ installedAgentVersion: () => '0.167.2', probeInstalledAgentVersion: probe, landings: store }, codex);
        for (let cycle = 0; cycle < 3; cycle++) {
            await scheduler.onCheckIn({ sessionId: 'c', pid: 1 + cycle, report: codexReport(report, '0.154.0') });
            await flush();
            advance(10 * 60 * 1000);
        }
        expect(probe).toHaveBeenCalledTimes(1);
        expect(restart).toHaveBeenCalledTimes(1);
        expect(scheduler.statuses().c).toMatchObject({ state: 'failed', reason: 'no-effect: still 0.154.0 after a restart onto 0.167.2' });
    });

    it('a fresh probe that finds an even newer install restarts onto that one', async () => {
        const { scheduler, restart, report } = setup({ installedAgentVersion: () => '0.167.2', probeInstalledAgentVersion: async () => '0.168.0' }, codex);
        expect((await scheduler.onCheckIn({ sessionId: 'c', pid: 1, report: codexReport(report, '0.154.0') })).restarting).toBe(true);
        await flush();
        expect(restart).toHaveBeenCalledWith('c', { kind: 'agent', from: '0.154.0', target: '0.168.0' });
    });

    it('the CLI path is unchanged: a cli restart that lands drops its record', async () => {
        const store = memoryStore();
        const { scheduler, restart, report } = setup({ landings: store });
        await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(restart).toHaveBeenCalledTimes(1);
        await scheduler.onCheckIn({ sessionId: 'a', pid: 2, report: report() });
        expect(store.peek()).toEqual({});
    });

    it('B-1092: protected sessions never auto-restart in sweep or check-in and do not trigger stuck notices', async () => {
        const onStuck = vi.fn();
        const { scheduler, restart, report } = setup({ isProtected: (id) => id === 'a', onStuck });
        scheduler.sweep();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'no-auto-update', target: '0.2.190' });
        expect(onStuck).not.toHaveBeenCalled();
        const res = await scheduler.onCheckIn({ sessionId: 'a', pid: 1, report: report() });
        await flush();
        expect(res.restarting).toBe(false);
        expect(restart).not.toHaveBeenCalled();
        expect(scheduler.statuses().a).toMatchObject({ state: 'manual', reason: 'no-auto-update', target: '0.2.190' });
        expect(onStuck).not.toHaveBeenCalled();
    });
});
