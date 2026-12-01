// @vitest-environment happy-dom
/**
 * B-1006 (C-154): 「very happy 机器挂了之后没办法把团队让另一台机器直接启动」. The team page now offers
 * 「换到另一台电脑」: a notice while the team's computer is offline, and a dialog that sends `move-machine`
 * with the chosen computer and the repository path there.
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamOperation, TeamState } from '@slopus/happy-wire';

const lang = vi.hoisted(() => ({ value: 'zh-Hans' }));
const machines = vi.hoisted(() => ({ list: [] as { id: string; active: boolean; activeAt: number; metadata: unknown }[] }));
const api = vi.hoisted(() => ({ actOnTeam: vi.fn(async () => ({ team: {} })) }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, lang: lang.value }) }));
vi.mock('@/sync/storage', () => ({ useAllMachines: () => machines.list }));
vi.mock('@/sync/teams', () => ({ actOnTeam: api.actOnTeam, TeamsApiError: class TeamsApiError extends Error { constructor(public status: number, public code: string) { super(code); } } }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: (m: { active: boolean }) => m.active, machineLabel: (m: { id: string }) => `label-${m.id}` }));
vi.mock('@/screens/sessions/useTeamNavigation', () => ({ refreshTeamNavigation: vi.fn() }));
vi.mock('@/ui/Toast', () => ({ toast: { success: vi.fn() } }));
vi.mock('@/screens/files/FsBrowser', () => ({ FsBrowser: () => null }));
vi.mock('@/ui/Combobox', () => ({ Combobox: () => null }));
vi.mock('./TeamDialog', () => ({ TeamDialog: ({ children }: { children: ReactNode }) => createElement('div', null, children) }));

const { TeamMoveDialog, TeamMoveNotice } = await import('./TeamMoveMachine');
const { TEAM_MOVE_COPY, teamMoveDefaultDirectory, teamMoveRelaunchCount, teamMoveTargets, teamMoveDirectoryValid } = await import('./teamMove');

const op = (extra: Partial<TeamOperation>): TeamOperation => ({ id: 'op-lead', teamId: 'team', machineId: 'A', taskId: 'root', botId: 'lead', attemptId: 'a', generation: 1, type: 'spawn', status: 'completed', claimId: 'c', claimedAt: 1, error: null, sessionId: 's-lead', directory: '/Users/me/post-train', assistant: 'claude', prompt: '', createdAt: 1, ...extra });
function team(): TeamState {
    const task = (id: string, assignee: string, status: 'running' | 'submitted' | 'done', owner: string | null = 'lead') => ({ id, parentTaskId: null, goal: id, acceptance: ['a'], goalVersion: 1, ownerBotId: owner, assigneeBotId: assignee, status, attempts: [], currentAttemptId: 'x', cleanup: 'none' as const });
    return {
        id: 'team', name: 'post-train', machineId: 'A', version: 3, createdAt: 1, messages: [],
        bots: [
            { id: 'lead', name: 'Lead', root: true, managed: true, assistant: 'claude', directory: '/Users/me/.happy/teams/worktrees/op-lead', sessionId: 's-lead', generation: 1 },
            { id: 'w1', name: 'W1', root: false, managed: true, assistant: 'codex', directory: '/Users/me/.happy/teams/worktrees/op-w1', sessionId: 's-w1', generation: 1 },
            { id: 'w2', name: 'W2', root: false, managed: true, assistant: 'codex', directory: null, sessionId: null, generation: 1 },
        ],
        tasks: [task('root', 'lead', 'running', null), task('t1', 'w1', 'submitted'), task('t2', 'w2', 'done')],
        // Members delegated from inside the lead's worktree record it as their repository.
        operations: [op({}), op({ id: 'op-w1', botId: 'w1', taskId: 't1', directory: '/Users/me/.happy/teams/worktrees/op-lead' })],
    };
}
const machine = (id: string, active: boolean, teamLaunchVersion: number | undefined = 1) => ({ id, active, activeAt: 1, metadata: { teamLaunchVersion, homeDir: '/home/me' } });

let root: Root | null = null;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); lang.value = 'zh-Hans'; api.actOnTeam.mockClear(); });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ''; });
async function render(el: ReturnType<typeof createElement>) {
    const host = document.createElement('div'); document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(el));
    return host;
}

describe('B-1006 move helpers', () => {
    it('offers only the account\'s other online computers that run team launches', () => {
        const list = [machine('A', false), machine('B', true), machine('C', false), machine('D', true, 0)];
        expect(teamMoveTargets(team(), list, m => m.active).map(m => m.id)).toEqual(['B']);
    });
    it('defaults the repository to the team\'s checkout, never a worktree on the old computer', () => {
        expect(teamMoveDefaultDirectory(team())).toBe('/Users/me/post-train');
    });
    it('counts members with open work (the lead and the submitted member, not the finished one)', () => {
        expect(teamMoveRelaunchCount(team())).toBe(2);
        expect(teamMoveRelaunchCount({ ...team(), archivedAt: 5 })).toBe(0);
    });
    it('accepts absolute and ~/ paths only', () => {
        expect(['/x', '~/x', 'C:\\x'].map(teamMoveDirectoryValid)).toEqual([true, true, true]);
        expect(['x', '~x', ''].map(teamMoveDirectoryValid)).toEqual([false, false, false]);
    });
});

describe('B-1006 「换到另一台电脑」 on the team page', () => {
    it('shows the offline notice with the entry, and nothing while the computer is online', async () => {
        const open = vi.fn();
        const host = await render(createElement(TeamMoveNotice, { offline: true, onOpen: open }));
        expect(host.textContent).toContain(TEAM_MOVE_COPY.zh.noticeTitle);
        await act(async () => host.querySelector('button')!.click());
        expect(open).toHaveBeenCalled();
        const online = await render(createElement(TeamMoveNotice, { offline: false, onOpen: open }));
        expect(online.querySelector('[data-testid="team-move-notice"]')).toBeNull();
    });

    it('sends move-machine to the only other online computer with the repository path there', async () => {
        machines.list = [machine('A', false), machine('B', true)];
        const moved = vi.fn();
        const host = await render(createElement(TeamMoveDialog, { team: team(), currentOnline: false, onClose: vi.fn(), onMoved: moved }));
        expect(host.textContent).toContain(TEAM_MOVE_COPY.zh.relaunch(2));
        expect(host.textContent).not.toContain(TEAM_MOVE_COPY.zh.online);
        const input = host.querySelector<HTMLInputElement>('input[name="directory"]')!;
        expect(input.value).toBe('/Users/me/post-train');
        await act(async () => {
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            set.call(input, '~/post-train');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => (host.querySelector('button[type="submit"]') as HTMLButtonElement).click());
        expect(api.actOnTeam).toHaveBeenCalledWith('team', { type: 'move-machine', machineId: 'B', directory: '~/post-train' }, expect.any(String));
        expect(moved).toHaveBeenCalled();
    });

    it('says how to get a target when no other computer can run the team, and warns when the old one is online', async () => {
        machines.list = [machine('A', true)];
        const none = await render(createElement(TeamMoveDialog, { team: team(), currentOnline: true, onClose: vi.fn(), onMoved: vi.fn() }));
        expect(none.textContent).toContain(TEAM_MOVE_COPY.zh.noTargets);
        expect(none.querySelector('button[type="submit"]')).toBeNull();
        machines.list = [machine('A', true), machine('B', true)];
        const warn = await render(createElement(TeamMoveDialog, { team: team(), currentOnline: true, onClose: vi.fn(), onMoved: vi.fn() }));
        expect(warn.textContent).toContain(TEAM_MOVE_COPY.zh.online);
    });

    it('has every line in both languages', () => {
        expect(Object.keys(TEAM_MOVE_COPY.zh).sort()).toEqual(Object.keys(TEAM_MOVE_COPY.en).sort());
    });
});
