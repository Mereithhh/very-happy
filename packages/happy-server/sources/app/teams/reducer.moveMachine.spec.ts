import { describe, it, expect } from 'vitest';
import { teamRestoreOutcomes, type TeamAction, type TeamState } from '@slopus/happy-wire';
import { reduceTeam, TeamError, type TeamActor } from './reducer';
import { teamPollOperations } from './poll';

/**
 * B-1006 (C-154): 「机器挂了之后没办法把团队让另一台机器直接启动」. A team was pinned to the computer it was
 * created on (`machineId`): the daemon of any other computer never lists it, `claim-operation` answers
 * `machine_mismatch`, and no action could change it. `move-machine` moves it: open work relaunches on the
 * new computer in fresh sessions, the old computer's sessions are fenced off (generation), and nothing the
 * old computer was asked to do blocks the team any more.
 */
const owner: TeamActor = { kind: 'owner' };
const empty = (): TeamState => ({ id: 'team', name: 'Team', machineId: 'A', version: 0, bots: [], tasks: [], messages: [], operations: [], createdAt: 1 });

function fixture() {
    let state = empty(); let next = 0; const now = 1000;
    const act = (action: TeamAction, actor: TeamActor = owner) => { const r = reduceTeam(state, actor, action, { now, id: () => `id-${++next}` }); state = r.team; return r; };
    const claimId = (opId: string) => state.operations.find(o => o.id === opId)!.claimId!;
    const launch = (opId: string, sessionId: string, machineId = 'A', workingDirectory = `/Users/me/.happy/teams/worktrees/${opId}`) => {
        act({ type: 'claim-operation', operationId: opId, machineId, teamLaunchVersion: 1 });
        act({ type: 'complete-operation', operationId: opId, machineId, claimId: claimId(opId), sessionId, workingDirectory });
    };
    return { act, launch, claimId, get state() { return state; } };
}

/** Lead + a running, a submitted and a queued member on computer A; a schedule. */
function liveTeam() {
    const f = fixture();
    f.act({ type: 'start', launch: { goal: 'Ship it', directory: '/Users/me/post-train', assistant: 'claude', agentProfile: { id: 'acct-a' } } });
    const lead = f.state.bots[0];
    f.launch(f.state.operations[0].id, 'lead-1');
    const asBot = (botId: string): TeamActor => ({ kind: 'agent', botId, generation: f.state.bots.find(b => b.id === botId)!.generation });
    const delegate = (name: string) => f.act({ type: 'delegate', goal: name, acceptance: ['a'], botName: name }, asBot(lead.id)).taskId!;
    const running = delegate('running');
    f.launch(f.state.operations.find(o => o.taskId === running)!.id, 's-running');
    const submitted = delegate('submitted');
    f.launch(f.state.operations.find(o => o.taskId === submitted)!.id, 's-submitted');
    const st = f.state.tasks.find(t => t.id === submitted)!;
    f.act({ type: 'submit', taskId: st.id, attemptId: st.currentAttemptId, goalVersion: 1, result: 'done' }, asBot(st.assigneeBotId));
    const queued = delegate('queued');
    f.act({ type: 'schedule-create', name: 'tick', botId: lead.id, body: 'status?', runAt: 5000, intervalMs: 60_000 }, asBot(lead.id));
    return { f, lead, asBot, running, submitted, queued };
}

describe('B-1006 before the fix: a team cannot run on another computer', () => {
    it('computer B cannot claim the team\'s launches', () => {
        const { f, queued } = liveTeam();
        const op = f.state.operations.find(o => o.taskId === queued && o.status === 'pending')!;
        expect(() => f.act({ type: 'claim-operation', operationId: op.id, machineId: 'B', teamLaunchVersion: 1 })).toThrow(expect.objectContaining({ code: 'machine_mismatch' }));
    });
});

describe('B-1006 move-machine', () => {
    it('moves the team, relaunches every member with open work on B in a fresh session, and B can run them', () => {
        const { f, lead, running, submitted, queued } = liveTeam();
        const before = new Map(f.state.bots.map(b => [b.id, b.generation]));
        const r = f.act({ type: 'move-machine', machineId: 'B', directory: '/home/me/post-train' });
        const s = f.state;
        expect(s.machineId).toBe('B');
        expect(s.machineMoves).toEqual([{ from: 'A', to: 'B', at: 1000, relaunched: 4 }]);
        expect(s.schedules!.every(x => x.machineId === 'B')).toBe(true);
        // Every bound session is released (kept in history) and fenced: the old computer's tokens are stale.
        for (const bot of s.bots) {
            expect(bot.sessionId).toBeNull();
            expect(bot.generation).toBe(before.get(bot.id)! + 1);
            expect(bot.agentProfile).toBeUndefined();
        }
        expect(s.bots.find(b => b.id === lead.id)!.previousSessionIds).toContain('lead-1');
        // Nothing pending is left for computer A.
        expect(s.operations.filter(o => o.machineId === 'A' && o.status !== 'completed')).toEqual([]);
        const launches = s.operations.filter(o => o.machineMove);
        expect(launches).toHaveLength(4);
        for (const op of launches) {
            expect(op).toMatchObject({ machineId: 'B', type: 'spawn', status: 'pending', directory: '/home/me/post-train', sessionId: null });
            expect(op.agentProfile).toBeUndefined();
            expect(op.resumeSessionId).toBeUndefined();
            expect(op.prompt).toContain('team moved to this computer');
        }
        expect(r.operationId).toBe(launches.find(o => o.botId === lead.id)!.id);
        // Running/queued tasks get a new attempt; the submitted one keeps its result for review.
        const task = (id: string) => s.tasks.find(t => t.id === id)!;
        expect(task(running).status).toBe('queued');
        expect(task(running).attempts.map(a => a.status)).toEqual(['superseded', 'pending']);
        expect(task(queued).status).toBe('queued');
        expect(task(submitted).status).toBe('submitted');
        expect(task(submitted).attempts.at(-1)!.result).toBe('done');
        // Computer B's daemon lists and runs them; computer A gets nothing.
        expect(teamPollOperations([s], { teamLaunchVersion: 1 }).filter(o => o.status === 'pending')).toHaveLength(4);
        for (const op of launches) f.launch(op.id, `new-${op.botId}`, 'B');
        expect(f.state.bots.every(b => b.sessionId?.startsWith('new-'))).toBe(true);
        expect(f.state.bots.every(b => b.machineMovedAt === undefined)).toBe(true);
        expect(f.state.tasks.find(t => t.id === running)!.status).toBe('running');
        // The submitted member is bound for its review, not stopped.
        expect(f.state.tasks.find(t => t.id === submitted)!.status).toBe('submitted');
        expect(f.state.operations.filter(o => o.type === 'stop' && o.status === 'pending')).toEqual([]);
    });

    it('fences the old computer: its sessions and daemon can no longer act on the team', () => {
        const { f, asBot, running } = liveTeam();
        const runner = f.state.tasks.find(t => t.id === running)!.assigneeBotId;
        const oldMember = asBot(runner);
        const claimed = f.state.operations.find(o => o.status === 'pending')!;
        f.act({ type: 'claim-operation', operationId: claimed.id, machineId: 'A', teamLaunchVersion: 1 });
        const oldClaim = f.claimId(claimed.id);
        f.act({ type: 'move-machine', machineId: 'B' });
        expect(() => f.act({ type: 'message', taskId: running, body: 'still here' }, oldMember)).toThrow(expect.objectContaining({ code: 'stale_agent' }));
        expect(() => f.act({ type: 'complete-operation', operationId: claimed.id, machineId: 'A', claimId: oldClaim, sessionId: 'late' })).toThrow(expect.objectContaining({ code: 'machine_mismatch' }));
        expect(f.state.operations.find(o => o.id === claimed.id)!.manualResolution?.note).toContain('Moved to another computer');
    });

    it('without a directory the repository keeps its path; a member in another repository keeps its own', () => {
        const { f, asBot, lead } = liveTeam();
        f.act({ type: 'delegate', goal: 'docs', acceptance: ['a'], botName: 'docs', directory: '/Users/me/docs' }, asBot(lead.id));
        f.act({ type: 'move-machine', machineId: 'B' });
        const dirs = new Set(f.state.operations.filter(o => o.machineMove).map(o => o.directory));
        expect(dirs).toEqual(new Set(['/Users/me/post-train', '/Users/me/docs']));
        f.act({ type: 'move-machine', machineId: 'C', directory: '~/post-train' });
        const later = f.state.operations.filter(o => o.machineMove && o.machineId === 'C');
        expect(new Set(later.map(o => o.directory))).toEqual(new Set(['~/post-train', '/Users/me/docs']));
    });

    it('a lead joined from an existing session (no repository) is relaunched to close the tasks it delegated', () => {
        const f = fixture();
        f.act({ type: 'join', name: 'Lead', sessionId: 'mine' });
        const lead = f.state.bots[0];
        f.act({ type: 'delegate', goal: 'work', acceptance: ['a'], botName: 'w', directory: '/repo' }, { kind: 'agent', botId: lead.id, generation: lead.generation });
        f.launch(f.state.operations[0].id, 's-w');
        f.act({ type: 'move-machine', machineId: 'B' });
        const leadNow = f.state.bots.find(b => b.id === lead.id)!;
        expect(leadNow).toMatchObject({ managed: true, sessionId: null, previousSessionIds: ['mine'] });
        const leadOp = f.state.operations.find(o => o.machineMove && o.botId === lead.id)!;
        expect(leadOp.directory).toBe('/repo');
        const leadTask = f.state.tasks.find(t => t.id === leadOp.taskId)!;
        expect(leadTask).toMatchObject({ parentTaskId: null, ownerBotId: null, status: 'queued' });
        expect(leadTask.attempts).toHaveLength(1);
        expect(leadTask.attempts[0].generation).toBe(leadNow.generation);
        f.launch(leadOp.id, 'lead-on-b', 'B');
        expect(f.state.tasks.find(t => t.id === leadTask.id)!.status).toBe('running');
    });

    it('an archived team moves without launching; its restore starts members fresh on the new computer', () => {
        const { f } = liveTeam();
        f.act({ type: 'archive' });
        // Computer A died before running the cleanups: restore used to wait for them forever.
        expect(f.state.operations.some(o => o.type === 'stop' && o.status === 'pending')).toBe(true);
        expect(() => f.act({ type: 'restore' })).toThrow(expect.objectContaining({ code: 'restore_cleanup_pending' }));
        f.act({ type: 'move-machine', machineId: 'B' });
        expect(f.state.operations.filter(o => o.machineMove)).toEqual([]);
        f.act({ type: 'restore' });
        const launches = f.state.operations.filter(o => o.restoreVersion === 1);
        expect(launches.length).toBeGreaterThan(0);
        for (const op of launches) {
            expect(op).toMatchObject({ machineId: 'B', directory: '/Users/me/post-train' });
            expect(op.resumeSessionId).toBeUndefined();
            // A member that had a conversation is told it stayed on the old computer; the one never launched had none.
            expect(op.restoreFallback).toMatch(f.state.bots.find(b => b.id === op.botId)!.previousSessionIds?.length ? /^moved/ : /^no-session/);
        }
        expect(launches.filter(o => o.restoreFallback?.startsWith('moved'))).toHaveLength(3);
        expect(teamRestoreOutcomes(f.state)!.filter(o => o.kind === 'moved').map(o => o.botName)).toEqual(['Lead', 'running', 'submitted']);
    });

    it('refuses the same computer, a relative directory, and an agent', () => {
        const { f, asBot, lead } = liveTeam();
        expect(() => f.act({ type: 'move-machine', machineId: 'A' })).toThrow(expect.objectContaining({ code: 'same_machine' }));
        expect(() => f.act({ type: 'move-machine', machineId: 'B', directory: 'post-train' })).toThrow(expect.objectContaining({ code: 'directory_not_absolute' }));
        expect(() => f.act({ type: 'move-machine', machineId: 'B' }, asBot(lead.id))).toThrow(TeamError);
        expect(f.state.machineId).toBe('A');
    });

    it('review: a submitted task returned before its relaunched member came up binds that member, never stops it', () => {
        const { f, lead, asBot, submitted } = liveTeam();
        f.act({ type: 'move-machine', machineId: 'B' });
        const leadOp = f.state.operations.find(o => o.machineMove && o.botId === lead.id)!;
        f.launch(leadOp.id, 'lead-b', 'B');
        const st = f.state.tasks.find(t => t.id === submitted)!;
        f.act({ type: 'return', taskId: st.id, attemptId: st.currentAttemptId, goalVersion: 1, reason: 'more' }, asBot(lead.id));
        const memberOp = f.state.operations.find(o => o.machineMove && o.botId === st.assigneeBotId)!;
        f.launch(memberOp.id, 'member-b', 'B');
        expect(f.state.bots.find(b => b.id === st.assigneeBotId)!.sessionId).toBe('member-b');
        expect(f.state.operations.filter(o => o.type === 'stop' && o.status === 'pending')).toEqual([]);
        expect(f.state.tasks.find(t => t.id === submitted)!.status).toBe('running');
    });

    it('review: an owner delegate without a directory uses the repository on the new computer', () => {
        const { f } = liveTeam();
        f.act({ type: 'move-machine', machineId: 'B', directory: '/home/me/post-train' });
        f.act({ type: 'delegate', goal: 'more', acceptance: ['a'], botName: 'late', assistant: 'pi-acp' });
        expect(f.state.bots.at(-1)!.name).toBe('late');
        expect(f.state.operations.at(-1)!.directory).toBe('/home/me/post-train');
    });
});
