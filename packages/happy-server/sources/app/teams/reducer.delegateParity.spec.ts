import { describe, it, expect } from 'vitest';
import type { TeamAction, TeamState } from '@slopus/happy-wire';
import { reduceTeam, type TeamActor } from './reducer';

const owner: TeamActor = { kind: 'owner' };

function fixture(permissionMode?: 'default' | 'bypassPermissions') {
    let state: TeamState = {
        id: 'team',
        name: 'Team',
        machineId: 'A',
        version: 0,
        bots: [],
        tasks: [],
        messages: [],
        operations: [],
        createdAt: 1,
        ...(permissionMode ? { permissionMode } : {}),
    };
    let next = 0;
    const act = (action: TeamAction, actor: TeamActor = owner) => {
        const r = reduceTeam(state, actor, action, { now: 1000, id: () => `id-${++next}` });
        state = r.team;
        return r;
    };
    act({ type: 'start', launch: { goal: 'Root', directory: '/repo', assistant: 'claude' } });
    const lead = state.bots[0];
    act({ type: 'claim-operation', operationId: state.operations[0].id, machineId: 'A', teamLaunchVersion: 1 });
    act({
        type: 'complete-operation',
        operationId: state.operations[0].id,
        machineId: 'A',
        claimId: state.operations[0].claimId!,
        sessionId: 'lead-1',
        workingDirectory: '/w/lead',
    });
    const asLead: TeamActor = { kind: 'agent', botId: lead.id, generation: lead.generation };
    return { act, asLead, get state() { return state; } };
}

describe('B-1018: delegate effort, permissionMode, worktreeMode, baseBranch', () => {
    it('propagates effort, non-bypass permissionMode, worktreeMode and baseBranch to the spawn operation', () => {
        const f = fixture('default');
        const res = f.act({
            type: 'delegate',
            goal: 'Analyze code',
            acceptance: ['done'],
            botName: 'Analyst',
            effort: 'high',
            permissionMode: 'plan',
            worktreeMode: 'none',
            baseBranch: 'develop',
        }, f.asLead);
        const task = f.state.tasks.find((t) => t.id === res.taskId)!;
        const op = f.state.operations.find((o) => o.taskId === task.id && o.type === 'spawn')!;
        expect(op.effort).toBe('high');
        expect(op.permissionMode).toBe('plan');
        expect(op.worktreeMode).toBe('none');
        expect(op.baseBranch).toBe('develop');
    });

    it('prevents an agent from elevating a worker to bypassPermissions unless team policy allows it', () => {
        const restricted = fixture('default');
        const r1 = restricted.act({
            type: 'delegate',
            goal: 'Try bypass',
            acceptance: ['done'],
            botName: 'Sneaky',
            permissionMode: 'bypassPermissions',
        }, restricted.asLead);
        const op1 = restricted.state.operations.find((o) => o.taskId === r1.taskId && o.type === 'spawn')!;
        expect(op1.permissionMode).toBe('default');

        const allowed = fixture('bypassPermissions');
        const r2 = allowed.act({
            type: 'delegate',
            goal: 'Allowed bypass',
            acceptance: ['done'],
            botName: 'Trusted',
            permissionMode: 'bypassPermissions',
        }, allowed.asLead);
        const op2 = allowed.state.operations.find((o) => o.taskId === r2.taskId && o.type === 'spawn')!;
        expect(op2.permissionMode).toBe('bypassPermissions');
    });
});
