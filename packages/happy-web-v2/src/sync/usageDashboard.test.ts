import { describe, expect, it } from 'vitest';
import { buildUsageDashboard, formatCompactTokens, usagePeriodRange } from './usageDashboard';

describe('buildUsageDashboard', () => {
    it('joins report agents with structured and terminal session facts, excludes terminal-mirror from agents, and tracks partial cost', () => {
        const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
        const range = usagePeriodRange('7days', now);
        const ts = Math.floor(now / 1000) - 3600;
        const dashboard = buildUsageDashboard({
            usage: [],
            reports: [
                { key: 'claude-session', sessionId: 'chat', timestamp: ts, tokens: { total: 12, input: 10, output: 2 }, cost: { total: 0.1, input: 0.08, output: 0.02 } },
                { key: 'usage:codex:session', sessionId: 'mirror', timestamp: ts, tokens: { total: 20, input: 15, output: 5 }, cost: { total: 0 } },
                { key: 'usage:acp:session', sessionId: 'pi-chat', timestamp: ts, tokens: { total: 8, input: 5, output: 3 }, cost: { total: 0.05 } },
            ],
            sessions: [
                { id: 'chat', createdAt: range.startMs + 1000, metadata: { flavor: 'claude' } },
                { id: 'mirror', createdAt: range.startMs + 1000, metadata: { flavor: 'terminal-mirror', terminalId: 'term-1' } },
                { id: 'gemini', createdAt: range.startMs + 1000, metadata: { flavor: 'gemini' } },
                { id: 'pi-chat', createdAt: range.startMs - 86_400_000, updatedAt: now - 1000, metadata: { flavor: 'acp', capabilities: ['pi-session-v1'] } },
            ],
            terminals: [{ id: 'term-1', createdAt: range.startMs + 1000 }, { id: 'term-2', closedAt: now - 1000 }],
            startMs: range.startMs,
            endMs: range.endMs,
            period: '7days',
        });
        expect(dashboard).toMatchObject({
            totalTokens: 40,
            structuredSessions: 3,
            terminalSessions: 2,
            costKnown: true,
            costCoverage: 'partial',
        });
        expect(dashboard.totalCost).toBeCloseTo(0.15, 6);
        // Continuous 7-day timeline in local timezone
        expect(dashboard.timeline).toHaveLength(7);
        expect(dashboard.timeline.reduce((sum, b) => sum + b.tokens, 0)).toBe(40);
        // Stacked timeline tracks per-agent token counts and peakBucket
        const nonEmptyBucket = dashboard.timeline.find((b) => b.tokens > 0);
        expect(nonEmptyBucket?.byAgent).toEqual({ claude: 12, codex: 20, pi: 8 });
        expect(dashboard.peakBucket?.tokens).toBe(40);
        // Top sessions sorted descending by tokens, excluding zero-token sessions
        expect(dashboard.topSessions.map((s) => ({ id: s.sessionId, agent: s.agent, tokens: s.tokens }))).toEqual([
            { id: 'mirror', agent: 'codex', tokens: 20 },
            { id: 'chat', agent: 'claude', tokens: 12 },
            { id: 'pi-chat', agent: 'pi', tokens: 8 },
        ]);
        // terminal-mirror excluded from agents; historical usage:acp:session with pi capability attributed to pi
        expect(dashboard.agents.map((a) => a.key)).not.toContain('terminal-mirror');
        expect(dashboard.agents).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'codex', tokens: 20, sessions: 1 }),
            expect.objectContaining({ key: 'claude', tokens: 12, sessions: 1, cost: 0.1 }),
            expect.objectContaining({ key: 'pi', tokens: 8, sessions: 1, cost: 0.05 }),
            expect.objectContaining({ key: 'gemini', tokens: 0, sessions: 1 }),
        ]));
    });

    it('marks reasoning as a subset kind, computes cacheHitRate, and produces zero-filled hourly timeline for today', () => {
        const now = new Date(2026, 11, 17, 10, 30, 0).getTime();
        const range = usagePeriodRange('today', now);
        const dashboard = buildUsageDashboard({
            usage: [],
            reports: [
                {
                    key: 'usage:agy:session',
                    sessionId: 's1',
                    timestamp: Math.floor(new Date(2026, 11, 17, 9, 15, 0).getTime() / 1000),
                    tokens: { total: 1000, input: 100, output: 200, cache_read: 700, reasoning: 150 },
                    cost: { total: 0 },
                },
            ],
            sessions: [{ id: 's1', createdAt: range.startMs + 1000, metadata: { flavor: 'agy', path: '/Users/dev/my-app' } }],
            terminals: [],
            startMs: range.startMs,
            endMs: range.endMs,
            period: 'today',
        });
        // Hours 00:00 .. 10:00 = 11 hourly buckets
        expect(dashboard.timeline).toHaveLength(11);
        expect(dashboard.timeline[9]).toMatchObject({ tokens: 1000, sessions: 1, byAgent: { agy: 1000 } });
        expect(dashboard.timeline[0].tokens).toBe(0);
        expect(dashboard.costKnown).toBe(false);
        expect(dashboard.costCoverage).toBe('none');
        // Cache hit rate = 700 / (100 + 700) = 0.875
        expect(dashboard.cacheHitRate).toBeCloseTo(0.875, 6);
        // Falls back to path basename when session summary is missing
        expect(dashboard.topSessions[0]).toMatchObject({ sessionId: 's1', title: 'my-app', agent: 'agy', tokens: 1000 });
        const reasoning = dashboard.tokenKinds.find((k) => k.key === 'reasoning');
        expect(reasoning).toMatchObject({ tokens: 150, isSubset: true });
    });

    it('marks costCoverage partial even when a zero-token billed report coexists with unbilled token usage', () => {
        const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
        const ts = Math.floor(now / 1000);
        const dashboard = buildUsageDashboard({
            usage: [],
            reports: [
                { key: 'claude-session', sessionId: 'c1', timestamp: ts, tokens: { total: 0 }, cost: { total: 0.01 } },
                { key: 'usage:codex:session', sessionId: 'c2', timestamp: ts, tokens: { total: 5_000, input: 4_000, output: 1_000 }, cost: { total: 0 } },
            ],
            sessions: [],
            terminals: [],
            startMs: now - 3600_000,
            endMs: now,
            period: 'today',
        });
        expect(dashboard.costKnown).toBe(true);
        expect(dashboard.costCoverage).toBe('partial');
    });

    it('still returns useful session counts when no token report exists', () => {
        const dashboard = buildUsageDashboard({ usage: [], sessions: [{ id: 'x', createdAt: 100, metadata: { flavor: 'openclaw' } }], terminals: [], startMs: 0, endMs: 1000 });
        expect(dashboard.totalTokens).toBe(0);
        expect(dashboard.structuredSessions).toBe(1);
        expect(dashboard.costKnown).toBe(false);
        expect(dashboard.costCoverage).toBe('none');
    });

    it('formats billions, millions, thousands, and small integers cleanly', () => {
        expect(formatCompactTokens(0)).toBe('0');
        expect(formatCompactTokens(850)).toBe('850');
        expect(formatCompactTokens(12_500)).toBe('12.5K');
        expect(formatCompactTokens(43_568_497)).toBe('43.6M');
        expect(formatCompactTokens(2_046_100_000)).toBe('2.05B');
    });
});
