import { describe, it, expect } from 'vitest';
import type { TeamAction, TeamState } from '@slopus/happy-wire';
import { reduceTeam, type TeamActor } from './reducer';

/**
 * B-1007 (C-166): 「改了 key 之后数据合成这个 team 启动不起来……最后还是用了 opus 5.5，我切 dpsk 也没用」.
 * The team's members had no model of their own, so every launch ran on the agent default (Opus) — whose key
 * was disabled — and setting the team 「默认模型」 to DeepSeek only reached members created afterwards.
 */
const owner: TeamActor = { kind: 'owner' };

function fixture(launchModel?: string) {
    let state: TeamState = { id: 'team', name: 'Team', machineId: 'A', version: 0, bots: [], tasks: [], messages: [], operations: [], createdAt: 1 };
    let next = 0;
    const act = (action: TeamAction, actor: TeamActor = owner) => { const r = reduceTeam(state, actor, action, { now: 1000, id: () => `id-${++next}` }); state = r.team; return r; };
    const launch = (opId: string, sessionId: string) => {
        act({ type: 'claim-operation', operationId: opId, machineId: 'A', teamLaunchVersion: 1 });
        act({ type: 'complete-operation', operationId: opId, machineId: 'A', claimId: state.operations.find(o => o.id === opId)!.claimId!, sessionId, workingDirectory: `/w/${opId}` });
    };
    act({ type: 'start', launch: { goal: 'Data', directory: '/repo', assistant: 'claude', ...(launchModel ? { model: launchModel } : {}) } });
    const lead = state.bots[0];
    launch(state.operations[0].id, 'lead-1');
    const asLead: TeamActor = { kind: 'agent', botId: lead.id, generation: lead.generation };
    return { act, launch, asLead, lead, get state() { return state; } };
}
const spawnOf = (s: TeamState, botId: string) => s.operations.filter(o => o.type === 'spawn' && o.botId === botId).at(-1)!;

describe('B-1007 team default model', () => {
    it('a member without its own model launches on the team default set after it was created', () => {
        const f = fixture();
        const taskId = f.act({ type: 'delegate', goal: 'w', acceptance: ['a'], botName: 'W' }, f.asLead).taskId!;
        const w = f.state.tasks.find(t => t.id === taskId)!.assigneeBotId;
        expect(spawnOf(f.state, w).model).toBeUndefined();
        f.launch(spawnOf(f.state, w).id, 'w-1');
        f.act({ type: 'set-defaults', defaults: { assistant: 'claude', model: 'deepseek-v4.1-flash', maxParallel: 16 } });
        // The next launch (here: 「换到另一台电脑」 relaunching open work, as in C-166) runs on the new default.
        f.act({ type: 'move-machine', machineId: 'B' });
        expect(spawnOf(f.state, w).model).toBe('deepseek-v4.1-flash');
        expect(spawnOf(f.state, f.lead.id).model).toBe('deepseek-v4.1-flash');
    });

    it('members that copied the old default follow the new one; an explicit other model stays', () => {
        const f = fixture('opus-5.5');
        const a = f.act({ type: 'delegate', goal: 'a', acceptance: ['a'], botName: 'A' }, f.asLead).taskId!;
        const b = f.act({ type: 'delegate', goal: 'b', acceptance: ['a'], botName: 'B', model: 'kimi-k3' }, f.asLead).taskId!;
        const botA = f.state.tasks.find(t => t.id === a)!.assigneeBotId, botB = f.state.tasks.find(t => t.id === b)!.assigneeBotId;
        expect(f.state.bots.find(x => x.id === botA)!.model).toBe('opus-5.5');
        f.act({ type: 'set-defaults', defaults: { assistant: 'claude', model: 'deepseek-v4.1-flash', maxParallel: 3 } });
        const bots = f.state.bots;
        expect(bots.find(x => x.id === f.lead.id)!.model).toBeUndefined();
        expect(bots.find(x => x.id === botA)!.model).toBeUndefined();
        expect(bots.find(x => x.id === botB)!.model).toBe('kimi-k3');
    });

    it('a new member agent leaves the old members alone, and a member of another agent ignores the default', () => {
        const f = fixture('opus-5.5');
        f.act({ type: 'set-defaults', defaults: { assistant: 'codex', model: 'gpt-6', maxParallel: 3 } });
        expect(f.state.bots.find(x => x.id === f.lead.id)!.model).toBe('opus-5.5');
        const t = f.act({ type: 'delegate', goal: 'c', acceptance: ['a'], botName: 'C', assistant: 'claude' }, f.asLead).taskId!;
        const c = f.state.tasks.find(x => x.id === t)!.assigneeBotId;
        expect(spawnOf(f.state, c).model).toBeUndefined();
    });
});
