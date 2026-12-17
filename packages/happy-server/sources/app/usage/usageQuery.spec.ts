import { describe, expect, it } from 'vitest';
import { aggregateUsageReports, serializeUsageReports, usageBucketTimestamp, type UsageQueryReport } from './usageQuery';

const makeReport = (updatedAt: string, total: number, key = 'usage:codex:session'): UsageQueryReport => ({
    key, sessionId: 'session-1', updatedAt: new Date(updatedAt),
    data: { tokens: { total, input: total - 1, output: 1 }, cost: { total: 0 } },
});

describe('usage query aggregation', () => {
    it('groups snapshots by updatedAt and preserves raw report metadata', () => {
        const reports = [makeReport('2026-08-26T01:15:00Z', 10), makeReport('2026-08-26T01:45:00Z', 20, 'claude-session')];
        const buckets = aggregateUsageReports(reports, 'hour');
        expect(buckets).toHaveLength(1);
        expect(buckets[0]).toMatchObject({ tokens: { total: 30 }, reportCount: 2 });
        expect(serializeUsageReports(reports)[1]).toMatchObject({
            key: 'claude-session', sessionId: 'session-1', timestamp: 1787708700,
        });
    });

    it('B-1084: buckets days deterministically in the caller timezone offset', () => {
        // 2026-12-17T16:30:00Z is 2026-12-18 00:30 in UTC+8 (tzOffsetMinutes = -480)
        const sgtMidnightAfter = new Date('2026-12-17T16:30:00Z');
        const sgtDayStartUtc = Math.floor(new Date('2026-12-17T16:00:00Z').getTime() / 1000);
        expect(usageBucketTimestamp(sgtMidnightAfter, 'day', -480)).toBe(sgtDayStartUtc);
        // Same instant in UTC (offset 0) falls on 2026-12-17 00:00Z
        const utcDayStart = Math.floor(new Date('2026-12-17T00:00:00Z').getTime() / 1000);
        expect(usageBucketTimestamp(sgtMidnightAfter, 'day', 0)).toBe(utcDayStart);
    });
});
