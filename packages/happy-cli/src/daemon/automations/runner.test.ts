import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Automation, AutomationClaimedRun, AutomationRun } from '@slopus/happy-wire';
import { AutomationReportSchema } from '@slopus/happy-wire';
const mocks = vi.hoisted(() => ({ persisted: vi.fn() }));
vi.mock('@/configuration', () => ({ configuration: { happyHomeDir: '', serverUrl: '', currentCliVersion: '0' } }));
vi.mock('@/persistence', () => ({ readPersistedSessions: mocks.persisted, readCredentialsForConfiguredRelay: vi.fn(), readSettings: vi.fn() }));
vi.mock('@/commands/sessionMessage', () => ({ sendUserMessage: vi.fn(), waitForSessionKey: vi.fn() }));
vi.mock('@/sessions/sessionOps', () => ({ readSessionLog: vi.fn(), TURN_WINDOW: 500 }));
import { AutomationsRequestError } from '@/automations/client';
import { AUTOMATION_LEASE_RENEW_MS, AUTOMATION_LOG_READ_MS, AUTOMATION_MAX_CONCURRENT, AUTOMATION_UNAVAILABLE_LOG_MS, automationPromptHeader, automationRunAnchor, createAutomationRunner } from './runner';
import { readReceipt, writeReceipt } from './receipts';
import { appendPrecheckOutput } from './precheck';

let home: string;
let runners: ReturnType<typeof createAutomationRunner>[] = [];
let clock = 1_000_000;
const now = () => clock;

const automation = (overrides: Partial<Automation> = {}): Automation => ({
    id: 'a1', name: 'nightly', description: null, machineId: 'm1', status: 'active', trigger: { kind: 'manual' },
    action: { kind: 'spawn', agent: 'claude', directory: '/repo', prompt: 'Summarize {{payload.topic}} for {{automation.name}}' },
    concurrency: 'skip', maxRuntimeMs: 3_600_000, nextRunAt: null, version: 1, lastRunAt: null, lastRunStatus: null, createdAt: 1, updatedAt: 1, ...overrides,
});
const run = (overrides: Partial<AutomationRun & { claimId: string }> = {}): AutomationRun & { claimId: string } => ({
    id: 'r1', automationId: 'a1', automationName: 'nightly', machineId: 'm1', source: 'manual', dedupeKey: null, payload: '{"topic":"tanka"}', status: 'claimed',
    needsAttention: false, attentionReason: null, sessionId: null, stickyKey: null, scheduledFor: null, claimedAt: 1, leaseUntil: 2, startedAt: null, finishedAt: null,
    summary: null, error: null, exitCode: null, createdAt: 1, updatedAt: 1, claimId: 'claim-1', ...overrides,
});
const claimed = (r = run(), a = automation(), stickies: AutomationClaimedRun['stickies'] = []): AutomationClaimedRun => ({ run: r, automation: a, stickies });
const ended = (answer: string, status = 'completed', error: string | null = null) => ({ ended: true, status, error, answer, userSeq: 1, lastSeq: 9 });
const open = () => ({ ended: false, status: null, error: null, answer: '', userSeq: 1, lastSeq: 1 });

function fakeClient(runsToClaim: AutomationClaimedRun[] = []) {
    return {
        claim: vi.fn().mockImplementation(async () => ({ runs: runsToClaim.splice(0), leaseMs: 60_000 })),
        report: vi.fn().mockImplementation(async (id: string, body: any) => ({ ...run({ id }), status: body.status ?? 'running' })),
        deleteSticky: vi.fn().mockResolvedValue(true),
    };
}
const spawn = vi.fn();
const send = vi.fn();
const readTurn = vi.fn();
const runScript = vi.fn();
const live = new Set<string>();
const turning = new Set<string>();
const log = vi.fn();

function start(client: any, extra: Partial<Parameters<typeof createAutomationRunner>[0]> = {}) {
    const runner = createAutomationRunner({ home, machineId: 'm1', token: 't', client, spawn, send, readTurn, runScript, live: (id) => live.has(id), turnActive: (id) => turning.has(id), log, now, tickMs: 1e9, ...extra });
    runners.push(runner);
    return runner;
}
async function settled(runner: ReturnType<typeof createAutomationRunner>) {
    for (let i = 0; i < 200 && runner.busy; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(runner.busy).toBe(false);
}
async function flush() { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); }
/** Turn edge: rise, then fall, then a tick that reads the log. */
async function turnEdge(runner: ReturnType<typeof createAutomationRunner>, sessionId = 's1') {
    turning.add(sessionId); await runner.tick(); turning.delete(sessionId); await runner.tick();
}

beforeEach(() => {
    vi.clearAllMocks();
    clock = 1_000_000;
    live.clear(); turning.clear();
    const root = join(homedir(), 'code/github/skills/tmp/vh-automation/tests');
    mkdirSync(root, { recursive: true });
    home = mkdtempSync(join(root, 'runner-'));
    mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: 'claude', path: '/repo' } }, s1: { metadata: { capabilities: ['claude-opus-5-5-v1'] } } });
    spawn.mockReset().mockImplementation(async () => { live.add('s1'); return { type: 'success', sessionId: 's1' }; });
    send.mockReset().mockResolvedValue(undefined);
    readTurn.mockReset().mockResolvedValue(open());
    runScript.mockReset();
});
afterEach(() => { runners.forEach((r) => r.stop()); runners = []; rmSync(home, { recursive: true, force: true }); });

describe('automation runner: spawn runs', () => {
    it('B-649: an automation with projectId puts its spawned session in the project before the first message; none otherwise', async () => {
        const order: string[] = [];
        const joinProject = vi.fn(async (sessionId: string, projectId: string) => { order.push(`join:${sessionId}:${projectId}`); });
        send.mockImplementation(async (id: string) => { order.push(`send:${id}`); });
        const runner = start(fakeClient([claimed(run(), automation({ projectId: 'p1' }))]), { joinProject }); await settled(runner);
        expect(order).toEqual(['join:s1:p1', 'send:s1']);
        const plain = vi.fn();
        const other = start(fakeClient([claimed(run({ id: 'r2' }), automation())]), { joinProject: plain }); await settled(other);
        expect(plain).not.toHaveBeenCalled();
    });
    it('B-649: a failing project join never fails the run', async () => {
        const runner = start(fakeClient([claimed(run(), automation({ projectId: 'p1' }))]), { joinProject: vi.fn(async () => { throw new Error('offline'); }) });
        await settled(runner);
        expect(send).toHaveBeenCalledTimes(1);
    });
    it('spawns with run env, sends the rendered prompt, reports running, then done after the anchored turn ends', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        expect(client.claim).toHaveBeenCalledWith({ machineId: 'm1', limit: AUTOMATION_MAX_CONCURRENT, leaseMs: 60_000, capabilities: ['precheck', 'main-agent-automations', 'sticky-target-v1'] });
        expect(spawn).toHaveBeenCalledWith({ directory: '/repo', agent: 'claude', permissionMode: 'bypassPermissions', spawnedBy: 'automation', environmentVariables: { VH_AUTOMATION_RUN_ID: 'r1', VH_AUTOMATION_NAME: 'nightly' } });
        expect(send).toHaveBeenCalledWith('s1', `${automationPromptHeader('nightly', 'r1')}\nSummarize tanka for nightly`, expect.objectContaining({ localId: 'automation-r1', permissionMode: 'bypassPermissions', model: 'claude-opus-5-5[1m]', effort: null }));
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'running', sessionId: 's1' });
        expect(readReceipt(home, 'r1')?.phase).toBe('running');
        expect(runner.hasSession('s1')).toBe(true);
        // Idle before any turn started is not completion, and the log is not read every tick.
        await runner.tick(); await runner.tick();
        expect(readTurn).not.toHaveBeenCalled();
        readTurn.mockResolvedValue(ended('All good.'));
        await turnEdge(runner);
        expect(readTurn).toHaveBeenCalledWith('s1', 'r1');
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'done', sessionId: 's1', summary: 'All good.' });
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');
        expect(runner.hasSession('s1')).toBe(false);
        // The same run claimed again is never spawned twice.
        client.claim.mockResolvedValueOnce({ runs: [claimed()], leaseMs: 60_000 });
        await runner.tick();
        expect(spawn).toHaveBeenCalledTimes(1);
    });
    it('reads the log on the falling edge once, then at most every AUTOMATION_LOG_READ_MS while the turn has not confirmed', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        await turnEdge(runner);
        expect(readTurn).toHaveBeenCalledTimes(1);
        await runner.tick(); await runner.tick();
        expect(readTurn).toHaveBeenCalledTimes(1);
        clock += AUTOMATION_LOG_READ_MS; await runner.tick();
        expect(readTurn).toHaveBeenCalledTimes(2);
        // Wrappers without B-466 reporting: periodic reads still complete the run.
        readTurn.mockResolvedValue(ended('late'));
        clock += AUTOMATION_LOG_READ_MS; await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('r1', expect.objectContaining({ status: 'done', summary: 'late' }));
    });
    it('B-507: a turn that ended with background tasks still running is not done; it completes once they are gone', async () => {
        const background = new Map<string, number>();
        const client = fakeClient([claimed()]);
        const runner = start(client, { backgroundTasks: (id) => background.get(id) ?? 0 }); await settled(runner);
        background.set('s1', 2);
        readTurn.mockResolvedValue(ended('kicked off two background jobs'));
        await turnEdge(runner);
        expect(readTurn).toHaveBeenCalledTimes(1);
        expect(client.report).not.toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'done' }));
        expect(runner.hasSession('s1')).toBe(true);
        expect(log).toHaveBeenCalledWith(expect.stringContaining('2 background task(s) still running'));
        // still held while the count stays up (periodic reads, one log line)
        clock += AUTOMATION_LOG_READ_MS; await runner.tick();
        expect(client.report).not.toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'done' }));
        expect(log.mock.calls.filter((c) => String(c[0]).includes('background task(s)'))).toHaveLength(1);
        // the tasks finish → the notification turn runs → its falling edge completes the run with the later answer
        background.delete('s1');
        readTurn.mockResolvedValue(ended('both jobs finished: all green'));
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'done', sessionId: 's1', summary: 'both jobs finished: all green' });
        expect(runner.hasSession('s1')).toBe(false);
        // a failed / cancelled turn is final regardless of background work
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'claim-2' }))], leaseMs: 60_000 });
        await runner.tick();
        background.set('s1', 1);
        readTurn.mockResolvedValue(ended('', 'failed', 'model error'));
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r2', expect.objectContaining({ status: 'failed', attentionReason: 'turn_failed' }));
        // and a wrapper that exited is judged from the log alone
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r3', claimId: 'claim-3' }))], leaseMs: 60_000 });
        await runner.tick();
        readTurn.mockResolvedValue(ended('done before dying'));
        live.delete('s1'); runner.report('s1', 'exited');
        await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('r3', expect.objectContaining({ status: 'done', summary: 'done before dying' }));
    });
    it('B-767: clips an over-long turn error so the final report is not a 400 on every retry', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        readTurn.mockResolvedValue(ended('', 'failed', '模型错误😀'.repeat(1000)));
        await turnEdge(runner);
        const body = client.report.mock.calls.at(-1)![1];
        expect(AutomationReportSchema.safeParse(body).success).toBe(true);
        expect(body).toMatchObject({ status: 'failed', attentionReason: 'turn_failed' });
        expect(body.error.endsWith('…')).toBe(true);
    });
    it('marks failed / cancelled turns and dead sessions as failed with attention', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        readTurn.mockResolvedValue(ended('', 'failed', 'model error'));
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'failed', sessionId: 's1', error: 'model error', needsAttention: true, attentionReason: 'turn_failed' });

        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'claim-2' }))], leaseMs: 60_000 });
        await runner.tick();
        readTurn.mockResolvedValue(ended('', 'cancelled'));
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r2', { claimId: 'claim-2', status: 'failed', sessionId: 's1', error: 'Turn cancelled', needsAttention: true, attentionReason: 'turn_cancelled' });

        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r3', claimId: 'claim-3' }))], leaseMs: 60_000 });
        await runner.tick();
        live.delete('s1'); runner.report('s1', 'exited');
        readTurn.mockResolvedValue(open());
        await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('r3', { claimId: 'claim-3', status: 'failed', sessionId: 's1', error: 'Session exited before the turn ended', needsAttention: true, attentionReason: 'session_exited' });
    });
    it('stops tracking when the server settled the run (explicit report, cancel, delete) and flags needs_input', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        runner.report('s1', 'blocked'); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', needsAttention: true, attentionReason: 'needs_input' });
        // B-508: blocked again without an idle in between is not re-reported; after an idle (owner replied, server cleared) it is.
        client.report.mockClear();
        runner.report('s1', 'blocked'); await flush();
        expect(client.report).not.toHaveBeenCalled();
        runner.report('s1', 'idle'); runner.report('s1', 'blocked'); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', needsAttention: true, attentionReason: 'needs_input' });
        client.report.mockResolvedValueOnce(run({ status: 'done' }));
        clock += AUTOMATION_LEASE_RENEW_MS;
        await runner.renewAll();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', leaseMs: 60_000 });
        expect(runner.trackedRunIds()).toEqual([]);
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');

        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }))], leaseMs: 60_000 });
        await runner.tick();
        client.report.mockRejectedValueOnce(new AutomationsRequestError(404, 'run_not_found'));
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(runner.trackedRunIds()).toEqual([]);
        expect(readReceipt(home, 'r2')?.phase).toBe('finished');
    });
    it('fails fast on an unknown agent or a spawn error, without a receipt that blocks retries', async () => {
        const client = fakeClient([claimed(run(), automation({ action: { kind: 'spawn', agent: 'mystery', directory: '/repo', prompt: 'x' } }))]);
        const runner = start(client); await settled(runner);
        expect(spawn).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'failed', error: 'Unknown agent "mystery"', needsAttention: true, attentionReason: 'invalid_action' });
        spawn.mockResolvedValueOnce({ type: 'error', errorMessage: 'no claude' });
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }))], leaseMs: 60_000 });
        await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('r2', { claimId: 'c2', status: 'failed', error: 'no claude', needsAttention: true, attentionReason: 'spawn_failed' });
        expect(readReceipt(home, 'r2')?.phase).toBe('finished');
    });
    it('executes claimed runs concurrently and only claims spare capacity', async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        spawn.mockImplementation(async (options) => { if (options.environmentVariables.VH_AUTOMATION_RUN_ID === 'slow') await gate; live.add('s1'); return { type: 'success', sessionId: 's1' }; });
        const client = fakeClient([claimed(run({ id: 'slow', claimId: 'cs' })), claimed(run({ id: 'fast', claimId: 'cf' }))]);
        const runner = start(client);
        await flush();
        // The fast one finished its launch while the slow spawn is still pending.
        expect(client.report).toHaveBeenCalledWith('fast', expect.objectContaining({ status: 'running' }));
        expect(client.report).not.toHaveBeenCalledWith('slow', expect.anything());
        // Lease renewal is not blocked by the in-flight tick.
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(client.report).toHaveBeenCalledWith('fast', { claimId: 'cf', leaseMs: 60_000 });
        release(); await settled(runner);
        expect(client.report).toHaveBeenCalledWith('slow', expect.objectContaining({ status: 'running' }));
        await runner.tick();
        expect(client.claim).toHaveBeenLastCalledWith({ machineId: 'm1', limit: AUTOMATION_MAX_CONCURRENT - 2, leaseMs: 60_000, capabilities: ['precheck', 'main-agent-automations', 'sticky-target-v1'] });
    });
});

describe('automation runner: sticky and send', () => {
    const sticky = automation({ action: { kind: 'spawn', agent: 'codex', directory: '/repo', prompt: 'Reply to {{payload.text}}', sticky: { key: 'conv-{{payload.conversationId}}' } } });
    const payload = JSON.stringify({ conversationId: 'c9', text: 'hi' });
    it('refuses a mismatched sticky before rebinding or sending', async () => {
        live.add('old');
        const client = fakeClient([claimed(run({ payload }), sticky, [{ key: 'conv-c9', sessionId: 'old', updatedAt: 1 }])]);
        await settled(start(client));
        expect(send).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ attentionReason: 'sticky_target_mismatch' }));
    });
    it('checks the server identity of an older pi-acp session before reusing it', async () => {
        live.add('old');
        const meta = { machineId: 'm1', flavor: 'acp', path: '/repo' };
        mocks.persisted.mockReturnValue({ old: { metadata: meta } });
        const target = automation({ action: { kind: 'spawn', agent: 'pi', directory: '/repo', prompt: 'go', sticky: { key: 'k' } } });
        const client = fakeClient([claimed(run(), target, [{ key: 'k', sessionId: 'old', updatedAt: 1 }])]);
        await settled(start(client, { serverMetadata: async () => ({ ...meta, piSessionId: 'pi' } as any) }));
        expect(send).toHaveBeenCalledTimes(1);
    });
    it('continues a live sticky session and registers the key on the run', async () => {
        mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: 'codex', path: '/repo' } } });
        live.add('old');
        const client = fakeClient([claimed(run({ payload }), sticky, [{ key: 'conv-c9', sessionId: 'old', updatedAt: 1 }])]);
        const runner = start(client); await settled(runner);
        expect(spawn).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith('old', `${automationPromptHeader('nightly', 'r1')}\nReply to hi`, { localId: 'automation-r1' });
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'running', sessionId: 'old', stickyKey: 'conv-c9' });
        expect(readReceipt(home, 'r1')).toMatchObject({ kind: 'send', sessionId: 'old', stickyKey: 'conv-c9' });
    });
    it('replaces a dead sticky binding: clears it, spawns, and reports the new binding', async () => {
        const client = fakeClient([claimed(run({ payload }), sticky, [{ key: 'conv-c9', sessionId: 'dead', updatedAt: 1 }])]);
        const runner = start(client); await settled(runner);
        expect(client.deleteSticky).toHaveBeenCalledWith('a1', 'conv-c9');
        expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ agent: 'codex', permissionMode: 'yolo' }));
        // B-840: a sticky spawn is woken again, so it is flagged for the 1h prompt-cache default.
        expect(spawn.mock.calls[0][0].environmentVariables).toMatchObject({ VH_AUTOMATION_RUN_ID: 'r1', VH_AUTOMATION_STICKY: '1' });
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'running', sessionId: 's1', stickyKey: 'conv-c9' });
    });
    it('keeps the session + sticky binding on renewals until the running report is accepted', async () => {
        const client = fakeClient([claimed(run({ payload }), sticky)]);
        client.report.mockRejectedValueOnce(new Error('network'));
        const runner = start(client); await settled(runner);
        client.report.mockRejectedValueOnce(new AutomationsRequestError(503, ''));
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', leaseMs: 60_000, status: 'running', sessionId: 's1', stickyKey: 'conv-c9' });
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', leaseMs: 60_000, status: 'running', sessionId: 's1', stickyKey: 'conv-c9' });
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', leaseMs: 60_000 });
    });
    it('B-587: a HIBERNATED send target is woken DETACHED — the tick returns, the lease keeps renewing — then receives the prompt', async () => {
        const target = automation({ action: { kind: 'send', sessionId: 'sleepy', prompt: 'ping {{run.id}}' } });
        const client = fakeClient([claimed(run(), target)]);
        let wake!: (ok: boolean) => void;
        const wakeHibernated = vi.fn((id: string) => new Promise<boolean>((resolve) => { wake = (ok) => { if (ok) live.add(id); resolve(ok); }; }));
        const runner = start(client, { wakeHibernated, isHibernated: (id) => id === 'sleepy' });
        await flush();                        // the start-up tick finished while the wake is still pending
        expect(wakeHibernated).toHaveBeenCalledWith('sleepy');
        expect(runner.busy).toBe(true);       // a handover waits for it
        expect(runner.trackedRunIds()).toEqual(['r1']);
        clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', leaseMs: 60_000 });
        await runner.tick();                  // the tick is free: it claims again and monitors…
        expect(client.claim).toHaveBeenCalledTimes(2);
        // …without settling a run whose session is still waking
        expect(client.report).not.toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'failed' }));
        wake(true); await flush();
        expect(send).toHaveBeenCalledWith('sleepy', expect.stringContaining('ping r1'), expect.anything());
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'running', sessionId: 'sleepy' }));
        expect(runner.busy).toBe(false);
        live.delete('sleepy');
    });
    it('B-587: a failed wake is reported as session_wake_failed (not "not running on this machine")', async () => {
        const target = automation({ action: { kind: 'send', sessionId: 'gone', prompt: 'ping' } });
        const client = fakeClient([claimed(run(), target)]);
        const runner = start(client, { wakeHibernated: vi.fn(async () => false), isHibernated: () => true }); await settled(runner); await flush();
        expect(send).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'failed', attentionReason: 'session_wake_failed' }));
    });
    it('B-587: a plain offline (not hibernated) target is not woken: session_not_live as before', async () => {
        const target = automation({ action: { kind: 'send', sessionId: 'off', prompt: 'ping' } });
        const client = fakeClient([claimed(run(), target)]);
        const wakeHibernated = vi.fn(async () => true);
        const runner = start(client, { wakeHibernated, isHibernated: () => false }); await settled(runner);
        expect(wakeHibernated).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ attentionReason: 'session_not_live' }));
    });
    it('B-587: a hibernated sticky session is woken and continued, not replaced', async () => {
        const target = automation({ action: { kind: 'spawn', agent: 'claude', directory: '/repo', prompt: 'go', sticky: { key: 'k' } } as never });
        mocks.persisted.mockReturnValue({ stick: { metadata: { machineId: 'm1', flavor: 'claude', path: '/repo' } } });
        const client = fakeClient([claimed(run(), target, [{ key: 'k', sessionId: 'stick', updatedAt: 1 }])]);
        const wakeHibernated = vi.fn(async (id: string) => { live.add(id); return true; });
        const runner = start(client, { wakeHibernated, isHibernated: (id) => id === 'stick' }); await settled(runner); await flush();
        expect(send).toHaveBeenCalledWith('stick', expect.any(String), expect.anything());
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'running', sessionId: 'stick', stickyKey: 'k' }));
        expect(spawn).not.toHaveBeenCalled();
        expect(client.deleteSticky).not.toHaveBeenCalled();
        live.delete('stick');
    });
    it('sends into a fixed session only when it is live here', async () => {
        const target = automation({ action: { kind: 'send', sessionId: 'fixed', prompt: 'ping {{run.id}}' } });
        const client = fakeClient([claimed(run(), target)]);
        const runner = start(client); await settled(runner);
        expect(send).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'failed', error: 'Session fixed is not running on this machine', sessionId: 'fixed', needsAttention: true, attentionReason: 'session_not_live' });
        live.add('fixed');
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }), target)], leaseMs: 60_000 });
        await runner.tick();
        expect(send).toHaveBeenCalledWith('fixed', `${automationPromptHeader('nightly', 'r2')}\nping r2`, { localId: 'automation-r2' });
        expect(client.report).toHaveBeenLastCalledWith('r2', { claimId: 'c2', status: 'running', sessionId: 'fixed' });
    });
    it('anchors completion on this run’s own prompt', () => {
        const anchor = automationRunAnchor('r1');
        expect(anchor({ role: 'user', content: { type: 'text', text: `${automationPromptHeader('nightly', 'r1')}\nhello` } })).toBe(true);
        expect(anchor({ role: 'user', content: { type: 'text', text: `${automationPromptHeader('nightly', 'r10')}\nhello` } })).toBe(false);
        expect(anchor({ role: 'user', content: { type: 'text', text: 'a human mentioning run r1; here' } })).toBe(false);
    });
});

describe('automation runner: scripts', () => {
    const script = automation({ maxRuntimeMs: 1_800_000, action: { kind: 'script', command: ['/bin/echo', '{{payload.topic}}'], cwd: '~/work', env: { TOPIC: '{{payload.topic}}' } } });
    const fakeChild = (kill = vi.fn()) => ({ exitCode: null as number | null, signalCode: null, pid: 4242, kill, once: vi.fn() });
    it('runs argv with run env, reports running then done with the output tail and exit code; counts as busy while alive', async () => {
        let resolveScript!: (value: any) => void;
        const child = fakeChild();
        runScript.mockImplementation((options) => { options.onStart?.(child); return new Promise((resolve) => { resolveScript = resolve; }); });
        const client = fakeClient([claimed(run(), script)]);
        const runner = start(client); await flush();
        expect(runScript).toHaveBeenCalledWith(expect.objectContaining({ command: ['/bin/echo', 'tanka'], cwd: join(homedir(), 'work'), timeoutMs: 1_800_000, env: { TOPIC: 'tanka', VH_AUTOMATION_RUN_ID: 'r1', VH_AUTOMATION_NAME: 'nightly', VH_AUTOMATION_PAYLOAD: '{"topic":"tanka"}' } }));
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'running' });
        expect(runner.busy).toBe(true);
        child.exitCode = 0;
        resolveScript({ exitCode: 0, signal: null, timedOut: false, output: 'tanka\n' }); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'done', summary: 'tanka\n', exitCode: 0 });
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');
        expect(runner.busy).toBe(false);
    });
    it('reports non-zero exits, timeouts and launch failures as failed', async () => {
        runScript.mockResolvedValueOnce({ exitCode: 2, signal: null, timedOut: false, output: 'boom' });
        const client = fakeClient([claimed(run(), script)]);
        const runner = start(client); await settled(runner); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'failed', summary: 'boom', exitCode: 2, error: 'Exit 2' });
        runScript.mockResolvedValueOnce({ exitCode: null, signal: 'SIGKILL', timedOut: true, output: '' });
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }), script)], leaseMs: 60_000 });
        await runner.tick(); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r2', { claimId: 'c2', status: 'failed', summary: '', exitCode: null, error: 'Timed out after 1800000ms' });
        runScript.mockResolvedValueOnce({ exitCode: null, signal: null, timedOut: false, output: '', error: 'ENOENT' });
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r3', claimId: 'c3' }), script)], leaseMs: 60_000 });
        await runner.tick(); await flush();
        expect(client.report).toHaveBeenLastCalledWith('r3', { claimId: 'c3', status: 'failed', summary: '', exitCode: null, error: 'Launch failed: ENOENT' });
    });
    it('terminates the process tree when the server cancels the run, and on real shutdown', async () => {
        const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
        try {
            runScript.mockImplementation((options) => { options.onStart?.(fakeChild()); return new Promise(() => {}); });
            const client = fakeClient([claimed(run(), script), claimed(run({ id: 'r2', claimId: 'c2' }), script)]);
            const runner = start(client); await flush();
            client.report.mockRejectedValueOnce(new AutomationsRequestError(409, 'run_finished', 'cancelled'));
            clock += AUTOMATION_LEASE_RENEW_MS; await runner.renewAll();
            expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGTERM');
            expect(runner.trackedRunIds()).toEqual(['r2']);
            killSpy.mockClear();
            runner.stop();
            expect(killSpy).not.toHaveBeenCalled();
            runner.stop({ killScripts: true });
            expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGTERM');
        } finally { killSpy.mockRestore(); }
    });
});

describe('automation runner: restarts and degraded servers', () => {
    it('never re-spawns after a restart: unknown launches fail with attention, running sessions are re-tracked, scripts fail', async () => {
        writeReceipt(home, { runId: 'unknown', automationId: 'a1', kind: 'spawn', phase: 'starting', claimId: 'cu' });
        writeReceipt(home, { runId: 'session', automationId: 'a1', kind: 'spawn', phase: 'running', claimId: 'cs', sessionId: 's1' });
        writeReceipt(home, { runId: 'script', automationId: 'a1', kind: 'script', phase: 'running', claimId: 'cx' });
        writeReceipt(home, { runId: 'old', automationId: 'a1', kind: 'script', phase: 'finished', claimId: 'co' });
        live.add('s1');
        const client = fakeClient([claimed(run({ id: 'unknown', claimId: 'cu' })), claimed(run({ id: 'session', claimId: 'cs' }))]);
        const runner = start(client); await settled(runner);
        expect(spawn).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('unknown', { claimId: 'cu', status: 'failed', error: 'Daemon restarted before the launch outcome was known', needsAttention: true, attentionReason: 'unknown_outcome' });
        expect(client.report).toHaveBeenCalledWith('script', { claimId: 'cx', status: 'failed', error: 'Daemon restarted while the script was running', needsAttention: true, attentionReason: 'daemon_restarted' });
        expect(runner.trackedRunIds()).toEqual(['session']);
        // Recovery assumed a turn and read the log once; the next periodic read sees the end.
        expect(readTurn).toHaveBeenCalledTimes(1);
        readTurn.mockResolvedValue(ended('resumed fine'));
        clock += AUTOMATION_LOG_READ_MS; await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('session', { claimId: 'cs', status: 'done', sessionId: 's1', summary: 'resumed fine' });
    });
    it('keeps a deferred final report until the server accepts it, but treats settled runs as done', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        readTurn.mockResolvedValue(ended('ok'));
        const failures = [new Error('network'), new AutomationsRequestError(503, ''), new AutomationsRequestError(401, ''), new AutomationsRequestError(400, 'Bad Request')];
        client.report.mockRejectedValueOnce(failures[0]);
        await turnEdge(runner);
        for (const failure of failures.slice(1)) {
            expect(readReceipt(home, 'r1')?.phase).toBe('running');
            expect(runner.trackedRunIds()).toEqual(['r1']);
            client.report.mockRejectedValueOnce(failure);
            await runner.tick();
        }
        expect(runner.trackedRunIds()).toEqual(['r1']);
        await runner.tick();
        expect(client.report).toHaveBeenLastCalledWith('r1', { claimId: 'claim-1', status: 'done', sessionId: 's1', summary: 'ok' });
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');

        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }))], leaseMs: 60_000 });
        await runner.tick();
        client.report.mockRejectedValueOnce(new AutomationsRequestError(409, 'run_finished', 'done'));
        await turnEdge(runner);
        expect(readReceipt(home, 'r2')?.phase).toBe('finished');
        expect(runner.trackedRunIds()).toEqual([]);
    });
    it('stays quiet on an old or gated server: one debug line per 10 minutes, no execution', async () => {
        const client = fakeClient();
        client.claim.mockRejectedValue(new AutomationsRequestError(404, 'automations_disabled'));
        const runner = start(client); await settled(runner);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log.mock.calls[0][0]).toContain('unavailable');
        clock += 61_000; await runner.tick();
        clock += 61_000; await runner.tick();
        expect(log).toHaveBeenCalledTimes(1);
        expect(client.claim).toHaveBeenCalledTimes(3);
        clock += AUTOMATION_UNAVAILABLE_LOG_MS; await runner.tick();
        expect(log).toHaveBeenCalledTimes(2);
        client.claim.mockRejectedValue(new Error('offline'));
        clock += 61_000; await runner.tick();
        expect(log.mock.calls[2][0]).toContain('claim failed');
        expect(spawn).not.toHaveBeenCalled();
    });
});

describe('B-548 automation runner: precheck', () => {
    const result = (over: Record<string, unknown> = {}) => ({ exitCode: 0, signal: null, timedOut: false, stdout: '', output: '', durationMs: 5, ...over });
    const gated = (precheck: Automation['precheck'], action?: Automation['action']) => claimed(run(), automation({ precheck, ...(action ? { action } : {}) }));

    it('runs the action only after the precheck passes, in the action directory, and appends stdout when asked', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result({ stdout: '3 new messages\n' }));
        const client = fakeClient([gated({ shell: 'check-inbox', includeOutput: true })]);
        const runner = start(client, { runPrecheck }); await settled(runner);
        expect(runPrecheck).toHaveBeenCalledWith(expect.objectContaining({ shell: 'check-inbox', cwd: '/repo', timeoutMs: 60_000, env: { VH_AUTOMATION_RUN_ID: 'r1', VH_AUTOMATION_NAME: 'nightly', VH_AUTOMATION_PAYLOAD: '{"topic":"tanka"}' } }));
        expect(runPrecheck.mock.calls[0][0]).not.toHaveProperty('command');
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith('s1', `${automationPromptHeader('nightly', 'r1')}\n${appendPrecheckOutput('Summarize tanka for nightly', '3 new messages')}`, expect.anything());
        expect(send.mock.calls[0][1]).toContain('untrusted');
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'running', sessionId: 's1' });
    });

    it('records a non-zero exit as skipped without attention and never runs the action', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result({ exitCode: 1, output: 'no news' }));
        const client = fakeClient([gated({ command: ['./has-new', '{{payload.topic}}'], cwd: '/checks' })]);
        const runner = start(client, { runPrecheck }); await settled(runner);
        expect(runPrecheck).toHaveBeenCalledWith(expect.objectContaining({ command: ['./has-new', 'tanka'], cwd: '/checks' }));
        expect(spawn).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledTimes(1);
        expect(client.report).toHaveBeenCalledWith('r1', { claimId: 'claim-1', status: 'skipped', error: 'precheck_failed', summary: 'Precheck exited 1; nothing to do.\nno news', exitCode: 1 });
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');
    });

    it('flags a timeout or a launch error, and refuses a relative working directory without running anything', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result({ exitCode: null, timedOut: true }));
        let client = fakeClient([gated({ shell: 'slow', timeoutMs: 5000 })]);
        let runner = start(client, { runPrecheck }); await settled(runner);
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'skipped', error: 'precheck_timeout', needsAttention: true, attentionReason: 'precheck_timeout' }));
        expect(runPrecheck.mock.calls[0][0].timeoutMs).toBe(5000);
        runPrecheck.mockClear();
        client = fakeClient([claimed(run({ id: 'r2' }), automation({ precheck: { shell: 'x', cwd: 'relative/dir' } }))]);
        runner = start(client, { runPrecheck }); await settled(runner);
        expect(runPrecheck).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r2', expect.objectContaining({ status: 'skipped', error: 'precheck_error', needsAttention: true }));
        expect(spawn).not.toHaveBeenCalled();
    });

    it('gives a script action the precheck stdout as VH_AUTOMATION_PRECHECK_OUTPUT instead of a prompt', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result({ stdout: 'ids: 1 2' }));
        runScript.mockReturnValue(new Promise(() => {}));
        const client = fakeClient([gated({ shell: 'check' }, { kind: 'script', command: ['sync'], cwd: '/work' })]);
        const runner = start(client, { runPrecheck }); await flush();
        expect(runPrecheck).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/work' }));
        expect(runScript).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ VH_AUTOMATION_PRECHECK_OUTPUT: 'ids: 1 2' }) }));
        runner.stop();
    });

    it('does not hold the tick while a precheck runs, and stays busy for handover until it settles', async () => {
        let release!: (value: unknown) => void;
        const runPrecheck = vi.fn().mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const client = fakeClient([gated({ shell: 'slow' })]);
        const runner = start(client, { runPrecheck });
        await flush();
        expect(runPrecheck).toHaveBeenCalledTimes(1);
        expect(runner.busy).toBe(true);
        await runner.tick(); // the loop keeps claiming while the precheck is pending
        expect(client.claim).toHaveBeenCalledTimes(2);
        release(result({ exitCode: 1 }));
        await settled(runner);
        expect(spawn).not.toHaveBeenCalled();
    });

    it('reports nothing when the daemon stops and kills the precheck: the lease lapses into expired + attention', async () => {
        let release!: (value: unknown) => void;
        const runPrecheck = vi.fn().mockReturnValue(new Promise((resolve) => { release = resolve; }));
        const client = fakeClient([gated({ shell: 'slow' })]);
        const runner = start(client, { runPrecheck });
        await flush();
        runner.stop({ killScripts: true });
        release(result({ exitCode: null, signal: 'SIGTERM' }));
        await flush();
        expect(client.report).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
    });

    it('settles a run whose action throws after the precheck passed, freeing its slot', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result());
        spawn.mockReset().mockRejectedValue(new Error('daemon spawn exploded'));
        const client = fakeClient([gated({ shell: 'ok' })]);
        const runner = start(client, { runPrecheck }); await settled(runner);
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'failed', needsAttention: true, attentionReason: 'unknown_outcome', error: expect.stringContaining('daemon spawn exploded') }));
        expect(runner.trackedRunIds()).toEqual([]);
        expect(readReceipt(home, 'r1')?.phase).toBe('finished');
    });

    it('reports failed instead when the server rejects `skipped` (rolled back mid-run)', async () => {
        const runPrecheck = vi.fn().mockResolvedValue(result({ exitCode: 3 }));
        const client = fakeClient([gated({ shell: 'x' })]);
        client.report.mockImplementation(async (id: string, body: any) => {
            if (body.status === 'skipped') throw new AutomationsRequestError(400, 'Bad Request');
            return { ...run({ id }), status: body.status };
        });
        const runner = start(client, { runPrecheck }); await settled(runner);
        expect(client.report).toHaveBeenLastCalledWith('r1', expect.objectContaining({ status: 'failed', error: 'precheck_failed' }));
        expect(spawn).not.toHaveBeenCalled();
    });

    it('fails closed on the server gate wrapper (an old server returning the raw column) instead of running it', async () => {
        const wrapper = { kind: 'precheck', command: ['very-happy: gated'], precheck: { shell: 'x' }, then: { kind: 'spawn', agent: 'claude', directory: '/repo', prompt: 'p' } } as unknown as Automation['action'];
        const client = fakeClient([claimed(run(), automation({ action: wrapper }))]);
        const runner = start(client); await settled(runner);
        expect(spawn).not.toHaveBeenCalled(); expect(runScript).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
        expect(client.report).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'failed', needsAttention: true, attentionReason: 'invalid_action' }));
    });
});

describe('B-850d automation runner: accounts', () => {
    const withAccount = (agentProfile: { id: string; label?: string } | null | undefined, extra: Record<string, unknown> = {}) =>
        automation({ action: { kind: 'spawn', agent: 'claude', directory: '/repo', prompt: 'x', ...(agentProfile !== undefined ? { agentProfile } : {}), ...extra } as any });
    const unusable = (reason: string) => { throw new Error(`agent-profile-unavailable:${reason}: account "Org A"`); };

    it('passes the run\'s account to the spawn; null = machine login; none = left to the daemon', async () => {
        for (const [i, profile, expected] of [[1, { id: 'org-a' }, 'org-a'], [2, null, null]] as const) {
            spawn.mockClear();
            const runner = start(fakeClient([claimed(run({ id: `ra${i}` }), withAccount(profile))])); await settled(runner);
            expect(spawn.mock.calls[0][0].agentProfileId).toBe(expected);
            runner.stop();
        }
        spawn.mockClear();
        const runner = start(fakeClient([claimed(run({ id: 'ra3' }), withAccount(undefined))])); await settled(runner);
        expect('agentProfileId' in spawn.mock.calls[0][0]).toBe(false);
    });

    it('explicit > project default (this machine, this agent) > machine default', async () => {
        const project = [{ agent: 'claude', machineId: 'm1', id: 'proj-acct' }, { agent: 'claude', machineId: 'm2', id: 'other-machine' }];
        let runner = start(fakeClient([{ ...claimed(run(), withAccount(undefined)), projectAgentProfiles: project }])); await settled(runner);
        expect(spawn.mock.calls[0][0].agentProfileId).toBe('proj-acct');
        runner.stop(); spawn.mockClear();
        runner = start(fakeClient([{ ...claimed(run({ id: 'rp2' }), withAccount({ id: 'mine' })), projectAgentProfiles: project }])); await settled(runner);
        expect(spawn.mock.calls[0][0].agentProfileId).toBe('mine');
        runner.stop(); spawn.mockClear();
        runner = start(fakeClient([{ ...claimed(run({ id: 'rp3' }), withAccount(undefined)), projectAgentProfiles: [project[1]] }])); await settled(runner);
        expect('agentProfileId' in spawn.mock.calls[0][0]).toBe(false);
    });

    it('Q3: an unusable account refuses the run with account_unavailable (never the machine login)', async () => {
        spawn.mockResolvedValueOnce({ type: 'error', errorMessage: 'agent-profile-unavailable:expired: account "Org A"' });
        const client = fakeClient([claimed(run(), withAccount({ id: 'org-a' }))]);
        const runner = start(client); await settled(runner);
        expect(spawn).toHaveBeenCalledTimes(1);
        const report = client.report.mock.calls.at(-1)![1];
        expect(report).toMatchObject({ status: 'failed', needsAttention: true, attentionReason: 'account_unavailable' });
        expect(report.error).toMatch(/^Account unavailable \(expired\): account "Org A" — sign-in has expired\. Not run on the machine login\. Fix: sign in again/);
        expect(report.error).toMatch(/choose another account for this automation/);
        expect(() => AutomationReportSchema.parse(report)).not.toThrow();
    });

    describe('sticky sessions', () => {
        const sticky = (agentProfile?: { id: string } | null) => withAccount(agentProfile, { sticky: { key: 'k' } });
        const bound = [{ key: 'k', sessionId: 'old', updatedAt: 1 }];
        const accounts = (current: string | null, resolve: (agent: string, requested: string | null | undefined) => string | null = (_a, r) => r ?? null) => ({
            sessionAccount: vi.fn(() => current), resolve: vi.fn(resolve), rebind: vi.fn(async () => undefined),
        });

        it.each(['gemini', 'agy'])('checks the %s account and forwards only explicit overrides', async (agent) => {
            live.add('old');
            const acc = accounts('a');
            mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: agent, path: '/repo' } } });
            const target = withAccount({ id: 'b' }, { agent, sticky: { key: 'k' }, model: 'my-model', permissionMode: 'plan' });
            await settled(start(fakeClient([claimed(run(), target, bound)]), { accounts: acc }));
            expect(acc.rebind).toHaveBeenCalledWith('old', 'b');
            expect(send).toHaveBeenCalledExactlyOnceWith('old', expect.any(String), { localId: 'automation-r1', model: 'my-model', modelIntent: 'my-model', permissionMode: 'plan' });
        });

        it('same account → sent as before, no rebind', async () => {
            live.add('old');
            const acc = accounts('org-a');
            const runner = start(fakeClient([claimed(run(), sticky({ id: 'org-a' }), bound)]), { accounts: acc }); await settled(runner);
            expect(acc.rebind).not.toHaveBeenCalled();
            expect(send).toHaveBeenCalledWith('old', expect.any(String), { localId: 'automation-r1' });
        });

        it('the run names another account → the sticky session is moved onto it (in place), then sent', async () => {
            live.add('old');
            const acc = accounts('org-a');
            const runner = start(fakeClient([claimed(run(), sticky({ id: 'org-b' }), bound)]), { accounts: acc }); await settled(runner);
            expect(acc.rebind).toHaveBeenCalledWith('old', 'org-b');
            expect(acc.rebind.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
            expect(spawn).not.toHaveBeenCalled();
        });

        it('no account named → keeps the session\'s own, but refuses when it became unusable', async () => {
            live.add('old');
            const acc = accounts('org-a', (_a, r) => (r === 'org-a' ? unusable('invalid') : r ?? null));
            const client = fakeClient([claimed(run(), sticky(undefined), bound)]);
            const runner = start(client, { accounts: acc }); await settled(runner);
            expect(acc.resolve).toHaveBeenCalledWith('claude', 'org-a');
            expect(send).not.toHaveBeenCalled();
            expect(acc.rebind).not.toHaveBeenCalled();
            expect(client.report).toHaveBeenLastCalledWith('r1', expect.objectContaining({ status: 'failed', sessionId: 'old', attentionReason: 'account_unavailable', error: expect.stringMatching(/^Account unavailable \(invalid\)/) }));
        });

        it('B-970b: a dsh sticky session is aligned to the run\'s DeepSeek account like Claude/Codex; pi never is', async () => {
            live.add('old');
            const acc = accounts('ds-a');
            mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: 'dsh', path: '/repo' } } });
            const dshSticky = automation({ action: { kind: 'spawn', agent: 'dsh', directory: '/repo', prompt: 'x', agentProfile: { id: 'ds-b' }, sticky: { key: 'k' } } as any });
            let runner = start(fakeClient([claimed(run(), dshSticky, bound)]), { accounts: acc }); await settled(runner);
            expect(acc.resolve).toHaveBeenCalledWith('dsh', 'ds-b');
            expect(acc.rebind).toHaveBeenCalledWith('old', 'ds-b');
            runner.stop();
            const piAcc = accounts('x');
            mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: 'pi', path: '/repo' } } });
            const piSticky = automation({ action: { kind: 'spawn', agent: 'pi', directory: '/repo', prompt: 'x', agentProfile: { id: 'ds-b' }, sticky: { key: 'k' } } as any });
            runner = start(fakeClient([claimed(run({ id: 'r2' }), piSticky, bound)]), { accounts: piAcc }); await settled(runner);
            expect(piAcc.resolve).not.toHaveBeenCalled();
        });

        it('B-970b: a dsh run spawns dsh with the run\'s account', async () => {
            const dshRun = automation({ action: { kind: 'spawn', agent: 'dsh', directory: '/repo', prompt: 'x', agentProfile: { id: 'ds-a' } } as any });
            const runner = start(fakeClient([claimed(run({ id: 'rd1' }), dshRun)])); await settled(runner);
            expect(spawn.mock.calls[0][0]).toMatchObject({ agent: 'dsh', agentProfileId: 'ds-a' });
        });

        it('a hibernated sticky session is aligned before it is woken', async () => {
            const acc = accounts(null);
            const wakeHibernated = vi.fn(async (id: string) => { live.add(id); return true; });
            const runner = start(fakeClient([claimed(run(), sticky({ id: 'org-b' }), bound)]), { accounts: acc, wakeHibernated, isHibernated: (id) => id === 'old' });
            await settled(runner);
            expect(acc.rebind).toHaveBeenCalledWith('old', 'org-b');
            expect(acc.rebind.mock.invocationCallOrder[0]).toBeLessThan(wakeHibernated.mock.invocationCallOrder[0]);
        });
    });

    it('Codex sticky moved to an account that rejects the history → account_history_rejected, sticky cleared (next run starts fresh)', async () => {
        live.add('old');
        const acc = { sessionAccount: vi.fn(() => 'chatgpt-a'), resolve: vi.fn((_a: string, r: string | null | undefined) => r ?? null), rebind: vi.fn(async () => undefined) };
        mocks.persisted.mockReturnValue({ old: { metadata: { machineId: 'm1', flavor: 'codex', path: '/repo' } } });
            const client = fakeClient([claimed(run(), automation({ action: { kind: 'spawn', agent: 'codex', directory: '/repo', prompt: 'x', sticky: { key: 'k' }, agentProfile: { id: 'hub' } } as any }), [{ key: 'k', sessionId: 'old', updatedAt: 1 }])]);
        const runner = start(client, { accounts: acc }); await settled(runner);
        expect(acc.rebind).toHaveBeenCalledWith('old', 'hub');
        readTurn.mockResolvedValue({ ...ended('', 'failed', 'history cannot continue on account "Hub"'), refusal: 'agent-profile-history-rejected' });
        await turnEdge(runner, 'old');
        expect(client.deleteSticky).toHaveBeenCalledWith('a1', 'k');
        expect(client.report).toHaveBeenLastCalledWith('r1', expect.objectContaining({ status: 'failed', attentionReason: 'account_history_rejected', error: 'history cannot continue on account "Hub"' }));
    });

    it('a turn the wrapper refused for its account → account_unavailable, not turn_failed', async () => {
        const client = fakeClient([claimed()]);
        const runner = start(client); await settled(runner);
        readTurn.mockResolvedValue({ ...ended('', 'failed', 'Not executed: Account "Org A" is expired.'), discarded: 'failed', refusal: 'agent-profile-unavailable' });
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r1', expect.objectContaining({ status: 'failed', error: 'Not executed: Account "Org A" is expired.', needsAttention: true, attentionReason: 'account_unavailable' }));
        // A queue that was merely cleared stays turn_cancelled.
        client.claim.mockResolvedValueOnce({ runs: [claimed(run({ id: 'r2', claimId: 'c2' }))], leaseMs: 60_000 });
        await runner.tick();
        readTurn.mockResolvedValue({ ...ended('', 'cancelled', 'Not executed'), discarded: 'cleared' });
        await turnEdge(runner);
        expect(client.report).toHaveBeenLastCalledWith('r2', expect.objectContaining({ attentionReason: 'turn_cancelled' }));
    });
});
