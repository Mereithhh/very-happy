import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserTestGlobals } from '@/testing/browserTestGlobals';
import type { Session } from '@/sync/storageTypes';

let storage: typeof import('@/sync/storage').storage;
let apiSocket: typeof import('@/sync/apiSocket').apiSocket;
let sync: typeof import('@/sync/sync').sync;
let flow: typeof import('./forkFlow');
beforeAll(async () => {
    installBrowserTestGlobals();
    // spawn records its entry route (spawnOrigin.ts)
    const w = globalThis.window as unknown as { location?: { pathname?: string } };
    w.location = { ...(w.location ?? {}), pathname: '/session/parent' };
    // Node 20 has no global navigator (spawnOrigin reads userActivation)
    if (typeof globalThis.navigator === 'undefined') Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    ({ storage } = await import('@/sync/storage'));
    ({ apiSocket } = await import('@/sync/apiSocket'));
    ({ sync } = await import('@/sync/sync'));
    flow = await import('./forkFlow');
});

const parent = { id: 'parent', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, presence: 'online', thinking: false, metadataVersion: 1, agentState: null, agentStateVersion: 0, permissionMode: 'plan', modelMode: 'opus', effortLevel: 'high', metadata: { path: '/repo', host: 'h', machineId: 'm', flavor: 'claude', claudeSessionId: '11111111-1111-4111-8111-111111111111' } } as unknown as Session;
const prompt = (id: string, seq: number, text: string) => ({ kind: 'user-text', id, localId: null, createdAt: seq, seq, text });
let calls: { method: string; params: Record<string, unknown> }[];
function stubMachine(answers: Record<string, unknown>) {
    vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async (_m: string, method: string, params: unknown) => {
        calls.push({ method, params: params as Record<string, unknown> });
        const answer = answers[method];
        if (answer instanceof Error) throw answer;
        return answer as never;
    });
}
beforeEach(() => {
    calls = [];
    vi.restoreAllMocks();
    // A refresh lands the new row, as the server would.
    vi.spyOn(sync, 'refreshSessions').mockImplementation(async () => {
        storage.getState().applySessions([{ ...parent, id: 'branch', permissionMode: undefined, modelMode: undefined, effortLevel: undefined } as Session]);
    });
    storage.setState((state) => ({
        ...state,
        machines: { m: { id: 'm', active: true } as never },
        sessionMessages: { parent: { messages: [prompt('b', 3, 'second'), prompt('a', 1, 'first')], messagesMap: {} } as never },
    }));
    storage.getState().applySessions([parent]);
});

describe('B-851 fork from a prompt sent from the Web (no claude uuid)', () => {
    it('cuts before that prompt in the machine transcript and prefills its text in the new composer', async () => {
        stubMachine({
            'claude-list-rewind-points': { type: 'success', points: [{ uuid: 'u-first', text: 'first' }, { uuid: 'u-second', text: 'second' }] },
            'claude-rewind-before-message': { type: 'success', newClaudeSessionId: '22222222-2222-4222-8222-222222222222' },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const session = storage.getState().sessions.parent;
        const target = flow.messageForkTarget(session, prompt('b', 3, 'second') as never, false);
        expect(typeof target).toBe('object');
        expect(await flow.forkFromMessage(session, target as never, 'second')).toBe('branch');
        expect(calls.find((c) => c.method === 'claude-rewind-before-message')?.params).toMatchObject({ cutBeforeUuid: 'u-second' });
        expect(calls.find((c) => c.method === 'spawn-happy-session')?.params).toMatchObject({ parentSessionId: 'parent', forkedFromMessageId: 'b', resumeClaudeSessionId: '22222222-2222-4222-8222-222222222222', permissionMode: 'plan' });
        const branch = storage.getState().sessions.branch;
        expect(branch.draft).toBe('second');
        expect([branch.permissionMode, branch.modelMode, branch.effortLevel]).toEqual(['plan', 'opus', 'high']);
    });
    it('passes the agent kind: a Codex first prompt hidden behind its instructions still cuts by position', async () => {
        stubMachine({
            'codex-list-rewind-points': { type: 'success', points: [{ itemId: 'i-first', text: '# AGENTS.md instructions …' }, { itemId: 'i-second', text: 'second' }] },
            'codex-rewind-before-message': { type: 'success', startFresh: true },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const session = storage.getState().sessions.parent;
        await flow.forkFromMessage(session, { source: { kind: 'codex', sessionId: 'parent', machineId: 'm', directory: '/repo', codexThreadId: 't' }, messageId: 'a' } as never, 'first');
        expect(JSON.stringify(calls.find((c) => c.method === 'codex-rewind-before-message')?.params)).toContain('i-first');
    });
    it('uses a prompt’s own claude uuid without asking the machine', async () => {
        stubMachine({
            'claude-rewind-before-message': { type: 'success', startFresh: true },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const session = storage.getState().sessions.parent;
        const target = flow.messageForkTarget(session, { ...prompt('a', 1, 'first'), claudeUuid: 'u-own' } as never, false);
        expect(target).toMatchObject({ pointId: 'u-own' });
        await flow.forkFromMessage(session, target as never, 'first');
        expect(calls.map((c) => c.method)).toEqual(['claude-rewind-before-message', 'spawn-happy-session']);
        expect(calls[0].params).toMatchObject({ cutBeforeUuid: 'u-own' });
    });
    it('refuses to guess when the transcript has no such prompt', async () => {
        stubMachine({ 'claude-list-rewind-points': { type: 'success', points: [{ uuid: 'u-x', text: 'unrelated' }] } });
        const session = storage.getState().sessions.parent;
        await expect(flow.forkFromMessage(session, { source: { kind: 'claude', sessionId: 'parent', machineId: 'm', directory: '/repo', claudeSessionId: 'c' }, messageId: 'b' }, 'second'))
            .rejects.toMatchObject({ kind: 'missingPoint' });
        expect(calls.map((c) => c.method)).toEqual(['claude-list-rewind-points']);
    });
    it('blocks attachments and an offline machine before any RPC — never a running turn (B-860)', () => {
        const session = { ...storage.getState().sessions.parent, thinking: true };
        expect(flow.messageForkTarget(session, prompt('b', 3, 'second') as never, false)).toMatchObject({ messageId: 'b' });
        expect(flow.messageForkTarget(session, prompt('b', 3, 'second') as never, true)).toBe('attachments');
        storage.setState((state) => ({ ...state, machines: { m: { id: 'm', active: false } as never } }));
        expect(flow.messageForkTarget(session, prompt('b', 3, 'second') as never, false)).toBe('offline');
    });
});

describe('B-851 whole-session fork failures are explained', () => {
    const source = { kind: 'claude' as const, sessionId: 'parent', machineId: 'm', directory: '/repo', claudeSessionId: 'c' };
    it('a daemon without the RPC needs a newer CLI', async () => {
        stubMachine({ 'claude-fork-session': { error: 'Method not found' } });
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, false)).rejects.toMatchObject({ kind: 'outdated' });
    });
    it('an unregistered method on a machine still shown online names both causes', async () => {
        stubMachine({ 'claude-fork-session': new Error('RPC method not available') });
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, false)).rejects.toMatchObject({ kind: 'unreachable' });
    });
    it('a machine that went offline meanwhile says offline', async () => {
        stubMachine({ 'claude-fork-session': new Error('RPC method not available') });
        storage.setState((state) => ({ ...state, machines: { m: { id: 'm', active: false } as never } }));
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, false)).rejects.toMatchObject({ kind: 'offline' });
    });
    it('keeps the machine’s own reason otherwise', async () => {
        stubMachine({ 'claude-fork-session': { error: 'Claude session file not found on this machine' } });
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, false)).rejects.toMatchObject({ kind: 'failed', message: 'Claude session file not found on this machine' });
    });
});

describe('B-860 whole-session fork while a turn runs', () => {
    const source = { kind: 'claude' as const, sessionId: 'parent', machineId: 'm', directory: '/repo', claudeSessionId: 'c' };
    it('keeps the completed turns, prefills the running prompt with the Web’s text and reports it', async () => {
        stubMachine({
            'claude-fork-completed-turns': { type: 'success', newClaudeSessionId: '33333333-3333-4333-8333-333333333333', excludedPrompts: ['[header] second'] },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const fork = await flow.forkWholeSession(storage.getState().sessions.parent, source, true);
        expect(fork).toEqual({ id: 'branch', partial: true, prefilled: true });
        expect(calls.map((c) => c.method)).toEqual(['claude-fork-completed-turns', 'spawn-happy-session']);
        expect(calls[1].params).toMatchObject({ parentSessionId: 'parent', resumeClaudeSessionId: '33333333-3333-4333-8333-333333333333', permissionMode: 'plan' });
        expect(storage.getState().sessions.branch.draft).toBe('second');
    });
    it('B-861 side chat 「转成分叉会话」: the side question is prefilled instead of the running prompt', async () => {
        stubMachine({
            'claude-fork-completed-turns': { type: 'success', newClaudeSessionId: '33333333-3333-4333-8333-333333333333', excludedPrompts: ['[header] second'] },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const fork = await flow.forkWholeSession(storage.getState().sessions.parent, source, true, 'fix the flaky test');
        expect(fork).toEqual({ id: 'branch', partial: true, prefilled: false });
        expect(storage.getState().sessions.branch.draft).toBe('fix the flaky test');
    });
    it('B-861 side chat fork of an idle session copies everything and prefills the side question', async () => {
        stubMachine({
            'claude-fork-session': { type: 'success', newClaudeSessionId: '44444444-4444-4444-8444-444444444444' },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        expect(await flow.forkWholeSession(storage.getState().sessions.parent, source, false, 'next step')).toEqual({ id: 'branch', partial: false, prefilled: false });
        expect(storage.getState().sessions.branch.draft).toBe('next step');
    });
    it('the turn ended meanwhile: a plain fork, no notice, nothing prefilled', async () => {
        stubMachine({
            'codex-fork-completed-turns': { type: 'success', newCodexThreadId: 'thread-2', excludedPrompts: [] },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const codex = { kind: 'codex' as const, sessionId: 'parent', machineId: 'm', directory: '/repo', codexThreadId: 't' };
        expect(await flow.forkWholeSession(storage.getState().sessions.parent, codex, true)).toEqual({ id: 'branch', partial: false, prefilled: false });
        expect(calls[1].params).toMatchObject({ resumeCodexThreadId: 'thread-2' });
    });
    it('the first turn is the running one: noHistory, no session spawned', async () => {
        stubMachine({ 'claude-fork-completed-turns': { type: 'success', startFresh: true, excludedPrompts: ['first'] } });
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, true)).rejects.toMatchObject({ kind: 'noHistory' });
        expect(calls.map((c) => c.method)).toEqual(['claude-fork-completed-turns']);
    });
    it('an older daemon without the RPC asks for a CLI update instead of copying the half-written turn', async () => {
        stubMachine({ 'claude-fork-completed-turns': { error: 'Method not found' } });
        await expect(flow.forkWholeSession(storage.getState().sessions.parent, source, true)).rejects.toMatchObject({ kind: 'outdated' });
        expect(calls.map((c) => c.method)).toEqual(['claude-fork-completed-turns']);
    });
});

describe('ACP branch ownership', () => {
    it.each(['agy', 'dsh'] as const)('uses the selected %s account, same workspace and a new id', async engine => {
        stubMachine({
            'prepare-acp-branch': { engine, agentProfileId: 'dev-account', newAgySessionId: 'fork-id',
                recent: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'done' }] },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const source = { ...parent, metadata: { ...parent.metadata!, flavor: engine, agySessionId: 'original' } } as Session;
        expect(await flow.branchAcp(source, true)).toMatchObject({ id: 'branch', prefilled: engine === 'dsh' });
        expect(calls.map(c => c.method)).toEqual(['prepare-acp-branch', 'spawn-happy-session']);
        expect(calls[1].params).toMatchObject({
            agent: engine, parentSessionId: source.id, agentProfileId: 'dev-account', directory: '/repo',
            permissionMode: 'default',
        });
        expect(calls[1].params.resumeAgySessionId).toBe(engine === 'agy' ? 'fork-id' : undefined);
    });
    it('refuses the source id instead of resuming the original conversation', async () => {
        stubMachine({ 'prepare-acp-branch': { engine: 'agy', newAgySessionId: 'original' } });
        const source = { ...parent, metadata: { ...parent.metadata!, flavor: 'agy', agySessionId: 'original' } } as Session;
        await expect(flow.branchAcp(source, false)).rejects.toThrow();
        expect(calls).toHaveLength(1);
    });
});

describe('slow and unacknowledged forks', () => {
    const source = { kind: 'claude' as const, machineId: 'm', directory: '/repo', sessionId: 'parent', claudeSessionId: parent.metadata!.claudeSessionId! };
    const copy = '44444444-4444-4444-8444-444444444444';
    beforeEach(() => storage.setState({ sessions: { parent } }));
    it.each(['pending', 'disconnect'])('recovers a running Claude copy by receipt after %s and spawns once', async first => {
        const methods: string[] = [];
        let receipt: unknown;
        vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async (_m, method, args: any) => {
            methods.push(method);
            if (method === 'claude-fork-completed-turns') {
                receipt = args.forkRequestId;
                expect(receipt).toBeTruthy();
                if (first === 'disconnect') throw new Error('socket has been disconnected');
                return { type: 'pending', forkRequestId: receipt } as never;
            }
            if (method === 'claude-fork-result') {
                expect(args).toEqual({ forkRequestId: receipt });
                return { type: 'success', forkRequestId: receipt, newClaudeSessionId: copy, excludedPrompts: ['second'] } as never;
            }
            expect(args.resumeClaudeSessionId).toBe(copy);
            return { type: 'success', sessionId: 'branch' } as never;
        });
        const fork = () => flow.forkWholeSession(parent, source, true);
        await expect(Promise.all([fork(), fork()])).resolves.toMatchObject([{ id: 'branch', partial: true }, { id: 'branch' }]);
        expect(methods).toEqual(['claude-fork-completed-turns', 'claude-fork-result', 'spawn-happy-session']);
        expect(storage.getState().sessions.branch.draft).toBe('second');
    });
    it.each(['pending', 'disconnect'])('recovers a running Codex copy by receipt after %s and spawns once', async first => {
        const methods: string[] = [];
        let receipt: unknown;
        vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async (_m, method, args: any) => {
            methods.push(method);
            if (method === 'codex-fork-completed-turns') {
                receipt = args.forkRequestId;
                expect(receipt).toBeTruthy();
                if (first === 'disconnect') throw new Error('socket has been disconnected');
                return { type: 'pending', forkRequestId: receipt } as never;
            }
            if (method === 'codex-fork-result') {
                expect(args).toEqual({ forkRequestId: receipt });
                return { type: 'success', forkRequestId: receipt, newCodexThreadId: copy, excludedPrompts: ['second'] } as never;
            }
            expect(args.resumeCodexThreadId).toBe(copy);
            return { type: 'success', sessionId: 'branch' } as never;
        });
        const fork = () => flow.forkWholeSession(parent, { kind: 'codex', machineId: 'm', directory: '/repo', sessionId: 'parent', codexThreadId: 'original' }, true);
        await expect(Promise.all([fork(), fork()])).resolves.toMatchObject([{ id: 'branch', partial: true }, { id: 'branch' }]);
        expect(methods).toEqual(['codex-fork-completed-turns', 'codex-fork-result', 'spawn-happy-session']);
        expect(storage.getState().sessions.branch.draft).toBe('second');
    });
    it.each([{ error: 'Method not found' }, { type: 'success', newClaudeSessionId: copy, forkRequestId: 'unrelated' }])(
        'never replays a copy or adopts an unknown receipt', async response => {
            stubMachine({ 'claude-fork-session': new Error('operation has timed out'), 'claude-fork-result': response });
            await expect(flow.forkWholeSession(parent, source, false)).rejects.toMatchObject({ kind: 'timeout' });
            expect(calls.map(c => c.method)).toEqual(['claude-fork-session', 'claude-fork-result']);
        });
    it('never adopts a row after the daemon confirmed a timed-out wrapper was stopped', async () => {
        const error = 'Agent process did not report its session within 25s and was stopped';
        stubMachine({ 'claude-fork-session': { type: 'success', newClaudeSessionId: copy }, 'spawn-happy-session': { error } });
        vi.mocked(sync.refreshSessions).mockImplementation(async () => {
            storage.getState().applySessions([{ ...parent, id: 'stopped', metadata: { ...parent.metadata!, parentSessionId: 'parent', claudeSessionId: copy } }]);
        });
        await expect(flow.forkWholeSession(parent, source, false)).rejects.toMatchObject({ kind: 'failed', message: error });
        expect(sync.refreshSessions).not.toHaveBeenCalled();
    });
    it('does not blame history for an encrypted daemon startup timeout', async () => {
        stubMachine({ 'claude-fork-session': { type: 'success', newClaudeSessionId: copy },
            'spawn-happy-session': { error: 'Session webhook timeout for PID 43' } });
        await expect(flow.forkWholeSession(parent, source, false)).rejects.toMatchObject({ kind: 'unconfirmed' });
        expect(calls.map(c => c.method)).toEqual(['claude-fork-session', 'spawn-happy-session']);
    });

    it('coalesces identical message forks and allows slow copies past the normal 30s deadline', async () => {
        stubMachine({
            'claude-list-rewind-points': { type: 'success', points: [{ uuid: 'u-first', text: 'first' }, { uuid: 'u-second', text: 'second' }] },
            'claude-rewind-before-message': { type: 'success', newClaudeSessionId: copy },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        const target = flow.messageForkTarget(parent, prompt('b', 3, 'second') as never, false);
        const fork = () => flow.forkFromMessage(parent, target as never, 'second');
        expect(await Promise.all([fork(), fork()])).toEqual(['branch', 'branch']);
        expect(calls.map(c => c.method)).toEqual(['claude-list-rewind-points', 'claude-rewind-before-message', 'spawn-happy-session']);
        expect(vi.mocked(apiSocket.machineRPC).mock.calls[1][3]?.timeoutMs).toBeGreaterThan(90_000);
    });

    it.each(['operation has timed out', 'Machine unavailable', 'Multiple machine connections'])(
        'adopts only the exact copy after a lost launch reply without sending twice (%s)', async error => {
            stubMachine({ 'claude-fork-session': { type: 'success', newClaudeSessionId: copy }, 'spawn-happy-session': new Error(error) });
            vi.mocked(sync.refreshSessions).mockImplementation(async () => {
                storage.getState().applySessions(['adopted', 'unrelated', 'shared'].map(id => ({ ...parent, id,
                    ...(id === 'shared' ? { share: { role: 'viewer' } } : {}),
                    metadata: { ...parent.metadata!, parentSessionId: 'parent', claudeSessionId: id === 'unrelated' ? 'other' : copy },
                } as Session)));
            });
            const open = () => flow.forkWholeSession(parent, source, false);
            await expect(Promise.all([open(), open()])).resolves.toMatchObject([{ id: 'adopted' }, { id: 'adopted' }]);
            expect(calls.filter(c => c.method === 'spawn-happy-session')).toHaveLength(1);
        });

    it('does not infer a successful launch from a different session or replay on timeout', async () => {
        stubMachine({ 'claude-fork-session': { type: 'success', newClaudeSessionId: copy }, 'spawn-happy-session': new Error('operation has timed out') });
        await expect(flow.forkWholeSession(parent, source, false)).rejects.toMatchObject({ kind: 'unconfirmed' });
        expect(calls.filter(c => c.method === 'spawn-happy-session')).toHaveLength(1);
    });
});

describe('Antigravity fork menus', () => {
    it('checks ownership again on click and allows only one native fork across menus', async () => {
        const { sessionForkItem } = await import('./useSessionFork');
        const { toast } = await import('@/ui/Toast');
        vi.spyOn(toast, 'show').mockImplementation(() => undefined as never);
        const row = { ...parent, metadata: { ...parent.metadata!, flavor: 'agy', agySessionId: 'native' } } as Session;
        const navigate = vi.fn();
        const item = () => sessionForkItem(row, navigate, ((key: string) => key) as never, 'en')!;
        const first = item();
        const second = item();
        expect(first.label).toBe('session.forkAction');
        stubMachine({
            'prepare-acp-branch': { engine: 'agy', agentProfileId: 'account', newAgySessionId: 'new-native' },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        storage.setState({
            sessions: { parent: { ...row, share: { role: 'driver', operate: true } } as Session },
            machines: { m: { active: true, metadata: { cliAvailability: { roleWorkerVersion: 2 } } } as never },
        });
        first.onSelect();
        expect(calls).toHaveLength(0);
        expect(toast.show).toHaveBeenCalledWith('session.forkUnsupported', 'error');
        storage.setState({ sessions: { parent: row } });
        first.onSelect();
        second.onSelect();
        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/session/branch'));
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(calls.map(call => call.method)).toEqual(['prepare-acp-branch', 'spawn-happy-session']);
        expect(calls[1].params).toMatchObject({ agent: 'agy', parentSessionId: 'parent', resumeAgySessionId: 'new-native' });
        expect(calls[1].params.forkedFromMessageId).toBeUndefined();
    });
});

describe('Antigravity Fork from here', () => {
    const source = { ...parent, metadata: { ...parent.metadata!, flavor: 'agy', agySessionId: 'native' } } as Session;
    const message = { ...prompt('row', 7, 'edit me'), localId: 'local', displaySeq: 10 } as const;
    beforeEach(() => { storage.setState({ sessions: { parent: source } }); });
    it.each([true, false])('uses server order and opens the verified branch as a draft, fresh=%s', async fresh => {
        stubMachine({
            'agy-rewind-before-message': { engine: 'agy', agentProfileId: 'original', beforeSeq: 7,
                ...(fresh ? { startFresh: true } : { newAgySessionId: 'copy' }) },
            'spawn-happy-session': { type: 'success', sessionId: 'branch' },
        });
        await flow.forkAgyFromMessage(source, message as never);
        expect(calls.map(c => c.method)).toEqual(['agy-rewind-before-message', 'spawn-happy-session']);
        expect(calls[0].params).toMatchObject({ beforeSeq: '7', localId: 'local', agySessionId: 'native', sessionId: 'parent' });
        expect(calls[1].params).toMatchObject({ parentSessionId: 'parent', forkedFromMessageId: 'row', agentProfileId: 'original', permissionMode: 'default' });
        expect(calls[1].params.resumeAgySessionId).toBe(fresh ? undefined : 'copy');
        expect(storage.getState().sessions.branch.draft).toBe('edit me');
    });
    it.each([
        [{ error: 'Method not found' }, 'outdated'],
        [{ error: 'No verified Antigravity fork point' }, 'missingPoint'],
        [{ engine: 'agy', agentProfileId: null, newAgySessionId: 'whole' }, 'missingPoint'],
        [{ engine: 'agy', agentProfileId: null, beforeSeq: 7, newAgySessionId: 'native' }, 'failed'],
    ] as const)('never falls back or launches on an unverified copy %s', async (answer, kind) => {
        stubMachine({ 'agy-rewind-before-message': answer });
        await expect(flow.forkAgyFromMessage(source, message as never)).rejects.toMatchObject({ kind });
        expect(calls.map(c => c.method)).toEqual(['agy-rewind-before-message']);
    });
});
