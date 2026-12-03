import { describe, expect, it } from 'vitest';
import { teamNeedsScheduleTick } from './store';
import { TEAM_IDLE_ESCALATE_MS } from './teamIdle';

const NOW = 1_796_325_600_000;

describe('teamNeedsScheduleTick', () => {
    it('returns false for archived teams or idle teams with no due schedule or overdue bot', () => {
        expect(teamNeedsScheduleTick({ archivedAt: NOW - 1000, schedules: [{ status: 'active', nextRunAt: NOW - 1000 }], bots: [], tasks: [] }, NOW)).toBe(false);
        expect(teamNeedsScheduleTick({ schedules: [], bots: [], tasks: [] }, NOW)).toBe(false);
        expect(teamNeedsScheduleTick({
            schedules: [{ status: 'active', nextRunAt: NOW + 60_000 }],
            bots: [],
            tasks: [],
        }, NOW)).toBe(false);
        expect(teamNeedsScheduleTick({
            schedules: [{ status: 'active', nextRunAt: NOW - 1000, pendingMessageId: 'm1' }],
            bots: [],
            tasks: [],
        }, NOW)).toBe(false);
    });

    it('returns true when an active schedule is due without a pending message', () => {
        expect(teamNeedsScheduleTick({
            schedules: [{ status: 'active', nextRunAt: NOW }],
            bots: [],
            tasks: [],
        }, NOW)).toBe(true);
    });

    it('detects overdue idle bots with open owned tasks while respecting escalation and workAssignedAt', () => {
        const idleBot = {
            id: 'b1',
            sessionId: 'sess-1',
            lastEvent: 'idle',
            lastEventAt: NOW - TEAM_IDLE_ESCALATE_MS - 1_000,
        };
        const openTask = {
            status: 'running',
            assigneeBotId: 'b1',
            ownerBotId: 'lead',
        };
        expect(teamNeedsScheduleTick({ schedules: [], bots: [idleBot], tasks: [openTask] }, NOW)).toBe(true);
        // Already escalated for this stretch
        expect(teamNeedsScheduleTick({ schedules: [], bots: [{ ...idleBot, idleEscalatedAt: idleBot.lastEventAt }], tasks: [openTask] }, NOW)).toBe(false);
        // Recently assigned new work resets the idle stretch
        expect(teamNeedsScheduleTick({ schedules: [], bots: [{ ...idleBot, workAssignedAt: NOW - 10_000 }], tasks: [openTask] }, NOW)).toBe(false);
        // Task is already done
        expect(teamNeedsScheduleTick({ schedules: [], bots: [idleBot], tasks: [{ ...openTask, status: 'done' }] }, NOW)).toBe(false);
    });
});
