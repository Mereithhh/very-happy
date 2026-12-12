import { describe, expect, it } from 'vitest';
import { botSaveResult, canClaimIssue, claimResult, defaultIssueTeam, roomPath } from './orgWorkflow';

describe('team issue workflow', () => {
    it('never guesses a recipient across teams or when the source is inaccessible', () => {
        const design = { id: 'design', myRole: 'member' } as const;
        const ops = { id: 'ops', myRole: 'lead' } as const;
        const hidden = { id: 'private', myRole: null };
        expect(defaultIssueTeam([design, hidden])).toBe('design');
        expect(defaultIssueTeam([design, ops])).toBe('');
        expect(defaultIssueTeam([design, ops], 'ops')).toBe('ops');
        expect(defaultIssueTeam([design, hidden], 'private')).toBe('');
    });

    it('only offers a claim while work is open, unassigned and unclaimed', () => {
        const open = { status: 'open', claimStatus: 'none', assigneeAgentId: null, assigneeAccountId: null } as const;
        expect(canClaimIssue(open)).toBe(true);
        expect(canClaimIssue({ ...open, claimStatus: 'pending_approval' })).toBe(false);
        expect(canClaimIssue({ ...open, assigneeAccountId: 'human' })).toBe(false);
        expect(canClaimIssue({ ...open, assigneeAgentId: 'bot' })).toBe(false);
        expect(canClaimIssue({ ...open, status: 'done' })).toBe(false);
        expect(claimResult(false, 'auto_claimed', null)).not.toContain('room');
        expect(claimResult(true, 'pending_approval')).toContain('等待批准');
    });

    it('distinguishes approval for permission changes and admission to teams', () => {
        const bot = { handle: 'helper', approvalStatus: 'approved', hasPendingConfig: true, enabled: true, paused: false } as const;
        expect(botSaveResult(false, bot, ['Ops'])).toContain('Permission changes await approval. Awaiting approval to join Ops');
        expect(botSaveResult(true, { ...bot, hasPendingConfig: false, paused: true }, [])).toContain('已暂停');
    });
});

it('room links address a particular room, never the organization join screen', () => {
    expect(roomPath('alpha', 'release')).toBe('/org/alpha/rooms/release');
    expect(roomPath('design & qa', 'a/b?c')).toBe('/org/design%20%26%20qa/rooms/a%2Fb%3Fc');
});
