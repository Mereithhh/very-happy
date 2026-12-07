import { describe, it, expect } from 'vitest';
import type { TeamAction, TeamState } from '@slopus/happy-wire';
import { reduceTeam, teamView, CLEANUP_HELD_HINT, CLEANUP_RETAINED_HINT, TeamError, occupiedTeamWorkSlots, otherTeamBinding, transferSessionOut, type TeamActor } from './reducer';

const owner: TeamActor = { kind: 'owner' };
const empty = (): TeamState => ({ id: 'team', name: 'Team', machineId: 'machine', version: 0, bots: [], tasks: [], messages: [], operations: [], createdAt: 1 });
function fixture() {
    let state = empty(); let next = 0;
    const act = (action: TeamAction, actor = owner) => { const r = reduceTeam(state, actor, action, { now: 1000, id: () => `id-${++next}` }); state = r.team; return r; };
    return { act, get state() { return state; } };
}
describe('team coordination invariants', () => {
    it('only account owner changes policy; operation snapshots survive later policy changes', () => {
        const f = fixture();
        f.act({ type: 'join', name: 'Root', sessionId: 'root-session' });
        const root = f.state.bots[0];
        expect(() => f.act({ type: 'set-permission-mode', permissionMode: 'bypassPermissions' }, { kind: 'agent', botId: root.id, generation: 1 })).toThrow('owner_required');
        f.act({ type: 'delegate', goal: 'legacy', acceptance: ['done'] });
        expect(f.state.operations[0].permissionMode).toBe('default');
        f.act({ type: 'set-permission-mode', permissionMode: 'bypassPermissions' });
        for (const assistant of ['claude', 'codex', 'pi-acp', 'agy'] as const) f.act({ type: 'delegate', assistant, goal: assistant, acceptance: ['done'] });
        expect(f.state.operations.slice(1).map(o => o.permissionMode)).toEqual(['bypassPermissions', 'bypassPermissions', 'bypassPermissions', 'bypassPermissions']);
        f.act({ type: 'set-permission-mode', permissionMode: 'default' });
        expect(f.state.operations.slice(1).every(o => o.permissionMode === 'bypassPermissions')).toBe(true);
        f.act({ type: 'delegate', goal: 'new-default', acceptance: ['done'] });
        expect(f.state.operations.at(-1)?.permissionMode).toBe('default');
    });

    it('B-689: owner retry marks a stuck launch once per request and only while its attempt waits', () => {
        const f = fixture();
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const op = f.state.operations[0];
        expect(() => f.act({ type: 'retry-operation', operationId: op.id, claimId: 'x' })).toThrow('stale_claim');
        f.act({ type: 'claim-operation', operationId: op.id, machineId: 'machine', teamLaunchVersion: 1 });
        const claimId = f.state.operations[0].claimId!;
        expect(() => f.act({ type: 'retry-operation', operationId: op.id, claimId })).toThrow('stale_claim'); // still running, not failed
        f.act({ type: 'fail-operation', operationId: op.id, machineId: 'machine', claimId, error: 'Agent process exited during startup (code 1): ECONNRESET' });
        const worker = f.state.bots[0];
        expect(() => f.act({ type: 'retry-operation', operationId: op.id, claimId }, { kind: 'agent', botId: worker.id, generation: worker.generation })).toThrow('owner_required');
        f.act({ type: 'retry-operation', operationId: op.id, claimId });
        expect(f.state.operations[0]).toMatchObject({ status: 'failed', claimId, retryRequestedAt: 1000 });
        f.act({ type: 'retry-operation', operationId: op.id, claimId });
        expect(f.state.operations[0].retryRequestedAt).toBe(1001); // a second request is distinguishable
        const task = f.state.tasks[0];
        f.act({ type: 'cancel', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, reason: 'stop' });
        expect(() => f.act({ type: 'retry-operation', operationId: op.id, claimId })).toThrow('operation_task_not_waiting');
    });

    it('B-951: a cleanup stop that failed and then completed no longer carries the old error', () => {
        const f = fixture();
        f.act({ type: 'delegate', goal: 'w', acceptance: ['a'], directory: '/repo' });
        const spawn = f.state.operations[0];
        f.act({ type: 'claim-operation', operationId: spawn.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.act({ type: 'complete-operation', operationId: spawn.id, machineId: 'machine', claimId: f.state.operations[0].claimId!, sessionId: 's1', workingDirectory: '/wt/op1' });
        const task = f.state.tasks[0];
        f.act({ type: 'submit', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, result: 'ok' });
        f.act({ type: 'accept', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1 });
        const stopId = f.state.operations.at(-1)!.id;
        const stop = () => f.state.operations.find(o => o.id === stopId)!;
        f.act({ type: 'claim-operation', operationId: stopId, machineId: 'machine' });
        f.act({ type: 'fail-operation', operationId: stopId, machineId: 'machine', claimId: stop().claimId!, error: 'worktree has uncommitted changes' });
        expect(stop()).toMatchObject({ type: 'stop', status: 'failed', error: 'worktree has uncommitted changes' });
        f.act({ type: 'complete-operation', operationId: stopId, machineId: 'machine', claimId: stop().claimId! });
        expect(stop()).toMatchObject({ status: 'completed', error: null });
        expect(f.state.tasks.find(t => t.id === task.id)!.cleanup).toBe('done');
    });

    it('B-706: reactivating a bot launches from its source repository, never the removed worktree', () => {
        const f = fixture();
        f.act({ type: 'delegate', goal: 'first', acceptance: ['a'], directory: '/repo' });
        const first = f.state.operations[0];
        expect(first.directory).toBe('/repo');
        f.act({ type: 'claim-operation', operationId: first.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.act({ type: 'complete-operation', operationId: first.id, machineId: 'machine', claimId: f.state.operations[0].claimId!, sessionId: 's1', workingDirectory: '/home/.happy/teams/worktrees/op1' });
        const bot = f.state.bots[0];
        expect(bot.directory).toBe('/home/.happy/teams/worktrees/op1'); // the member's live worktree
        const task = f.state.tasks[0];
        f.act({ type: 'submit', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, result: 'ok' });
        f.act({ type: 'accept', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1 });
        const stop = f.state.operations.at(-1)!;
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: stop.id, machineId: 'machine', claimId: f.state.operations.at(-1)!.claimId! });
        f.act({ type: 'delegate', goal: 'second', acceptance: ['a'], assigneeBotId: bot.id });
        const relaunch = f.state.operations.at(-1)!;
        expect(relaunch).toMatchObject({ type: 'spawn', generation: 2, directory: '/repo' });

        // A launch queued before the fix carries the old worktree; the owner's retry repairs it.
        f.act({ type: 'claim-operation', operationId: relaunch.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.state.operations.at(-1)!.directory = '/home/.happy/teams/worktrees/op1';
        const claimId = f.state.operations.at(-1)!.claimId!;
        f.act({ type: 'fail-operation', operationId: relaunch.id, machineId: 'machine', claimId, error: 'Team repository is missing' });
        f.act({ type: 'retry-operation', operationId: relaunch.id, claimId });
        expect(f.state.operations.at(-1)).toMatchObject({ directory: '/repo', retryRequestedAt: 1000 });
        f.act({ type: 'complete-operation', operationId: relaunch.id, machineId: 'machine', claimId, sessionId: 's2', workingDirectory: '/home/.happy/teams/worktrees/op3' });
        expect(f.state.operations.at(-1)).toMatchObject({ status: 'completed', error: null });
    });

    it('B-761: a reused member\'s new session starts without the previous generation\'s turn event', () => {
        const f = fixture();
        f.act({ type: 'delegate', goal: 'first', acceptance: ['a'], directory: '/repo' });
        const first = f.state.operations[0];
        f.act({ type: 'claim-operation', operationId: first.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.act({ type: 'complete-operation', operationId: first.id, machineId: 'machine', claimId: f.state.operations[0].claimId!, sessionId: 's1' });
        f.act({ type: 'session-event', sessionId: 's1', event: 'idle' });
        expect(f.state.bots[0]).toMatchObject({ lastEvent: 'idle', lastEventAt: 1000 });
        const task = f.state.tasks[0];
        f.act({ type: 'submit', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, result: 'ok' });
        f.act({ type: 'accept', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1 });
        const stop = f.state.operations.at(-1)!;
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: stop.id, machineId: 'machine', claimId: f.state.operations.at(-1)!.claimId! });
        f.act({ type: 'delegate', goal: 'second', acceptance: ['a'], assigneeBotId: f.state.bots[0].id });
        const relaunch = f.state.operations.at(-1)!;
        f.act({ type: 'claim-operation', operationId: relaunch.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.act({ type: 'complete-operation', operationId: relaunch.id, machineId: 'machine', claimId: f.state.operations.at(-1)!.claimId!, sessionId: 's2' });
        expect(f.state.bots[0].sessionId).toBe('s2');
        expect(f.state.bots[0].lastEvent).toBeUndefined();
        expect(f.state.bots[0].lastEventAt).toBeUndefined();
        f.act({ type: 'session-event', sessionId: 's2', event: 'idle' });
        expect(f.state.bots[0]).toMatchObject({ lastEvent: 'idle' });
    });

    it('B-729: a rebind (adopt) or cleanup keeps the unbound conversation in previousSessionIds', () => {
        const f = fixture(); f.act({ type: 'join', name: 'Root', sessionId: 's1' }); const root = f.state.bots[0];
        expect(root.previousSessionIds).toBeUndefined();
        f.act({ type: 'join', name: 'Root', sessionId: 's2', botId: root.id });
        expect(f.state.bots[0]).toMatchObject({ sessionId: 's2', previousSessionIds: ['s1'] });
        f.act({ type: 'join', name: 'Root', sessionId: 's2', botId: root.id }); // same binding: no duplicate history
        expect(f.state.bots[0].previousSessionIds).toEqual(['s1']);
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const spawn = f.state.operations[0];
        f.act({ type: 'claim-operation', operationId: spawn.id, machineId: 'machine', teamLaunchVersion: 1 });
        f.act({ type: 'complete-operation', operationId: spawn.id, machineId: 'machine', claimId: f.state.operations[0].claimId!, sessionId: 'w1' });
        const task = f.state.tasks[0];
        f.act({ type: 'submit', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, result: 'ok' });
        f.act({ type: 'accept', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1 });
        const stop = f.state.operations.at(-1)!;
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: stop.id, machineId: 'machine', claimId: f.state.operations.at(-1)!.claimId! });
        expect(f.state.bots[1]).toMatchObject({ sessionId: null, previousSessionIds: ['w1'] });
    });
    it('fences old bot credentials after rebind', () => {
        const f = fixture(); f.act({ type: 'join', name: 'Root', sessionId: 's1' }); const bot = f.state.bots[0];
        f.act({ type: 'join', name: 'Root', sessionId: 's2', botId: bot.id });
        expect(() => f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] }, { kind: 'agent', botId: bot.id, generation: 1 })).toThrow('stale_agent');
    });
    it('does not expose sibling goals or permit sibling control to a worker', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'secret-a', acceptance: ['a'] }); f.act({ type: 'delegate', goal: 'secret-b', acceptance: ['b'] });
        const actor: TeamActor = { kind: 'agent', botId: f.state.bots[0].id, generation: 1 };
        expect(teamView(f.state, actor).tasks.map(t => t.goal)).toEqual(['secret-a']);
        expect(teamView(f.state, actor).operations.map(o => o.taskId)).toEqual([f.state.tasks[0].id]);
        expect(teamView(f.state, actor).operations[0].status).toBe('pending');
        expect(() => f.act({ type: 'cancel', taskId: f.state.tasks[1].id, attemptId: f.state.tasks[1].currentAttemptId, goalVersion: 1, reason: 'x' }, actor)).toThrow('task_not_found');
    });
    it('blocks parent submission until children are explicitly accepted', () => {
        const f = fixture(); f.act({ type: 'join', name: 'Root', sessionId: 's' });
        f.act({ type: 'delegate', goal: 'parent', acceptance: ['a'], assigneeBotId: f.state.bots[0].id });
        const parent = f.state.tasks[0];
        f.act({ type: 'delegate', parentTaskId: parent.id, goal: 'child', acceptance: ['a'] }, { kind: 'agent', botId: parent.assigneeBotId, generation: 1 });
        expect(() => f.act({ type: 'submit', taskId: parent.id, attemptId: parent.currentAttemptId, goalVersion: 1, result: 'done' })).toThrow('children_unfinished');
    });
    it('cascades cancellation and suppresses unclaimed spawn operations', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'parent', acceptance: ['a'] }); const parent = f.state.tasks[0];
        f.act({ type: 'delegate', parentTaskId: parent.id, goal: 'child', acceptance: ['a'] });
        f.act({ type: 'cancel', taskId: parent.id, attemptId: parent.currentAttemptId, goalVersion: 1, reason: 'stop' });
        expect(f.state.tasks.every(t => t.status === 'cancelled')).toBe(true);
        expect(f.state.operations.every(o => o.status === 'failed' && o.error === 'task_closed_before_spawn')).toBe(true);
    });
    it('does not reclaim an uncertain spawn but accepts same-claim reconciliation', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] }); const op = f.state.operations[0];
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' }); const claimId = f.state.operations[0].claimId!;
        f.act({ type: 'fail-operation', operationId: op.id, machineId: 'machine', claimId, error: 'lost', unknown: true });
        expect(() => f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' })).toThrow('operation_not_pending');
        f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId, sessionId: 's' });
        expect(f.state.tasks[0].status).toBe('running');
    });
    it('schedules cleanup for a spawn that returns after cancellation', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] }); const op = f.state.operations[0];
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' }); const claimId = f.state.operations[0].claimId!;
        f.act({ type: 'cancel', taskId: f.state.tasks[0].id, attemptId: f.state.tasks[0].currentAttemptId, goalVersion: 1, reason: 'stop' });
        f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId, sessionId: 's' });
        expect(f.state.tasks[0].status).toBe('cancelled'); expect(f.state.operations[1].type).toBe('stop');
    });
    it('rejects stale attempt results after handoff', () => {
        const f = fixture(); f.act({ type: 'join', name: 'A', sessionId: 'a' }); f.act({ type: 'join', name: 'B', sessionId: 'b' });
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'], assigneeBotId: f.state.bots[0].id }); const old = f.state.tasks[0];
        f.act({ type: 'handoff', taskId: old.id, attemptId: old.currentAttemptId, goalVersion: 1, assigneeBotId: f.state.bots[1].id });
        expect(() => f.act({ type: 'submit', taskId: old.id, attemptId: old.currentAttemptId, goalVersion: 1, result: 'stale' })).toThrow('stale_attempt');
    });
    it('turn idle events never complete a task', () => {
        const f = fixture(); f.act({ type: 'join', name: 'Root', sessionId: 'root' }); const root = f.state.bots[0];
        f.act({ type: 'join', name: 'Worker', sessionId: 'worker' }); const worker = f.state.bots[1];
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'], assigneeBotId: worker.id });
        // Owner-created task has no bot recipient; user still sees task state unchanged.
        f.act({ type: 'session-event', sessionId: 'worker', event: 'idle' });
        expect(f.state.tasks[0].status).toBe('running');
        expect(() => f.act({ type: 'session-event', sessionId: 'old-worker', event: 'exited' })).toThrow('session_not_bound');
        expect(root.root).toBe(true);
    });
    it('fences delayed acceptance after a return and resubmission', () => {
        const f = fixture(); f.act({ type: 'join', name: 'A', sessionId: 'a' });
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'], assigneeBotId: f.state.bots[0].id });
        const first = f.state.tasks[0];
        f.act({ type: 'submit', taskId: first.id, attemptId: first.currentAttemptId, goalVersion: 1, result: 'v1' });
        f.act({ type: 'return', taskId: first.id, attemptId: first.currentAttemptId, goalVersion: 1, reason: 'fix' });
        const second = f.state.tasks[0];
        f.act({ type: 'submit', taskId: second.id, attemptId: second.currentAttemptId, goalVersion: 1, result: 'v2' });
        expect(() => f.act({ type: 'accept', taskId: first.id, attemptId: first.currentAttemptId, goalVersion: 1 })).toThrow('stale_attempt');
        expect(f.state.tasks[0].status).toBe('submitted');
    });

    it('archives active work and settles a late spawn without stranding its process', () => {
        const f = fixture();
        f.act({ type: 'join', name: 'Attached', sessionId: 'user-session' });
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const op = f.state.operations[0];
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
        const claimId = f.state.operations[0].claimId!;
        f.act({ type: 'archive' });
        expect(f.state.tasks[0].status).toBe('cancelled');
        expect(f.state.tasks[0].cleanup).toBe('pending');
        expect(f.state.bots[0].sessionId).toBe('user-session');
        expect(() => f.act({type:'delegate', goal:'hidden work', acceptance:['a']})).toThrow('team_archived');
        f.act({type:'complete-operation', operationId:op.id, claimId, machineId:'machine', sessionId:'late-session'});
        const stop = f.state.operations.find(o => o.type === 'stop')!;
        expect(stop.sessionId).toBe('late-session');
        f.act({type:'claim-operation', operationId:stop.id, machineId:'machine'});
        f.act({type:'complete-operation', operationId:stop.id, claimId:f.state.operations.at(-1)!.claimId!, machineId:'machine'});
        expect(f.state.tasks[0].cleanup).toBe('done');
        expect(f.state.bots.find(b => b.id === op.botId)?.sessionId).toBeNull();
        expect(f.state.bots[0].sessionId).toBe('user-session');
    });

    // B-877: 「退出团队模式」 = archive, except that the lead's own session keeps running.
    it('archive with keepLeadSession stops members but never the managed lead', () => {
        const run = (keepLeadSession: boolean) => {
            const f = fixture();
            f.act({ type: 'start', launch: { goal: '目标', directory: '/repo', assistant: 'claude' } });
            const spawned = (sessionId: string) => {
                const op = f.state.operations.at(-1)!;
                f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
                f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId: f.state.operations.find(o => o.id === op.id)!.claimId!, sessionId });
            };
            spawned('lead-session');
            const lead = f.state.bots.find(b => b.root)!;
            f.act({ type: 'delegate', goal: 'member work', acceptance: ['a'], parentTaskId: f.state.tasks[0].id }, { kind: 'agent', botId: lead.id, generation: lead.generation });
            spawned('member-session');
            f.act(keepLeadSession ? { type: 'archive', keepLeadSession: true } : { type: 'archive' });
            return f.state;
        };
        const kept = run(true);
        expect(kept.archivedAt).toBe(1000);
        expect(kept.tasks.every(t => t.status === 'cancelled')).toBe(true);
        expect(kept.operations.filter(o => o.type === 'stop').map(o => o.sessionId)).toEqual(['member-session']);
        expect(kept.bots.find(b => b.root)?.sessionId).toBe('lead-session');
        // Control: a plain archive still stops the lead too.
        expect(run(false).operations.filter(o => o.type === 'stop').map(o => o.sessionId).sort()).toEqual(['lead-session', 'member-session']);
    });

    it('cancels queued launches and deduplicates stops when archiving', () => {
        const f = fixture(); f.act({type:'delegate', goal:'g', acceptance:['a']});
        f.act({type:'archive'});
        expect(f.state.operations[0]).toMatchObject({status:'failed',error:'task_closed_before_spawn'});
        const count = f.state.operations.length;
        f.act({type:'archive'});
        expect(f.state.operations).toHaveLength(count);
    });

    it('cannot bind a spawned bot to another bot existing session', () => {
        const f = fixture(); f.act({ type: 'join', name: 'Root', sessionId: 'root' });
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const op = f.state.operations[0]; f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
        expect(() => f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId: f.state.operations[0].claimId!, sessionId: 'root' })).toThrow('session_already_bound');
    });

    it('allows only explicit owner reconciliation after work ends and preserves its audit note', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const pending = f.state.operations[0];
        expect(() => f.act({ type: 'reconcile-operation', operationId: pending.id, claimId: 'none', note: 'Checked stopped' })).toThrow('stale_claim');
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: pending.id, machineId: 'machine' });
        const op = f.state.operations[0];
        const reconcile: TeamAction = { type: 'reconcile-operation', operationId: op.id, claimId: op.claimId!, note: 'Verified process stopped; worktree preserved manually.' };
        expect(() => f.act(reconcile)).toThrow('operation_task_still_active');
        expect(() => f.act(reconcile, { kind: 'agent', botId: op.botId, generation: 1 })).toThrow('owner_required');
        const task = f.state.tasks[0];
        f.act({ type: 'cancel', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, reason: 'stop' });
        f.act(reconcile);
        expect(f.state.operations[0]).toMatchObject({ status: 'completed', manualResolution: { note: reconcile.note, at: 1000 } });
        expect(f.state.tasks[0].cleanup).toBe('done');
        f.act({ type: 'archive' });
        expect(f.state.archivedAt).toBe(1000);
    });

    it('blocks rebinding a bot while old cleanup is unresolved', () => {
        const f = fixture(); f.act({ type: 'delegate', goal: 'g', acceptance: ['a'] });
        const op = f.state.operations[0]; f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: op.id, claimId: f.state.operations[0].claimId!, machineId: 'machine', sessionId: 'old-session' });
        const task = f.state.tasks[0];
        f.act({ type: 'cancel', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, reason: 'stop' });
        expect(() => f.act({ type: 'join', botId: task.assigneeBotId, sessionId: 'new-session', name: 'new' })).toThrow('bot_has_unresolved_operations');
        // Merely refreshing the same binding remains idempotent.
        const generation = f.state.bots[0].generation;
        f.act({ type: 'join', botId: task.assigneeBotId, sessionId: 'old-session', name: 'old' });
        expect(f.state.bots[0].generation).toBe(generation);
    });
    it('rejects an old-session delivery acknowledgement after rebinding', () => {
        const f = fixture(); f.act({ type: 'join', name: 'worker', sessionId: 'old' }); const bot = f.state.bots[0];
        f.act({ type: 'delegate', goal: 'g', acceptance: ['a'], assigneeBotId: bot.id });
        const message = f.state.messages[0];
        f.act({ type: 'join', botId: bot.id, name: 'worker', sessionId: 'new' });
        expect(() => f.act({ type: 'message-delivered', messageId: message.id, recipientBotId: bot.id, generation: 1, sessionId: 'old' })).toThrow('stale_delivery');
        expect(f.state.messages[0].deliveredAt).toBeNull();
        f.act({ type: 'message-delivered', messageId: message.id, recipientBotId: bot.id, generation: 2, sessionId: 'new' });
        expect(f.state.messages[0].deliveredAt).toBe(1000);
    });

});

describe('first team launch and member configuration', () => {
    it('starts a managed lead with a durable goal and rejects a second launch', () => {
        const f = fixture();
        const launch = { goal: 'Ship the requested feature', directory: '/repo', assistant: 'codex' as const, model: 'gpt-5' };
        f.act({ type: 'start', launch });
        expect(f.state.bots[0]).toMatchObject({ root: true, managed: true, directory: '/repo', model: 'gpt-5' });
        expect(f.state.tasks[0]).toMatchObject({ goal: launch.goal, ownerBotId: null, status: 'queued' });
        expect(f.state.operations[0]).toMatchObject({ teamLaunchVersion: 1, model: 'gpt-5', type: 'spawn' });
        expect(() => f.act({ type: 'start', launch })).toThrow('team_already_started');
        expect(() => f.act({ type: 'claim-operation', operationId: f.state.operations[0].id, machineId: 'machine' })).toThrow('team_launch_upgrade_required');
    });
    it('inherits defaults for new members, clears cross-agent model, and freezes existing operations', () => {
        const f = fixture();
        f.act({ type: 'start', launch: { goal: 'g', directory: '/repo', assistant: 'codex', model: 'gpt-5' } });
        f.act({ type: 'delegate', goal: 'child', acceptance: ['a'] });
        expect(f.state.bots[1]).toMatchObject({ assistant: 'codex', model: 'gpt-5', directory: '/repo' });
        f.act({ type: 'delegate', goal: 'other', acceptance: ['a'], assistant: 'claude' });
        expect(f.state.bots[2].model).toBeUndefined();
        f.act({ type: 'set-defaults', defaults: { assistant: 'pi-acp', model: 'provider/model', maxParallel: 2 } });
        expect(f.state.operations[1]).toMatchObject({ assistant: 'codex', model: 'gpt-5' });
    });
    it('counts claimed members but excludes the lead and leaves capacity-blocked work unchanged', () => {
        const f = fixture();
        f.act({ type: 'start', launch: { goal: 'g', directory: '/repo', assistant: 'codex' } });
        f.act({ type: 'set-defaults', defaults: { maxParallel: 1 } });
        for (const goal of ['a', 'b']) f.act({ type: 'delegate', goal, acceptance: ['a'] });
        const claim = (operationId: string) => f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId, machineId: 'machine' });
        claim(f.state.operations[0].id); claim(f.state.operations[1].id);
        expect(f.state.messages.some(m => m.source === 'system' && m.body.includes('queued for a member slot'))).toBe(true);
        const occupied = f.state.operations[1];
        f.act({ type: 'fail-operation', operationId: occupied.id, machineId: 'machine', claimId: occupied.claimId!, error: 'message delivery failed after spawn' });
        const before = structuredClone(f.state);
        expect(() => claim(f.state.operations[2].id)).toThrow('team_parallel_limit');
        expect(f.state).toEqual(before);
        f.act({ type: 'set-defaults', defaults: { maxParallel: 2 } });
        claim(f.state.operations[2].id);
        expect(f.state.operations[2].status).toBe('claimed');
    });
});


describe('leaf task work slots', () => {
    function startTask(f: ReturnType<typeof fixture>, taskId: string, directory?: string) {
        const operation = f.state.operations.find(op => op.taskId === taskId && op.type === 'spawn')!;
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: operation.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: operation.id, machineId: 'machine', claimId: f.state.operations.find(op => op.id === operation.id)!.claimId!, sessionId: `session-${taskId}`, ...(directory ? { workingDirectory: directory } : {}) });
    }
    it('lets three parents delegate three children at the full limit, then counts parents again after acceptance', () => {
        const f = fixture();
        f.act({ type: 'set-defaults', defaults: { maxParallel: 3 } });
        const parents = Array.from({ length: 3 }, (_, i) => {
            const result = f.act({ type: 'delegate', goal: `parent-${i}`, acceptance: ['done'] });
            startTask(f, result.taskId!);
            return f.state.tasks.find(task => task.id === result.taskId)!;
        });
        expect(occupiedTeamWorkSlots(f.state).size).toBe(3);
        const children = parents.map(parent => {
            const result = f.act({ type: 'delegate', parentTaskId: parent.id, goal: 'child', acceptance: ['done'] }, { kind: 'agent', botId: parent.assigneeBotId, generation: 1 });
            startTask(f, result.taskId!);
            return f.state.tasks.find(task => task.id === result.taskId)!;
        });
        expect([...occupiedTeamWorkSlots(f.state)].sort()).toEqual(children.map(task => task.assigneeBotId).sort());
        for (const child of children) {
            f.act({ type: 'submit', taskId: child.id, attemptId: child.currentAttemptId, goalVersion: 1, result: 'done' });
            f.act({ type: 'accept', taskId: child.id, attemptId: child.currentAttemptId, goalVersion: 1 });
        }
        expect([...occupiedTeamWorkSlots(f.state)].sort()).toEqual(parents.map(task => task.assigneeBotId).sort());
        expect(f.state.tasks.filter(task => children.some(child => child.id === task.id)).every(task => task.cleanup === 'pending')).toBe(true);
    });
    it('supports deep delegation at limit one without releasing uncertain effects', () => {
        const f = fixture();
        f.act({ type: 'set-defaults', defaults: { maxParallel: 1 } });
        let result = f.act({ type: 'delegate', goal: 'parent', acceptance: ['done'] });
        startTask(f, result.taskId!);
        for (let depth = 0; depth < 6; depth++) {
            const parent = f.state.tasks.find(task => task.id === result.taskId)!;
            result = f.act({ type: 'delegate', parentTaskId: parent.id, goal: 'deeper', acceptance: ['done'] }, { kind: 'agent', botId: parent.assigneeBotId, generation: 1 });
            startTask(f, result.taskId!);
            expect(occupiedTeamWorkSlots(f.state).size).toBe(1);
        }
        const leaf = f.state.tasks.find(task => task.id === result.taskId)!;
        const deeper = f.act({ type: 'delegate', parentTaskId: leaf.id, goal: 'uncertain', acceptance: ['done'] }, { kind: 'agent', botId: leaf.assigneeBotId, generation: 1 });
        const operation = f.state.operations.find(op => op.taskId === deeper.taskId)!;
        f.act({ type: 'claim-operation', operationId: operation.id, teamLaunchVersion: 1, machineId: 'machine' });
        f.act({ type: 'fail-operation', operationId: operation.id, claimId: f.state.operations.find(op => op.id === operation.id)!.claimId!, machineId: 'machine', error: 'unknown wrapper outcome', unknown: true });
        const other = f.act({ type: 'delegate', goal: 'other', acceptance: ['done'] });
        expect(() => startTask(f, other.taskId!)).toThrow('team_parallel_limit');
        expect(occupiedTeamWorkSlots(f.state).size).toBe(1);
    });
    it('B-984: a failed launch stops reserving a slot once its task is cancelled or handed off; unknown ones still do', () => {
        const f = fixture();
        f.act({ type: 'set-defaults', defaults: { maxParallel: 2 } });
        const failLaunch = (taskId: string, unknown = false) => {
            const operation = f.state.operations.find(op => op.taskId === taskId && op.type === 'spawn' && op.status === 'pending')!;
            f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: operation.id, machineId: 'machine' });
            f.act({ type: 'fail-operation', operationId: operation.id, machineId: 'machine', claimId: f.state.operations.find(op => op.id === operation.id)!.claimId!, error: 'Command failed: git -C /repo worktree add', ...(unknown ? { unknown: true } : {}) });
        };
        const task = (taskId: string) => f.state.tasks.find(t => t.id === taskId)!;
        const cancel = (taskId: string) => f.act({ type: 'cancel', taskId, attemptId: task(taskId).currentAttemptId, goalVersion: 1, reason: 'stuck' });
        // Still queued: the computer relaunches it, so the slot stays reserved.
        const a = f.act({ type: 'delegate', goal: 'a', acceptance: ['done'] }).taskId!;
        const b = f.act({ type: 'delegate', goal: 'b', acceptance: ['done'] }).taskId!;
        failLaunch(a); failLaunch(b);
        expect(occupiedTeamWorkSlots(f.state).size).toBe(2);
        const c = f.act({ type: 'delegate', goal: 'c', acceptance: ['done'] }).taskId!;
        expect(() => startTask(f, c)).toThrow('team_parallel_limit');
        // Cancelled: nothing runs and nothing ever will — the slot is free (production: 9 of 16 slots held this way).
        cancel(a);
        expect(occupiedTeamWorkSlots(f.state).size).toBe(1);
        startTask(f, c);
        expect(task(c).status).toBe('running');
        // Handed off: the superseded attempt's failed launch no longer counts; the new assignee does.
        const helper = f.act({ type: 'delegate', goal: 'helper', acceptance: ['done'] }).taskId!;
        cancel(helper);
        const helperBot = task(helper).assigneeBotId;
        f.act({ type: 'handoff', taskId: b, attemptId: task(b).currentAttemptId, goalVersion: 1, assigneeBotId: helperBot });
        expect([...occupiedTeamWorkSlots(f.state, true)].sort()).toEqual([task(c).assigneeBotId, helperBot].sort());
        // Unknown outcome of a cancelled task may still be a live process: keep reserving.
        cancel(b); cancel(c);
        const d = f.act({ type: 'delegate', goal: 'd', acceptance: ['done'] }).taskId!;
        failLaunch(d, true);
        cancel(d);
        expect([...occupiedTeamWorkSlots(f.state)]).toEqual([task(d).assigneeBotId]);
    });
    it('releases accepted work slots while safely preserving unmerged resources', () => {
        const f = fixture();
        f.act({ type: 'set-defaults', defaults: { maxParallel: 1 } });
        const first = f.act({ type: 'delegate', goal: 'first', acceptance: ['done'] });
        startTask(f, first.taskId!);
        const task = f.state.tasks.find(task => task.id === first.taskId)!;
        f.act({ type: 'submit', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1, result: 'done' });
        f.act({ type: 'accept', taskId: task.id, attemptId: task.currentAttemptId, goalVersion: 1 });
        const stop = f.state.operations.find(op => op.type === 'stop')!;
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        f.act({ type: 'fail-operation', operationId: stop.id, machineId: 'machine', claimId: f.state.operations.find(op => op.id === stop.id)!.claimId!, error: 'Unmerged work retained' });
        expect(occupiedTeamWorkSlots(f.state).size).toBe(0);
        const second = f.act({ type: 'delegate', goal: 'second', acceptance: ['done'] });
        startTask(f, second.taskId!);
        expect(f.state.bots.find(bot => bot.id === task.assigneeBotId)?.sessionId).toBeTruthy();
        expect(f.state.tasks.find(candidate => candidate.id === task.id)?.cleanup).toBe('failed');
    });
    it('inherits the actual parent worktree without rewriting the original spawn base', () => {
        const f = fixture();
        const result = f.act({ type: 'start', launch: { goal: 'goal', assistant: 'codex', directory: '/source' } });
        startTask(f, result.taskId!, '/isolated/lead');
        const lead = f.state.bots[0];
        f.act({ type: 'delegate', goal: 'child', acceptance: ['done'], parentTaskId: result.taskId }, { kind: 'agent', botId: lead.id, generation: 1 });
        expect(f.state.bots[0].directory).toBe('/isolated/lead');
        expect(f.state.operations[0].directory).toBe('/source');
        expect(f.state.operations[1].directory).toBe('/isolated/lead');
    });
});

describe('B-692 member lifecycle', () => {
    const launch = (f: ReturnType<typeof fixture>, taskId: string, sessionId: string) => {
        const op = f.state.operations.filter(o => o.taskId === taskId && o.type === 'spawn').pop()!;
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId: f.state.operations.find(o => o.id === op.id)!.claimId!, sessionId, workingDirectory: `/home/.happy/teams/worktrees/${op.id}` }); // as the daemon reports it
    };
    const finish = (f: ReturnType<typeof fixture>, taskId: string) => {
        const t = f.state.tasks.find(t => t.id === taskId)!;
        f.act({ type: 'cancel', taskId, attemptId: t.currentAttemptId, goalVersion: t.goalVersion, reason: 'done here' });
        return f.state.operations.filter(o => o.type === 'stop' && o.taskId === taskId).pop()!;
    };
    const completeStop = (f: ReturnType<typeof fixture>, stopId: string) => {
        f.act({ type: 'claim-operation', operationId: stopId, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: stopId, machineId: 'machine', claimId: f.state.operations.find(o => o.id === stopId)!.claimId! });
    };

    it('queues a delegation to a bot whose cleanup is still running instead of answering 409', () => {
        const f = fixture();
        const first = f.act({ type: 'delegate', goal: 'one', acceptance: ['a'], botName: 'Dev-B2' });
        launch(f, first.taskId!, 'old-session');
        const stop = finish(f, first.taskId!);
        const bot = f.state.bots[0];
        expect(bot.sessionId).toBe('old-session');
        const second = f.act({ type: 'delegate', goal: 'two', acceptance: ['a'], assigneeBotId: bot.id });
        const queued = f.state.tasks.find(t => t.id === second.taskId)!;
        expect(queued.status).toBe('queued');
        expect(f.state.messages.some(m => m.taskId === queued.id)).toBe(false); // never sent to the stopping session
        const spawn = f.state.operations.find(o => o.taskId === queued.id && o.type === 'spawn')!;
        expect(spawn.sessionId).toBeNull();
        expect(() => f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: spawn.id, machineId: 'machine' })).toThrow('bot_cleanup_pending');
        completeStop(f, stop.id);
        expect(f.state.bots[0].sessionId).toBeNull(); // released although the generation moved on
        launch(f, queued.id, 'new-session');
        expect(f.state.bots[0]).toMatchObject({ id: bot.id, sessionId: 'new-session', generation: bot.generation + 1 });
        expect(f.state.tasks.find(t => t.id === queued.id)?.status).toBe('running');
    });
    it('a retained cleanup that the owner reconciles releases the queued launch too', () => {
        const f = fixture();
        const first = f.act({ type: 'delegate', goal: 'one', acceptance: ['a'] });
        launch(f, first.taskId!, 'old-session');
        const stop = finish(f, first.taskId!);
        // B-775: queued while the cleanup was still running; the cleanup then fails (old CLI: no sessionStopped).
        const second = f.act({ type: 'delegate', goal: 'two', acceptance: ['a'], assigneeBotId: f.state.bots[0].id });
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        const claimId = f.state.operations.find(o => o.id === stop.id)!.claimId!;
        f.act({ type: 'fail-operation', operationId: stop.id, machineId: 'machine', claimId, error: 'Unmerged work retained' });
        f.act({ type: 'reconcile-operation', operationId: stop.id, claimId, note: 'pushed by hand' });
        expect(f.state.bots[0].sessionId).toBeNull();
        launch(f, second.taskId!, 'new-session');
        expect(f.state.bots[0].sessionId).toBe('new-session');
    });
    it('reuses a stopped member of the same shape instead of adding one-shot bots', () => {
        const f = fixture();
        const first = f.act({ type: 'delegate', goal: 'one', acceptance: ['a'], botName: 'Dev-B2', directory: '/repo' });
        launch(f, first.taskId!, 's1');
        completeStop(f, finish(f, first.taskId!).id);
        const reuse = f.act({ type: 'delegate', goal: 'two', acceptance: ['a'], botName: 'Dev-C2', directory: '/repo' });
        expect(f.state.bots).toHaveLength(1);
        expect(f.state.bots[0]).toMatchObject({ name: 'Dev-C2', previousNames: ['Dev-B2'], generation: 2, sessionId: null });
        expect(f.state.tasks.find(t => t.id === reuse.taskId)?.assigneeBotId).toBe(f.state.bots[0].id);
        // a different agent or folder is a different member
        f.act({ type: 'delegate', goal: 'three', acceptance: ['a'], assistant: 'codex', directory: '/repo' });
        f.act({ type: 'delegate', goal: 'four', acceptance: ['a'], directory: '/other' });
        expect(f.state.bots).toHaveLength(3);
    });
    it('counts only members toward the limit and reports activity in the view', () => {
        const f = fixture();
        for (let i = 0; i < 31; i++) {
            const d = f.act({ type: 'delegate', goal: `g${i}`, acceptance: ['a'], directory: `/repo/${i}` });
            const t = f.state.tasks.find(t => t.id === d.taskId)!;
            f.act({ type: 'cancel', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1, reason: 'unused' });
        }
        for (let i = 0; i < 32; i++) f.act({ type: 'delegate', goal: `live${i}`, acceptance: ['a'], directory: `/live/${i}` });
        expect(() => f.act({ type: 'delegate', goal: 'one more', acceptance: ['a'], directory: '/live/x' })).toThrow('team_bot_limit');
        const view = teamView(f.state, owner);
        expect(view.memberCounts).toEqual({ active: 32, stopping: 0, idle: 0, inactive: 31 });
        // a bot that still holds a session is never picked for reuse (it would be messaged, not relaunched)
        expect(f.state.bots.filter(b => b.sessionId)).toHaveLength(0);
        expect(view.bots.filter(b => b.activity === 'inactive')).toHaveLength(31);
        // derived fields are response-only
        expect('memberCounts' in f.state).toBe(false);
        expect(f.state.bots.some(b => 'activity' in b)).toBe(false);
    });
});

describe('B-730 one live team per session', () => {
    const team = (id: string, bots: { id: string; sessionId: string | null; root?: boolean }[], archivedAt?: number): TeamState =>
        ({ ...empty(), id, name: `T-${id}`, ...(archivedAt ? { archivedAt } : {}), bots: bots.map(b => ({ name: b.id, generation: 1, root: b.root ?? false, managed: !b.root, assistant: 'claude' as const, directory: null, ...b })) });
    it('finds a lead or member binding in another live team, never the target or an archived team', () => {
        const teams = [team('archived', [{ id: 'x', sessionId: 's' }], 5), team('target', [{ id: 'y', sessionId: 's' }]), team('home', [{ id: 'lead', sessionId: 's', root: true }])];
        expect(otherTeamBinding(teams, 's', 'target')).toEqual({ teamId: 'home', teamName: 'T-home', botId: 'lead', root: true });
        expect(otherTeamBinding(teams.slice(0, 2), 's', 'target')).toBeNull();
        expect(otherTeamBinding([team('home', [{ id: 'm', sessionId: 's' }])], 's')).toMatchObject({ botId: 'm', root: false });
        expect(otherTeamBinding([team('home', [{ id: 'm', sessionId: 'other' }])], 's')).toBeNull();
    });
    it('a transfer releases only that session, revokes its generation and records the destination', () => {
        const before = team('home', [{ id: 'lead', sessionId: 's', root: true }, { id: 'm', sessionId: 'kept' }]);
        const after = transferSessionOut(before, 's', 'next', 42);
        expect(after.bots[0]).toMatchObject({ sessionId: null, generation: 2, previousSessionIds: ['s'], transferredTo: { teamId: 'next', sessionId: 's', at: 42 } });
        expect(after.bots[1]).toEqual(before.bots[1]);
        expect(after.version).toBe(before.version + 1);
        expect(before.bots[0].sessionId).toBe('s');
    });
});

describe('B-775 a failed member cleanup never strands the member', () => {
    const lead = (f: ReturnType<typeof fixture>) => {
        f.act({ type: 'join', name: 'Lead', sessionId: 'lead-session' });
        const bot = f.state.bots.find(b => b.root)!;
        return { kind: 'agent' as const, botId: bot.id, generation: bot.generation };
    };
    const opById = (f: ReturnType<typeof fixture>, id: string) => f.state.operations.find(o => o.id === id)!;
    const launch = (f: ReturnType<typeof fixture>, taskId: string, sessionId: string) => {
        const op = f.state.operations.filter(o => o.taskId === taskId && o.type === 'spawn').pop()!;
        f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: op.id, machineId: 'machine' });
        f.act({ type: 'complete-operation', operationId: op.id, machineId: 'machine', claimId: opById(f, op.id).claimId!, sessionId, workingDirectory: `/home/.happy/teams/worktrees/${op.id}` });
    };
    /** Lead delegates to Worker, it submits, the lead accepts → cleanup stop for Worker's session. */
    const acceptedWork = (f: ReturnType<typeof fixture>, actor: TeamActor) => {
        const first = f.act({ type: 'delegate', goal: 'one', acceptance: ['a'], botName: 'Worker' }, actor);
        launch(f, first.taskId!, 'worker-1');
        const t = f.state.tasks.find(t => t.id === first.taskId)!;
        f.act({ type: 'submit', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1, result: 'ok' });
        f.act({ type: 'accept', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1 }, actor);
        const stop = f.state.operations.filter(o => o.type === 'stop' && o.taskId === t.id).pop()!;
        f.act({ type: 'claim-operation', operationId: stop.id, machineId: 'machine' });
        return { worker: f.state.bots.find(b => b.name === 'Worker')!, stop: opById(f, stop.id), task: t };
    };
    const failStop = (f: ReturnType<typeof fixture>, stopId: string, error: string, sessionStopped?: boolean) =>
        f.act({ type: 'fail-operation', operationId: stopId, machineId: 'machine', claimId: opById(f, stopId).claimId!, error, ...(sessionStopped ? { sessionStopped } : {}) });

    it('QA5 O4: a cleanup that stopped the session but kept unmerged work lets the next task launch in a fresh worktree', () => {
        const f = fixture(); const actor = lead(f);
        const { worker, stop } = acceptedWork(f, actor);
        // N1/M1: delegated while the cleanup was still running → queued behind it, generation bumped.
        const next = f.act({ type: 'delegate', goal: 'two', acceptance: ['a'], assigneeBotId: worker.id }, actor);
        failStop(f, stop.id, 'Unmerged work retained on codex/team-x at /wt: 1 commit is not pushed or merged; push or merge, then retry cleanup', true);
        expect(f.state.bots.find(b => b.id === worker.id)?.sessionId).toBeNull();
        expect(opById(f, stop.id)).toMatchObject({ status: 'failed' }); // still the owner's to resolve
        launch(f, next.taskId!, 'worker-2'); // pre-fix: claim threw bot_cleanup_pending forever
        expect(f.state.tasks.find(t => t.id === next.taskId)?.status).toBe('running');
        expect(f.state.bots.find(b => b.id === worker.id)).toMatchObject({ sessionId: 'worker-2', previousSessionIds: ['worker-1'] });
        // A later report of the same retained cleanup (5-min re-check) never unbinds the member's new session.
        failStop(f, stop.id, 'Uncommitted work retained at /wt (1 changed file): commit and push it, or discard it, then retry cleanup', true);
        expect(f.state.bots.find(b => b.id === worker.id)?.sessionId).toBe('worker-2');
        const view = teamView(f.state, actor);
        expect(view.cleanupIssues).toEqual([expect.objectContaining({ botId: worker.id, operationId: stop.id, holdsSession: false, waitingTaskIds: [], hint: CLEANUP_RETAINED_HINT })]);
    });

    it('a failed cleanup that still holds the session is refused up front, visible, and never stacks a second stop', () => {
        const f = fixture(); const actor = lead(f);
        const { worker, stop, task } = acceptedWork(f, actor);
        const queued = f.act({ type: 'delegate', goal: 'queued before the failure', acceptance: ['a'], assigneeBotId: worker.id }, actor);
        failStop(f, stop.id, 'Original worktree ownership is unknown; manual reconciliation required'); // old CLI: no sessionStopped
        const spawn = f.state.operations.find(o => o.type === 'spawn' && o.taskId === queued.taskId)!;
        expect(() => f.act({ type: 'claim-operation', teamLaunchVersion: 1, operationId: spawn.id, machineId: 'machine' })).toThrow('bot_cleanup_pending');
        expect(teamView(f.state, actor).cleanupIssues).toEqual([expect.objectContaining({ botId: worker.id, name: 'Worker', holdsSession: true, waitingTaskIds: [queued.taskId], hint: CLEANUP_HELD_HINT })]);
        // The lead heard about it once, as a system notice on the accepted task.
        const notices = f.state.messages.filter(m => m.taskId === task.id && m.body.startsWith('Cleanup of Worker'));
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ recipientBotId: actor.botId, source: 'system' });
        expect(notices[0].body).toContain(CLEANUP_HELD_HINT);
        failStop(f, stop.id, 'a different reason on retry');
        expect(f.state.messages.filter(m => m.body.startsWith('Cleanup of Worker'))).toHaveLength(1);
        // Cancelling the stranded task must not add a stop for a session that is not its own (N1: gen 2/3 stops).
        const q = f.state.tasks.find(t => t.id === queued.taskId)!;
        const stops = f.state.operations.filter(o => o.type === 'stop').length;
        f.act({ type: 'cancel', taskId: q.id, attemptId: q.currentAttemptId, goalVersion: 1, reason: 'reassign' }, actor);
        expect(f.state.operations.filter(o => o.type === 'stop')).toHaveLength(stops);
        expect(f.state.tasks.find(t => t.id === q.id)?.cleanup).toBe('none');
        // New work for the member is refused with the reason instead of waiting for ever.
        let refusal: unknown;
        try { f.act({ type: 'delegate', goal: 'three', acceptance: ['a'], assigneeBotId: worker.id }, actor); } catch (error) { refusal = error; }
        expect(refusal).toBeInstanceOf(TeamError);
        expect(refusal).toMatchObject({ code: 'bot_cleanup_failed', status: 409, details: { botId: worker.id, botName: 'Worker', operationId: stop.id, cleanupError: 'a different reason on retry', hint: CLEANUP_HELD_HINT } });
        const other = f.act({ type: 'delegate', goal: 'four', acceptance: ['a'], botName: 'Other' }, actor);
        launch(f, other.taskId!, 'other-1');
        const o = f.state.tasks.find(t => t.id === other.taskId)!;
        f.act({ type: 'submit', taskId: o.id, attemptId: o.currentAttemptId, goalVersion: 1, result: 'r' }, { kind: 'owner' });
        expect(() => f.act({ type: 'handoff', taskId: o.id, attemptId: o.currentAttemptId, goalVersion: 1, assigneeBotId: worker.id }, actor)).toThrow('bot_cleanup_failed');
        // The owner resolves it → the member takes work again.
        f.act({ type: 'reconcile-operation', operationId: stop.id, claimId: opById(f, stop.id).claimId!, note: 'pushed by hand' });
        expect(teamView(f.state, actor).cleanupIssues).toEqual([]);
        const again = f.act({ type: 'delegate', goal: 'five', acceptance: ['a'], assigneeBotId: worker.id }, actor);
        launch(f, again.taskId!, 'worker-3');
        expect(f.state.tasks.find(t => t.id === again.taskId)?.status).toBe('running');
    });

    it('a cleanup still in flight keeps queueing (B-692) and sessionStopped never unbinds another session', () => {
        const f = fixture(); const actor = lead(f);
        const { worker, stop } = acceptedWork(f, actor);
        const queued = f.act({ type: 'delegate', goal: 'two', acceptance: ['a'], assigneeBotId: worker.id }, actor);
        expect(f.state.tasks.find(t => t.id === queued.taskId)?.status).toBe('queued');
        expect(teamView(f.state, actor).cleanupIssues).toEqual([]);
        const leadBot = f.state.bots.find(b => b.root)!;
        expect(leadBot.sessionId).toBe('lead-session');
        failStop(f, stop.id, 'Uncommitted work retained', true);
        expect(f.state.bots.find(b => b.root)?.sessionId).toBe('lead-session');
    });
});

describe('B-850d member accounts', () => {
    const orgA = { id: 'org-a', label: 'Org A' };
    const orgB = { id: 'org-b' };

    it('start: the lead and the team default take the launch account; its spawn op carries it', () => {
        const f = fixture();
        f.act({ type: 'start', launch: { goal: 'g', directory: '/repo', assistant: 'claude', agentProfile: orgA } });
        expect(f.state.bots[0].agentProfile).toEqual(orgA);
        expect(f.state.defaults?.agentProfile).toEqual(orgA);
        expect(f.state.operations[0].agentProfile).toEqual(orgA);
    });

    it('delegate: explicit > team default (same agent only); null = machine login; none = no field', () => {
        const f = fixture();
        f.act({ type: 'set-defaults', defaults: { assistant: 'claude', agentProfile: orgA } });
        f.act({ type: 'delegate', goal: 'a', acceptance: ['x'], botName: 'A' });
        f.act({ type: 'delegate', goal: 'b', acceptance: ['x'], botName: 'B', agentProfile: orgB });
        f.act({ type: 'delegate', goal: 'c', acceptance: ['x'], botName: 'C', agentProfile: null });
        f.act({ type: 'delegate', goal: 'd', acceptance: ['x'], botName: 'D', assistant: 'codex' });
        expect(f.state.operations.map(o => o.agentProfile)).toEqual([orgA, orgB, null, undefined]);
        expect('agentProfile' in f.state.operations[3]).toBe(false);
        expect(f.state.bots.map(b => [b.name, b.agentProfile])).toEqual([['A', orgA], ['B', orgB], ['C', null], ['D', undefined]]);
    });

    it('set-bot-account (owner only) changes the next spawn; absent clears it', () => {
        const f = fixture();
        f.act({ type: 'delegate', goal: 'a', acceptance: ['x'], botName: 'A' });
        const bot = f.state.bots[0];
        expect(() => f.act({ type: 'set-bot-account', botId: bot.id, agentProfile: orgB }, { kind: 'agent', botId: bot.id, generation: 1 })).toThrow('owner_required');
        expect(() => f.act({ type: 'set-bot-account', botId: 'nope', agentProfile: orgB })).toThrow('bot_not_found');
        f.act({ type: 'set-bot-account', botId: bot.id, agentProfile: orgB });
        expect(f.state.bots[0].agentProfile).toEqual(orgB);
        f.act({ type: 'set-bot-account', botId: bot.id });
        expect('agentProfile' in f.state.bots[0]).toBe(false);
    });

    it('B-850d2 adoptLeadAccount: a following Lead takes the team default on the bot and its unclaimed spawn; never over its own', async () => {
        const { adoptLeadAccount } = await import('./reducer');
        const started = (launch: Partial<Extract<TeamAction, { type: 'start' }>['launch']> = {}) => {
            const f = fixture();
            f.act({ type: 'start', launch: { goal: 'g', directory: '/repo', assistant: 'claude', ...launch } });
            return f.state;
        };
        const following = started();
        const adopted = adoptLeadAccount({ ...following, defaults: { ...following.defaults, agentProfile: orgA } })!;
        expect(adopted.bots[0].agentProfile).toEqual(orgA);
        expect(adopted.operations[0].agentProfile).toEqual(orgA);
        expect(adopted.version).toBe(following.version + 1);
        // The project's「本机登录」(null) is a choice too.
        expect(adoptLeadAccount({ ...following, defaults: { ...following.defaults, agentProfile: null } })!.operations[0].agentProfile).toBeNull();
        // No project account → machine default (nothing to adopt).
        expect(adoptLeadAccount(following)).toBeNull();
        // The Lead's own choice wins, including an explicit machine login.
        for (const own of [orgB, null]) {
            const s = started({ agentProfile: own });
            expect(adoptLeadAccount({ ...s, defaults: { ...s.defaults, agentProfile: orgA } })).toBeNull();
        }
        // A default for another agent does not apply.
        expect(adoptLeadAccount({ ...following, defaults: { assistant: 'codex', agentProfile: orgA } })).toBeNull();
        // A spawn already claimed is left alone (the bot still records the account for its next spawn).
        const claimed = { ...following, defaults: { ...following.defaults, agentProfile: orgA }, operations: following.operations.map(o => ({ ...o, status: 'claimed' as const, claimId: 'c' })) };
        const late = adoptLeadAccount(claimed)!;
        expect(late.bots[0].agentProfile).toEqual(orgA);
        expect('agentProfile' in late.operations[0]).toBe(false);
    });

    it('a stopped member is reused only for the same account', async () => {
        const { sameTeamAccount, delegateAccount } = await import('./reducer');
        expect(sameTeamAccount(undefined, undefined)).toBe(true);
        expect(sameTeamAccount(null, undefined)).toBe(false);
        expect(sameTeamAccount(null, null)).toBe(true);
        expect(sameTeamAccount({ id: 'a', label: 'x' }, { id: 'a' })).toBe(true);
        expect(sameTeamAccount({ id: 'a' }, { id: 'b' })).toBe(false);
        expect(delegateAccount(undefined, 'codex', { assistant: 'claude', agentProfile: orgA })).toBeUndefined();
        expect(delegateAccount(undefined, 'claude', { agentProfile: orgA })).toEqual(orgA);
        expect(delegateAccount(null, 'claude', { agentProfile: orgA })).toBeNull();
    });

    it('B-902: a member with no account and no team default for its agent takes the project\'s for that agent', async () => {
        const { delegateAccount } = await import('./reducer');
        const project = [{ agent: 'claude', machineId: 'm1', id: 'corp', label: 'Corp' }, { agent: 'codex', machineId: 'm1', id: 'corp-cx', label: 'Corp' }];
        // Codex member of a Claude team: the team default is Claude-only → the project's Codex account.
        expect(delegateAccount(undefined, 'codex', { assistant: 'claude', agentProfile: orgA }, project)).toEqual({ id: 'corp-cx', label: 'Corp' });
        // The team default for the same agent still wins; an explicit choice (incl. machine login) wins over both.
        expect(delegateAccount(undefined, 'claude', { assistant: 'claude', agentProfile: orgA }, project)).toEqual(orgA);
        expect(delegateAccount(null, 'codex', { assistant: 'claude', agentProfile: orgA }, project)).toBeNull();
        // Project says machine login; no entry for the agent → undefined (the daemon's machine default).
        expect(delegateAccount(undefined, 'codex', undefined, [{ agent: 'codex', machineId: 'm1', id: null }])).toBeNull();
        expect(delegateAccount(undefined, 'pi-acp', undefined, project)).toBeUndefined();
        expect(delegateAccount(undefined, 'codex', undefined, null)).toBeUndefined();
    });
});
