type UsagePayload = { tokens: Record<string, number>; cost: Record<string, number> };

export type UsageQueryReport = {
    key: string;
    sessionId: string | null;
    updatedAt: Date;
    data: UsagePayload;
};

export type UsageBucket = {
    timestamp: number;
    tokens: Record<string, number>;
    cost: Record<string, number>;
    reportCount: number;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Bucket timestamp in Unix seconds. Uses deterministic UTC boundaries shifted
 * by `tzOffsetMinutes` (same sign as `Date.prototype.getTimezoneOffset()`, e.g.
 * `-480` for UTC+8) so day/hour alignment never depends on server OS timezone.
 */
export function usageBucketTimestamp(date: Date, groupBy: 'hour' | 'day', tzOffsetMinutes = 0): number {
    const offsetMs = Number.isFinite(tzOffsetMinutes) ? Math.trunc(tzOffsetMinutes) * 60_000 : 0;
    const stepMs = groupBy === 'hour' ? HOUR_MS : DAY_MS;
    const localMs = date.getTime() - offsetMs;
    const bucketLocalMs = Math.floor(localMs / stepMs) * stepMs;
    return Math.floor((bucketLocalMs + offsetMs) / 1000);
}

export function aggregateUsageReports(
    reports: UsageQueryReport[],
    groupBy: 'hour' | 'day',
    tzOffsetMinutes = 0,
): UsageBucket[] {
    const aggregated = new Map<number, UsageBucket>();
    for (const report of reports) {
        const timestamp = usageBucketTimestamp(report.updatedAt, groupBy, tzOffsetMinutes);
        const bucket = aggregated.get(timestamp) ?? { timestamp, tokens: {}, cost: {}, reportCount: 0 };
        bucket.reportCount++;
        for (const [key, value] of Object.entries(report.data.tokens)) {
            if (Number.isFinite(value)) bucket.tokens[key] = (bucket.tokens[key] ?? 0) + value;
        }
        for (const [key, value] of Object.entries(report.data.cost)) {
            if (Number.isFinite(value)) bucket.cost[key] = (bucket.cost[key] ?? 0) + value;
        }
        aggregated.set(timestamp, bucket);
    }
    return [...aggregated.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function serializeUsageReports(reports: UsageQueryReport[]) {
    return reports.map((report) => ({
        key: report.key,
        sessionId: report.sessionId,
        timestamp: Math.floor(report.updatedAt.getTime() / 1000),
        tokens: report.data.tokens,
        cost: report.data.cost,
    }));
}
