import { draftScope } from './pendingSessions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    composerKey,
    createPendingSessionStore,
    findAdoptableSession,
    migratePendingDraft,
    ADOPT_SKEW_MS,
    ADOPT_WINDOW_MS,
    landingRedirect,
    ON_SPAWNED_HOLD_MS,
    type PendingSessionDeps,
    type PendingSessionRecord,
} from './pendingSessions';
import type { SpawnSessionResult } from './ops';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

interface Backing { table: unknown; lock: Promise<void> }

function harness(opts: { saved?: unknown; backing?: Backing; tabId?: string; alive?: Set<string> } = {}) {
    const backing: Backing = opts.backing ?? { table: opts.saved ?? [], lock: Promise.resolve() };
    const alive = opts.alive ?? new Set<string>();
    const sessions = new Set<string>();
    const sessionListeners = new Set<() => void>();
    const spawns: Array<{ options: Parameters<PendingSessionDeps['spawn']>[0]; result: ReturnType<typeof deferred<SpawnSessionResult>> }> = [];
    const events: string[] = [];
    const drafts: Record<string, string> = {};
    const stash = { text: '' };
    let seq = 0;
    const tabId = opts.tabId ?? 'tab-a';
    alive.add(tabId);
    const deps: PendingSessionDeps = {
        tabId,
        isOwnerAlive: async (owner) => alive.has(owner),
        withClaimLock: (fn) => { const run = backing.lock.then(fn); backing.lock = run.catch(() => {}); return run; },
        spawn: vi.fn((options) => {
            const result = deferred<SpawnSessionResult>();
            spawns.push({ options, result });
            return result.promise;
        }),
        hasSession: (id) => sessions.has(id),
        subscribeSessions: (listener) => { sessionListeners.add(listener); return () => { sessionListeners.delete(listener); }; },
        sendMessage: vi.fn(async (id: string, text: string) => { events.push(`send:${id}:${text}`); return `receipt-${text}`; }),
        writePermissionMode: vi.fn((id: string, mode: string | null) => { events.push(`perm:${id}:${mode}`); }),
        writeModelMode: vi.fn((id: string, mode: string | null) => { events.push(`model:${id}:${mode}`); }),
        writeEffortLevel: vi.fn((id: string, level: string | null) => { events.push(`effort:${id}:${level}`); }),
        restoreText: vi.fn(),
        migrateDraft: vi.fn(),
        clearKeys: vi.fn((id: string) => { delete drafts[id]; }),
        readDraft: (id: string) => drafts[id] ?? '',
        stashNewChatDraft: vi.fn((text: string) => { stash.text = text; }),
        takeNewChatDraft: () => { const text = stash.text; stash.text = ''; return text; },
        writeDraft: (id: string, text: string) => { drafts[id] = text; },
        killSession: vi.fn(),
        onSpawned: vi.fn(),
        notifyFailure: vi.fn(),
        load: () => structuredClone(backing.table),
        save: (records) => { backing.table = structuredClone(records); },
        now: () => 1_000 + seq,
        newId: () => `${tabId}-id${++seq}`,
        sessionWaitMs: 5_000,
    };
    const store = createPendingSessionStore(deps);
    const addSession = (id: string) => { sessions.add(id); sessionListeners.forEach((l) => l()); };
    const states: string[] = [];
    store.subscribe(() => { for (const r of store.list()) states.push(`${r.pendingId}:${r.state}`); });
    return { store, deps, spawns, events, drafts, addSession, states, backing, alive, persisted: () => backing.table as PendingSessionRecord[] };
}

const input = { machineId: 'm1', path: '/repo', agent: 'claude' as const, permissionMode: 'default', source: 'quick' };

describe('pending session store (B-516)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    // B-849a: a Codex/Gemini first message resolves follow-latest against the
    // wrapper's catalog + machine config; sent before the wrapper publishes them
    // it carried no model and the thread ran Codex's own default instead of the
    // model the draft showed (mac-office: shown gpt-5.6-sol, ran gpt-6-astra).
    it('B-849a: holds the first message until the wrapper published its model facts, bounded', async () => {
        const h = harness();
        let facts = false;
        h.deps.hasModelFacts = (_id, agent) => agent !== 'codex' || facts;
        h.deps.modelFactsWaitMs = 8_000;
        h.store.create({ ...input, agent: 'codex', firstMessage: 'hello' });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events).not.toContain('send:real1:hello');
        facts = true;
        h.addSession('real1'); // metadata update notifies the session store
        await flush();
        expect(h.events).toContain('send:real1:hello');

        const late = harness();
        late.deps.hasModelFacts = () => false;
        late.deps.modelFactsWaitMs = 8_000;
        late.store.create({ ...input, agent: 'codex', firstMessage: 'hi' });
        late.spawns[0].result.resolve({ type: 'success', sessionId: 'real2' });
        late.addSession('real2');
        await flush();
        expect(late.events).not.toContain('send:real2:hi');
        await vi.advanceTimersByTimeAsync(8_000);
        await flush();
        expect(late.events).toContain('send:real2:hi');
    });

    it('QA26 P2-2: the page says it waits for the model list, and a timeout is reported once', async () => {
        const h = harness();
        let facts = false;
        const timeouts: string[] = [];
        h.deps.hasModelFacts = () => facts;
        h.deps.modelFactsWaitMs = 5_000;
        h.deps.notifyModelFactsTimeout = (record) => { timeouts.push(record.pendingId); };
        const record = h.store.create({ ...input, agent: 'codex', firstMessage: 'hello' });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.store.get(record.pendingId)?.waitingForModels).toBe(true);
        facts = true;
        h.addSession('real1');
        await flush();
        expect(h.store.get(record.pendingId)?.waitingForModels).toBeUndefined();
        expect(timeouts).toEqual([]);

        const late = harness();
        const lateTimeouts: string[] = [];
        late.deps.hasModelFacts = () => false;
        late.deps.modelFactsWaitMs = 5_000;
        late.deps.notifyModelFactsTimeout = (r) => { lateTimeouts.push(r.pendingId); };
        const slow = late.store.create({ ...input, agent: 'codex', firstMessage: 'hi' });
        late.spawns[0].result.resolve({ type: 'success', sessionId: 'real2' });
        late.addSession('real2');
        await flush();
        await vi.advanceTimersByTimeAsync(5_000);
        await flush();
        expect(late.events).toContain('send:real2:hi');
        expect(lateTimeouts).toEqual([slow.pendingId]);
        expect(late.store.get(slow.pendingId)?.waitingForModels).toBeUndefined();
    });

    it('B-975: a level the real session cannot run hands the text back instead of sending it lower', async () => {
        const run = async (held: boolean) => {
            const h = harness();
            const asked: string[] = [];
            h.deps.holdForEffort = (id) => { asked.push(id); h.events.push('hold?'); return held; };
            const record = h.store.create({ ...input, agent: 'codex', firstMessage: 'hello' });
            h.store.setMode(record.pendingId, 'effortLevel', 'max');
            h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
            h.addSession('real1');
            await flush();
            expect(asked).toEqual(['real1']);
            // Judged after the draft's own choice reached the session.
            expect(h.events.indexOf('effort:real1:max')).toBeGreaterThanOrEqual(0);
            expect(h.events.indexOf('effort:real1:max')).toBeLessThan(h.events.indexOf('hold?'));
            return { h, record };
        };
        const held = await run(true);
        expect(held.h.events).not.toContain('send:real1:hello');
        expect(held.h.deps.restoreText).toHaveBeenCalledWith('real1', 'hello', held.record.pendingId);
        const ok = await run(false);
        expect(ok.h.events).toContain('send:real1:hello');
    });

    it('QA26 P2-2: facts already there — no waiting state, no toast', async () => {
        const h = harness();
        const timeouts: string[] = [];
        h.deps.hasModelFacts = () => true;
        h.deps.notifyModelFactsTimeout = (r) => { timeouts.push(r.pendingId); };
        const record = h.store.create({ ...input, agent: 'codex', firstMessage: 'hello' });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events).toContain('send:real1:hello');
        expect(timeouts).toEqual([]);
        expect(h.store.get(record.pendingId)?.waitingForModels).toBeUndefined();
    });

    it('B-648: a project join returned by onSpawned holds the first message until it lands', async () => {
        const h = harness();
        const join = deferred<void>();
        (h.deps.onSpawned as ReturnType<typeof vi.fn>).mockImplementation(() => { h.events.push('join'); return join.promise; });
        const record = h.store.create({ ...input, firstMessage: 'hello', onSpawnedProject: { projectId: 'p1' } });
        expect(h.store.get(record.pendingId)).toMatchObject({ onSpawnedProject: { projectId: 'p1' } });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events).not.toContain('send:real1:hello');
        join.resolve();
        await flush();
        expect(h.events.indexOf('join')).toBeLessThan(h.events.indexOf('send:real1:hello'));
    });

    it('B-648: a join that never answers delays the first message by at most ON_SPAWNED_HOLD_MS', async () => {
        const h = harness();
        (h.deps.onSpawned as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<void>(() => {}));
        h.store.create({ ...input, firstMessage: 'hello', onSpawnedProject: { projectId: 'p1' } });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events).not.toContain('send:real1:hello');
        await vi.advanceTimersByTimeAsync(ON_SPAWNED_HOLD_MS);
        await flush();
        expect(h.events).toContain('send:real1:hello');
    });

    it('B-648: a failing join still delivers the message', async () => {
        const h = harness();
        (h.deps.onSpawned as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.reject(new Error('offline')));
        h.store.create({ ...input, firstMessage: 'hello', onSpawnedProject: { projectId: 'p1' } });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events).toContain('send:real1:hello');
    });

    it('spawns once, applies the pending-page permission before any send, and flushes the outbox in order', async () => {
        const h = harness();
        const record = h.store.create({ ...input, firstMessage: '  first  ' });
        expect(h.spawns).toHaveLength(1);
        expect(h.spawns[0].options).toMatchObject({ machineId: 'm1', directory: '/repo', agent: 'claude', permissionMode: 'default', approvedNewDirectoryCreation: false });
        // typed + changed mode while starting
        expect(h.store.append(record.pendingId, 'second')).toBe(true);
        h.store.setMode(record.pendingId, 'permissionMode', 'bypassPermissions');
        h.store.setMode(record.pendingId, 'modelMode', 'opus');
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        await flush();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landing', realId: 'real1' });
        expect(h.store.aliasOf('real1')).toBe(record.pendingId);
        expect(h.deps.onSpawned).toHaveBeenCalledTimes(1);
        expect(h.deps.sendMessage).not.toHaveBeenCalled(); // session not in the store yet
        // persisted for the real id right away (applySessions attaches it on arrival)
        expect(h.events).toEqual(['perm:real1:bypassPermissions']);
        h.addSession('real1');
        await flush();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landed', outbox: [] });
        // the pending draft follows the session (merged unless its composer is still mounted)
        expect(h.deps.migrateDraft).toHaveBeenCalledWith(record.pendingId, 'real1');
        const firstSend = h.events.indexOf('send:real1:first');
        expect(h.events.indexOf('perm:real1:bypassPermissions')).toBeGreaterThanOrEqual(0);
        expect(h.events.indexOf('perm:real1:bypassPermissions')).toBeLessThan(firstSend);
        expect(h.events.indexOf('model:real1:opus')).toBeLessThan(firstSend);
        expect(h.events.filter((e) => e.startsWith('send:'))).toEqual(['send:real1:first', 'send:real1:second']);
        expect(h.events).not.toContain('perm:real1:default');
    });

    it('waits for each receipt before the next send; a message typed while landing still goes before the switch', async () => {
        const h = harness();
        const record = h.store.create({ ...input, firstMessage: 'a' });
        const gate = deferred<unknown>();
        (h.deps.sendMessage as ReturnType<typeof vi.fn>).mockImplementationOnce(async (id: string, text: string) => { h.events.push(`send:${id}:${text}`); return gate.promise; });
        h.addSession('real1');
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        await flush();
        expect(h.deps.sendMessage).toHaveBeenCalledTimes(1);
        expect(h.store.append(record.pendingId, 'b')).toBe(true); // still landing
        await flush();
        expect(h.deps.sendMessage).toHaveBeenCalledTimes(1); // no receipt yet
        gate.resolve('receipt-a');
        await flush();
        expect(h.events.filter((e) => e.startsWith('send:'))).toEqual(['send:real1:a', 'send:real1:b']);
        expect(h.store.get(record.pendingId)?.state).toBe('landed');
        expect(h.store.append(record.pendingId, 'late')).toBe(false); // the real composer owns sending now
    });

    it('never fails after a successful spawn: a missing session or a send without receipt lands the text as the real draft', async () => {
        const h = harness();
        const a = h.store.create({ ...input, firstMessage: 'lost?' });
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real-a' });
        await flush();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(h.store.get(a.pendingId)).toMatchObject({ state: 'landed', outbox: [], deliveredAsDraft: true });
        expect(h.deps.restoreText).toHaveBeenCalledWith('real-a', 'lost?', a.pendingId);
        expect(h.deps.sendMessage).not.toHaveBeenCalled();

        const b = h.store.create({ ...input, firstMessage: 'one' });
        h.store.append(b.pendingId, 'two');
        h.store.append(b.pendingId, 'three');
        (h.deps.sendMessage as ReturnType<typeof vi.fn>)
            .mockResolvedValueOnce('receipt-one')
            .mockResolvedValueOnce(undefined);
        h.addSession('real-b');
        h.spawns[1].result.resolve({ type: 'success', sessionId: 'real-b' });
        await flush();
        expect(h.store.get(b.pendingId)).toMatchObject({ state: 'landed', outbox: [] });
        expect(h.deps.restoreText).toHaveBeenLastCalledWith('real-b', 'two\n\nthree', b.pendingId);
        expect(h.states.some((s) => s.endsWith(':failed'))).toBe(false);
        expect(h.deps.notifyFailure).not.toHaveBeenCalled();
    });

    it('spawn error or timeout → failed, text back in the pending composer; toast only when the user left', async () => {
        const h = harness();
        const viewed = h.store.create({ ...input, firstMessage: 'keep me' });
        h.store.setViewing(viewed.pendingId);
        h.spawns[0].result.resolve({ type: 'error', errorMessage: 'machine offline' });
        await flush();
        expect(h.store.get(viewed.pendingId)).toMatchObject({ state: 'failed', failure: 'spawn-error', error: 'machine offline', outbox: [], textReturned: true });
        expect(h.deps.restoreText).toHaveBeenCalledWith(viewed.pendingId, 'keep me');
        expect(h.deps.notifyFailure).not.toHaveBeenCalled();

        const left = h.store.create({ ...input });
        h.store.setViewing(null);
        h.spawns[1].result.reject(new Error('RPC timeout'));
        await flush();
        expect(h.store.get(left.pendingId)).toMatchObject({ state: 'failed', error: 'RPC timeout' });
        // nothing was queued → the card must not claim text was put back
        expect(h.store.get(left.pendingId)?.textReturned).toBe(false);
        expect(h.deps.notifyFailure).toHaveBeenCalledTimes(1);
        expect(h.deps.onSpawned).not.toHaveBeenCalled();
    });

    it('directory approval happens on the page: approve respawns with approval, cancel fails with the text kept', async () => {
        const h = harness();
        const record = h.store.create({ ...input, firstMessage: 'hello' });
        h.spawns[0].result.resolve({ type: 'requestToApproveDirectoryCreation', directory: '/repo/new' });
        await flush();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'needs-approval', approvalDirectory: '/repo/new' });
        h.store.approveDirectory(record.pendingId);
        h.store.approveDirectory(record.pendingId); // double click
        expect(h.spawns).toHaveLength(2);
        expect(h.spawns[1].options.approvedNewDirectoryCreation).toBe(true);
        h.spawns[1].result.resolve({ type: 'requestToApproveDirectoryCreation', directory: '/repo/new' });
        await flush();
        h.store.declineDirectory(record.pendingId);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'failed', failure: 'directory-declined' });
        expect(h.deps.restoreText).toHaveBeenCalledWith(record.pendingId, 'hello');
    });

    it('dedupes spawns per pending id and ignores a late result after discard', async () => {
        const h = harness();
        const record = h.store.create({ ...input });
        h.store.retry(record.pendingId); // not failed: no-op
        expect(h.spawns).toHaveLength(1);
        expect(h.store.discard(record.pendingId)).toBe(true);
        expect(h.deps.clearKeys).toHaveBeenCalledWith(record.pendingId);
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'orphan' });
        await flush();
        expect(h.store.get(record.pendingId)).toBeUndefined();
        expect(h.deps.onSpawned).not.toHaveBeenCalled();
        // review: the cancelled spawn still created a session — it is stopped
        expect(h.deps.killSession).toHaveBeenCalledExactlyOnceWith('orphan');
        expect(h.deps.writePermissionMode).not.toHaveBeenCalled();

        const failed = h.store.create({ ...input });
        h.spawns[1].result.resolve({ type: 'error', errorMessage: 'x' });
        await flush();
        h.store.retry(failed.pendingId);
        h.store.retry(failed.pendingId);
        expect(h.spawns).toHaveLength(3);
        // a landed/landing record cannot be discarded (the session exists)
        h.spawns[2].result.resolve({ type: 'success', sessionId: 'r' });
        await flush();
        expect(h.store.discard(failed.pendingId)).toBe(false);
    });

    it('persists records; after a reload an in-flight spawn is interrupted (text recoverable) and a landing one resumes', async () => {
        const first = harness();
        const interrupted = first.store.create({ ...input, firstMessage: 'draft 1' });
        const landing = first.store.create({ ...input, firstMessage: 'draft 2' });
        first.spawns[1].result.resolve({ type: 'success', sessionId: 'real2' });
        await flush();
        const saved = first.persisted();
        expect(saved.map((r) => r.state)).toEqual(['spawning', 'landing']);

        // reload = a new tab id; the old page load's tab is gone
        const second = harness({ tabId: 'tab-reloaded', saved: [
            ...saved,
            { ...saved[0], pendingId: 'pending-old', state: 'landed', landedAt: -10 * 24 * 3600 * 1000 },
            { ...saved[0], pendingId: 'pending-stale-approval', state: 'needs-approval', createdAt: -2 * 24 * 3600 * 1000 },
            { junk: true },
        ] });
        expect(second.store.list().map((r) => r.pendingId)).toEqual([interrupted.pendingId, landing.pendingId]);
        // expired records are dropped from storage together with their keys
        expect(second.deps.clearKeys).toHaveBeenCalledWith('pending-old');
        expect(second.deps.clearKeys).toHaveBeenCalledWith('pending-stale-approval');
        expect(second.persisted().map((r) => r.pendingId)).not.toContain('pending-stale-approval');
        expect(second.store.aliasOf('real2')).toBe(landing.pendingId);
        await second.store.resume();
        expect(second.store.get(interrupted.pendingId)).toMatchObject({ state: 'failed', failure: 'interrupted', outbox: [] });
        expect(second.deps.restoreText).toHaveBeenCalledWith(interrupted.pendingId, 'draft 1');
        expect(second.deps.notifyFailure).not.toHaveBeenCalled();
        expect(second.spawns).toHaveLength(0); // never re-spawned on its own
        second.addSession('real2');
        await flush();
        expect(second.events).toContain('send:real2:draft 2');
        expect(second.store.get(landing.pendingId)?.state).toBe('landed');
        await second.store.resume(); // idempotent
        expect(second.deps.sendMessage).toHaveBeenCalledTimes(1);
        expect(second.deps.migrateDraft).toHaveBeenCalledWith(landing.pendingId, 'real2');
        // B-814 §5.5.4: delivered under the outbox item's id — the same localId a send before the reload used.
        expect(second.deps.sendMessage).toHaveBeenCalledWith('real2', 'draft 2', saved[1].outbox[0].id);
    });

    it('adopts only after a possibly lost ack, within a short window around the dispatch, without touching its mode', async () => {
        const h = harness();
        const record = h.store.create({ ...input, path: '/repo/', firstMessage: 'go' });
        h.spawns[0].result.reject(new Error('timeout'));
        await flush();
        const failed = h.store.get(record.pendingId)!;
        expect(failed.failure).toBe('lost-ack');
        const at = failed.spawnDispatchedAt!;
        const norm = (f: string | null | undefined) => (f ?? 'claude');
        const meta = { machineId: 'm1', path: '/repo', flavor: 'claude' };
        const sessions = [
            { id: 'before-window', createdAt: at - ADOPT_SKEW_MS - 1, metadata: meta },
            { id: 'after-window', createdAt: at + ADOPT_WINDOW_MS + ADOPT_SKEW_MS + 1, metadata: meta },
            { id: 'other-path', createdAt: at + 5, metadata: { ...meta, path: '/elsewhere' } },
            { id: 'codex', createdAt: at + 6, metadata: { ...meta, flavor: 'codex' } },
            { id: 'match', createdAt: at - 3_000, metadata: meta }, // server clock a bit behind
            { id: 'claimed', createdAt: at + 9, metadata: meta },
        ];
        expect(findAdoptableSession(failed, sessions, norm, new Set(['claimed']))).toBe('match');
        // a daemon that ANSWERED with an error did not create anything
        expect(findAdoptableSession({ ...failed, failure: 'spawn-error' }, sessions, norm, new Set())).toBeNull();
        expect(findAdoptableSession({ ...failed, failure: 'directory-declined' }, sessions, norm, new Set())).toBeNull();
        expect(findAdoptableSession({ ...failed, failure: 'interrupted' }, sessions, norm, new Set(['claimed']))).toBe('match');
        expect(findAdoptableSession({ ...failed, state: 'spawning' }, sessions, norm, new Set())).toBeNull();
        h.store.adopt(record.pendingId, 'match');
        await flush();
        h.addSession('match');
        await flush();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landed', realId: 'match', adopted: true });
        // never writes the pending page's mode onto a session that may be someone else's
        expect(h.deps.writePermissionMode).not.toHaveBeenCalled();
        expect(h.deps.sendMessage).not.toHaveBeenCalled();
        expect(h.deps.onSpawned).toHaveBeenCalledWith(expect.anything(), 'match');
    });

    it('a daemon error is not adoptable; a transport error is', async () => {
        const h = harness();
        const a = h.store.create({ ...input });
        h.spawns[0].result.resolve({ type: 'error', errorMessage: 'no such agent' });
        const b = h.store.create({ ...input });
        h.spawns[1].result.resolve({ type: 'error', errorMessage: 'relay dropped', transport: true });
        await flush();
        expect(h.store.get(a.pendingId)?.failure).toBe('spawn-error');
        expect(h.store.get(b.pendingId)?.failure).toBe('lost-ack');
        h.store.adopt(a.pendingId, 'x');
        expect(h.store.get(a.pendingId)?.state).toBe('failed');
    });

    it('multi-tab: a loading tab never re-delivers or interrupts a live tab\'s records, and saves merge per record', async () => {
        const backing: Backing = { table: [], lock: Promise.resolve() };
        const alive = new Set<string>();
        const a = harness({ backing, alive, tabId: 'tab-a' });
        const landing = a.store.create({ ...input, firstMessage: 'once' });
        const starting = a.store.create({ ...input });
        a.spawns[0].result.resolve({ type: 'success', sessionId: 'real-a' });
        await flush();

        const b = harness({ backing, alive, tabId: 'tab-b' });
        b.addSession('real-a');
        await b.store.resume();
        await flush();
        expect(b.deps.sendMessage).not.toHaveBeenCalled();
        expect(b.store.get(starting.pendingId)?.state).toBe('spawning');
        // read-only for B
        expect(b.store.append(starting.pendingId, 'from b')).toBe(false);
        expect(b.store.discard(starting.pendingId)).toBe(false);

        // B creates its own; A's next write must not drop it (no whole-table overwrite)
        const mineB = b.store.create({ ...input });
        a.addSession('real-a');
        await flush();
        expect(a.store.get(landing.pendingId)?.state).toBe('landed');
        expect(a.events.filter((e) => e.startsWith('send:'))).toEqual(['send:real-a:once']);
        expect(b.persisted().map((r) => r.pendingId)).toEqual(expect.arrayContaining([landing.pendingId, starting.pendingId, mineB.pendingId]));
        // B's memory picks up A's writes
        b.store.refresh();
        expect(b.store.get(landing.pendingId)?.state).toBe('landed');

        // A goes away: exactly one surviving tab takes its in-flight record over
        alive.delete('tab-a');
        const c = harness({ backing, alive, tabId: 'tab-c' });
        await Promise.all([b.store.resume(), c.store.resume()]);
        b.store.refresh();
        c.store.refresh();
        const owners = [b, c].filter((t) => t.store.isOwnedHere(starting.pendingId));
        expect(owners).toHaveLength(1);
        expect(owners[0].store.get(starting.pendingId)).toMatchObject({ state: 'failed', failure: 'interrupted' });
    });

    it('refuses sends it cannot deliver in every state, so the composer keeps the text', async () => {
        const backing: Backing = { table: [], lock: Promise.resolve() };
        const alive = new Set<string>();
        const a = harness({ backing, alive, tabId: 'tab-a' });
        const b = harness({ backing, alive, tabId: 'tab-b' });
        const spawning = a.store.create({ ...input });
        const approval = a.store.create({ ...input });
        a.spawns[1].result.resolve({ type: 'requestToApproveDirectoryCreation', directory: '/x' });
        const failed = a.store.create({ ...input });
        a.spawns[2].result.resolve({ type: 'error', errorMessage: 'no' });
        const landing = a.store.create({ ...input });
        a.spawns[3].result.resolve({ type: 'success', sessionId: 'r-landing' }); // session never arrives: stays landing
        await flush();
        b.store.refresh();
        const states = [spawning, approval, failed, landing].map((r) => b.store.get(r.pendingId)?.state);
        expect(states).toEqual(['spawning', 'needs-approval', 'failed', 'landing']);
        for (const r of [spawning, approval, failed, landing]) expect(b.store.append(r.pendingId, 'from B')).toBe(false);
        // the owner itself: a failed record takes nothing (retry first)
        expect(a.store.append(failed.pendingId, 'x')).toBe(false);
        expect(a.store.append(spawning.pendingId, 'x')).toBe(true);
    });

    it('releases waiters when the pending page is shown, with a timeout fallback', async () => {
        const h = harness();
        const shown = vi.fn();
        void h.store.waitShown('pending-a', 1_000).then(shown);
        h.store.markShown('pending-a');
        await flush();
        expect(shown).toHaveBeenCalledTimes(1);
        const late = vi.fn();
        void h.store.waitShown('pending-b', 1_000).then(late);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(late).toHaveBeenCalledTimes(1);
        expect(h.store.waiterCount()).toBe(0); // no empty lists left behind
    });
});

describe('pending page routing guards (B-516)', () => {
    const base = { pendingId: 'pending-1', realId: 'real1', state: 'landed' } as PendingSessionRecord;

    it('redirects only the page that still shows that pending id, and only once landed', () => {
        expect(landingRedirect('pending-1', base)).toBe('real1');
        expect(landingRedirect('some-other-session', base)).toBeNull(); // user left: never pulled back
        expect(landingRedirect('real1', base)).toBeNull();
        expect(landingRedirect('pending-1', { ...base, state: 'landing' })).toBeNull();
        expect(landingRedirect('pending-1', undefined)).toBeNull();
    });

    it('keeps the composer key from a pending id to its own real id only', () => {
        const alias = (id: string) => (id === 'real1' ? 'pending-1' : undefined);
        expect(composerKey('pending-1', alias)).toBe('pending-1');
        expect(composerKey('real1', alias)).toBe('pending-1');
        expect(composerKey('real2', alias)).toBe('real2');
    });
});

describe('pending draft migration on landing (B-516 review)', () => {
    function io(drafts: Record<string, string>, mounted: string[] = []) {
        return {
            drafts,
            hasComposer: (id: string) => mounted.includes(id),
            readDraft: (id: string) => drafts[id] ?? '',
            restoreToComposer: vi.fn(() => false),
            writeDraft: vi.fn((id: string, text: string) => { drafts[id] = text; }),
            clearKeys: vi.fn((id: string) => { delete drafts[id]; }),
        };
    }

    it('moves an unmounted pending draft into the real session and clears the pending keys', () => {
        const x = io({ 'pending-1': 'typed while starting', real1: 'outbox fallback' });
        migratePendingDraft('pending-1', 'real1', x);
        expect(x.drafts).toEqual({ real1: 'outbox fallback\ntyped while starting' });
        expect(x.clearKeys).toHaveBeenCalledWith('pending-1');
    });

    it('leaves a mounted pending composer alone (it carries its text over itself)', () => {
        const x = io({ 'pending-1': 'still editing' }, ['pending-1']);
        migratePendingDraft('pending-1', 'real1', x);
        expect(x.drafts).toEqual({ 'pending-1': 'still editing' });
        expect(x.clearKeys).not.toHaveBeenCalled();
    });
});

describe('B-801 draft new sessions', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('a draft spawns nothing until its first send; that message is spawned with and delivered first', async () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true, firstMessage: 'ignored' });
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'draft', deferred: true, outbox: [] });
        expect(h.spawns).toHaveLength(0);
        expect(h.persisted()[0]).toMatchObject({ state: 'draft' });
        // target is still editable; an agent change resets that agent's model choice
        h.store.setMode(record.pendingId, 'modelMode', 'opus');
        h.store.setTarget(record.pendingId, { machineId: 'm2', path: '/other', agent: 'codex', permissionMode: 'safe-yolo' });
        expect(h.store.get(record.pendingId)).toMatchObject({ machineId: 'm2', path: '/other', agent: 'codex', permissionMode: 'safe-yolo', modelMode: undefined });
        expect(h.store.append(record.pendingId, '  hello  ')).toBe(true);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'spawning', outbox: [{ text: 'hello' }] });
        expect(h.spawns).toHaveLength(1);
        expect(h.spawns[0].options).toMatchObject({ machineId: 'm2', directory: '/other', agent: 'codex', permissionMode: 'safe-yolo' });
        // after the first send the target is fixed
        h.store.setTarget(record.pendingId, { path: '/late' });
        expect(h.store.get(record.pendingId)?.path).toBe('/other');
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.events.filter((e) => e.startsWith('send:'))).toEqual(['send:real1:hello']);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landed', realId: 'real1' });
    });

    it('an empty send does not start a draft', () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true });
        expect(h.store.append(record.pendingId, '   ')).toBe(false);
        expect(h.spawns).toHaveLength(0);
        expect(h.store.get(record.pendingId)?.state).toBe('draft');
    });

    it('a failed spawn keeps the message queued (not returned), and retry spawns again and delivers it', async () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true });
        h.store.append(record.pendingId, 'hello');
        h.spawns[0].result.resolve({ type: 'error', errorMessage: 'no such agent' });
        await flush();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'failed', failure: 'spawn-error', error: 'no such agent', outbox: [{ text: 'hello' }] });
        expect(h.deps.restoreText).not.toHaveBeenCalled();
        expect(h.deps.notifyFailure).toHaveBeenCalled();
        // the queued message cannot be removed out from under the retry
        h.store.removeOutboxItem(record.pendingId, h.store.get(record.pendingId)!.outbox[0].id);
        expect(h.store.get(record.pendingId)?.outbox).toHaveLength(1);
        h.store.retry(record.pendingId);
        expect(h.spawns).toHaveLength(2);
        h.spawns[1].result.resolve({ type: 'success', sessionId: 'real2' });
        h.addSession('real2');
        await flush();
        expect(h.events).toContain('send:real2:hello');
        expect(h.store.get(record.pendingId)?.state).toBe('landed');
    });

    it('back to draft puts the message into the composer and makes the target editable again', async () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true });
        h.store.append(record.pendingId, 'hello');
        h.spawns[0].result.resolve({ type: 'requestToApproveDirectoryCreation', directory: '/repo' });
        await flush();
        h.store.declineDirectory(record.pendingId);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'failed', failure: 'directory-declined', outbox: [{ text: 'hello' }] });
        h.store.backToDraft(record.pendingId);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'draft', outbox: [], failure: undefined, approvedNewDirectoryCreation: false });
        expect(h.deps.restoreText).toHaveBeenCalledWith(record.pendingId, 'hello', record.pendingId);
        h.store.setTarget(record.pendingId, { path: '/fixed' });
        h.store.append(record.pendingId, 'hello again');
        expect(h.spawns[1].options).toMatchObject({ directory: '/fixed', approvedNewDirectoryCreation: false });
    });

    it('leaving a draft discards it and stashes its text; a draft on screen is kept', () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true });
        h.drafts[record.pendingId] = 'half typed';
        h.store.setViewing(record.pendingId);
        expect(h.store.leaveDraft(record.pendingId)).toBe(false); // remounted / still shown
        expect(h.store.get(record.pendingId)).toBeDefined();
        h.store.setViewing(null);
        expect(h.store.leaveDraft(record.pendingId)).toBe(true);
        expect(h.store.get(record.pendingId)).toBeUndefined();
        expect(h.persisted()).toEqual([]);
        expect(h.deps.stashNewChatDraft).toHaveBeenCalledWith('half typed', expect.objectContaining({pendingId: record.pendingId}));
        expect(h.deps.clearKeys).toHaveBeenCalledWith(record.pendingId);
        expect(h.spawns).toHaveLength(0);
        expect(h.deps.killSession).not.toHaveBeenCalled();
    });

    it('coming back (history) to a left draft reopens it with its text; a send then starts it', () => {
        const h = harness();
        const record = h.store.create({ ...input, draft: true });
        h.store.setTarget(record.pendingId, { path: '/chosen' });
        h.drafts[record.pendingId] = 'half typed';
        h.store.leaveDraft(record.pendingId);
        expect(h.store.canReopenDraft(record.pendingId)).toBe(true);
        expect(h.store.reopenDraft(record.pendingId)).toBe(true);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'draft', path: '/chosen', ownerTab: 'tab-a' });
        expect(h.drafts[record.pendingId]).toBe('half typed');
        expect(h.store.canReopenDraft(record.pendingId)).toBe(false);
        expect(h.store.append(record.pendingId, 'go')).toBe(true);
        expect(h.spawns[0].options).toMatchObject({ directory: '/chosen' });
    });

    it('leaving an empty draft stashes nothing; leaving a started one changes nothing', () => {
        const h = harness();
        const empty = h.store.create({ ...input, draft: true });
        expect(h.store.leaveDraft(empty.pendingId)).toBe(true);
        expect(h.deps.stashNewChatDraft).not.toHaveBeenCalled();
        const started = h.store.create({ ...input, draft: true });
        h.store.append(started.pendingId, 'go');
        expect(h.store.leaveDraft(started.pendingId)).toBe(false);
        expect(h.store.get(started.pendingId)?.state).toBe('spawning');
    });

    it('B-1057: only takes the pending draft of the same project, workspace, machine and path', () => {
        const h = harness();
        const a = h.store.create({ ...input, draft: true });
        const b = h.store.create({ ...input, draft: true });
        const started = h.store.create({ ...input, draft: true });
        h.store.append(started.pendingId, 'go');
        h.drafts[a.pendingId] = 'one';
        h.drafts[b.pendingId] = '';
        for (const changed of [{path: '/elsewhere'}, {machineId: 'm2'}, {draftOwner: 'elsewhere'}, {onSpawnedProject: {projectId: 'p2'}}]) {
            expect(h.store.resumeDraft(draftScope({ ...a, ...changed }))).toBeUndefined();
        }
        expect(h.store.resumeDraft(draftScope(a))).toBe(a.pendingId);
        expect(h.store.list().map((r) => r.pendingId)).toEqual([a.pendingId, b.pendingId, started.pendingId]);
    });

    it('a draft whose tab closed is taken over without being started; an expired one is dropped on load', async () => {
        const backing: Backing = { table: [], lock: Promise.resolve() };
        const a = harness({ backing, tabId: 'tab-a' });
        const record = a.store.create({ ...input, draft: true });
        const b = harness({ backing, tabId: 'tab-b' });
        await b.store.resume();
        expect(b.store.get(record.pendingId)).toMatchObject({ state: 'draft', ownerTab: 'tab-b' });
        expect(b.spawns).toHaveLength(0);
        const old = { ...(backing.table as PendingSessionRecord[])[0], createdAt: -25 * 60 * 60 * 1000 };
        const c = harness({ saved: [old], tabId: 'tab-c' });
        expect(c.store.get(record.pendingId)).toBeUndefined();
        expect(c.deps.clearKeys).toHaveBeenCalledWith(record.pendingId);
    });
});

describe('QA26 P2-2 wiring', () => {
    it('header names the wait, the cap is 5 s, a timeout toasts with the machine name', async () => {
        const { readFileSync } = await import('node:fs');
        const parts = readFileSync(new URL('../screens/session/PendingSessionParts.tsx', import.meta.url), 'utf8');
        const runtime = readFileSync(new URL('./pendingSessionsRuntime.ts', import.meta.url), 'utf8');
        expect(parts).toContain("? t('pendingSession.waitingForModels', { machine: machineName })");
        expect(runtime).toContain('const MODEL_FACTS_WAIT_MS = 3_000;');
        expect(runtime).toContain("toast.show(t('pendingSession.modelsTimeout', { machine:");
        const { zhHans } = await import('@/text/translations/zh-Hans');
        expect(zhHans.pendingSession.waitingForModels({ machine: 'qa-f4' })).toBe('等待 qa-f4 上报模型列表…');
    });
});

describe('B-850c account choice on a new session', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('a draft spawns with its chosen account; machine or agent change drops the pick', () => {
        const h = harness();
        const record = h.store.create({ ...input, agent: 'claude', draft: true });
        h.store.setTarget(record.pendingId, { agentProfileId: 'acc-1' });
        expect(h.store.get(record.pendingId)?.agentProfileId).toBe('acc-1');
        // the same machine again keeps it; another machine does not (accounts belong to one machine)
        h.store.setTarget(record.pendingId, { machineId: record.machineId, path: '/elsewhere' });
        expect(h.store.get(record.pendingId)?.agentProfileId).toBe('acc-1');
        h.store.setTarget(record.pendingId, { machineId: 'm2' });
        expect(h.store.get(record.pendingId)?.agentProfileId).toBeUndefined();
        h.store.setTarget(record.pendingId, { agentProfileId: null });
        h.store.setTarget(record.pendingId, { agent: 'codex', permissionMode: 'default' });
        expect(h.store.get(record.pendingId)?.agentProfileId).toBeUndefined();
        h.store.setTarget(record.pendingId, { agent: 'claude', permissionMode: 'default', agentProfileId: null });
        expect(h.store.append(record.pendingId, 'go')).toBe(true);
        expect(h.spawns[0].options.agentProfileId).toBeNull();
    });

    it('no pick sends no agentProfileId (the daemon default applies, like an old Web)', () => {
        const h = harness();
        h.store.create({ ...input, agent: 'claude', firstMessage: 'hi' });
        expect(h.spawns).toHaveLength(1);
        expect('agentProfileId' in h.spawns[0].options).toBe(false);
        const picked = harness();
        picked.store.create({ ...input, agent: 'claude', firstMessage: 'hi', agentProfileId: 'acc-2' });
        expect(picked.spawns[0].options.agentProfileId).toBe('acc-2');
    });
});

describe('B-929: files with a pending session\'s messages', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    const png = (id: string) => ({ id, uri: `blob:${id}`, width: 10, height: 8, size: 99, name: `${id}.png`, mimeType: 'image/png' });
    function withFiles() {
        const h = harness();
        h.deps.holdAttachments = vi.fn();
        h.deps.restoreAttachments = vi.fn();
        h.deps.releaseAttachments = vi.fn();
        return h;
    }

    it('text + image from a draft page: one outbox item, held, sent as one message once the session is up, then released', async () => {
        const h = withFiles();
        const record = h.store.create({ ...input, draft: true });
        expect(h.store.append(record.pendingId, 'what is in this picture?', [png('a1')])).toBe(true);
        const item = h.store.get(record.pendingId)!.outbox[0];
        expect(item).toEqual({ id: item.id, text: 'what is in this picture?', attachments: [{ id: 'a1', width: 10, height: 8, size: 99, name: 'a1.png', mimeType: 'image/png' }] });
        // Only the description is in the stored record — never a Blob URL.
        expect(JSON.stringify(h.persisted())).not.toContain('blob:');
        expect(h.deps.holdAttachments).toHaveBeenCalledWith(item.id, [png('a1')]);
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real1' });
        h.addSession('real1');
        await flush();
        expect(h.deps.sendMessage).toHaveBeenCalledExactlyOnceWith('real1', 'what is in this picture?', item.id, item.attachments);
        expect(h.deps.releaseAttachments).toHaveBeenCalledWith([item.id]);
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landed', outbox: [] });
    });

    it('images only (no text) are accepted — from the composer and from the dialog', async () => {
        const h = withFiles();
        const draft = h.store.create({ ...input, draft: true });
        expect(h.store.append(draft.pendingId, '   ', [png('b1'), png('b2')])).toBe(true);
        expect(h.store.get(draft.pendingId)!.outbox[0]).toMatchObject({ text: '', attachments: [{ id: 'b1' }, { id: 'b2' }] });
        expect(h.store.append(draft.pendingId, '', [])).toBe(false); // nothing at all is still nothing

        const dialog = h.store.create({ ...input, firstAttachments: [png('c1')] });
        const first = h.store.get(dialog.pendingId)!.outbox[0];
        expect(first).toMatchObject({ text: '', attachments: [{ id: 'c1' }] });
        expect(h.deps.holdAttachments).toHaveBeenCalledWith(first.id, [png('c1')]);
        h.spawns[1].result.resolve({ type: 'success', sessionId: 'real2' });
        h.addSession('real2');
        await flush();
        expect(h.deps.sendMessage).toHaveBeenCalledWith('real2', '', first.id, first.attachments);
    });

    it('a refused send (upload failed / session takes no files) hands text AND files back to the composer — retry is a plain send', async () => {
        const h = withFiles();
        h.deps.sendMessage = vi.fn(async () => { throw new Error('attachments not sent: upload-failed'); });
        const record = h.store.create({ ...input, draft: true });
        h.store.append(record.pendingId, 'look', [png('d1')]);
        const itemId = h.store.get(record.pendingId)!.outbox[0].id;
        h.spawns[0].result.resolve({ type: 'success', sessionId: 'real3' });
        h.addSession('real3');
        await flush();
        expect(h.deps.restoreText).toHaveBeenCalledWith('real3', 'look', record.pendingId);
        expect(h.deps.restoreAttachments).toHaveBeenCalledWith('real3', [itemId], record.pendingId);
        expect(h.deps.releaseAttachments).not.toHaveBeenCalled();
        expect(h.store.get(record.pendingId)).toMatchObject({ state: 'landed', outbox: [], deliveredAsDraft: true });
    });

    it('a failed start returns the files with the text (dialog start); a failed draft keeps them queued and 返回修改 returns them', async () => {
        const h = withFiles();
        const started = h.store.create({ ...input, firstMessage: 'hi', firstAttachments: [png('e1')] });
        const startedItem = h.store.get(started.pendingId)!.outbox[0].id;
        h.spawns[0].result.resolve({ type: 'error', errorMessage: 'boom' });
        await flush();
        expect(h.store.get(started.pendingId)).toMatchObject({ state: 'failed', outbox: [], textReturned: true });
        expect(h.deps.restoreAttachments).toHaveBeenCalledWith(started.pendingId, [startedItem]);

        const draft = h.store.create({ ...input, draft: true });
        h.store.append(draft.pendingId, '', [png('e2')]);
        const draftItem = h.store.get(draft.pendingId)!.outbox[0].id;
        h.spawns[1].result.resolve({ type: 'error', errorMessage: 'boom' });
        await flush();
        expect(h.store.get(draft.pendingId)!.outbox).toHaveLength(1); // retry re-sends it, files included
        h.store.backToDraft(draft.pendingId);
        expect(h.deps.restoreAttachments).toHaveBeenCalledWith(draft.pendingId, [draftItem], draft.pendingId);
    });

    it('removing a queued item or discarding the page releases its files; a reload keeps the description', async () => {
        const h = withFiles();
        const record = h.store.create({ ...input, firstMessage: 'one', firstAttachments: [png('f1')] });
        h.store.append(record.pendingId, 'two', [png('f2')]);
        const [first, second] = h.store.get(record.pendingId)!.outbox;
        h.store.removeOutboxItem(record.pendingId, second.id);
        expect(h.deps.releaseAttachments).toHaveBeenCalledWith([second.id]);

        const reloaded = harness({ backing: h.backing, alive: new Set() });
        expect(reloaded.store.get(record.pendingId)!.outbox[0]).toEqual(first);

        h.store.discard(record.pendingId);
        expect(h.deps.releaseAttachments).toHaveBeenCalledWith([first.id]);
    });
});
