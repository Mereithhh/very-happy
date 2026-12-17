import { calculateTotals, SUBSET_TOKEN_KINDS, type UsageTotalsInput } from './usageTotals';
import type { UsageDataPoint, UsageReportPoint } from './apiUsage';

export type UsagePeriod = 'today' | '7days' | '30days';

type SessionFact = {
    id: string;
    createdAt: number;
    updatedAt?: number | null;
    activeAt?: number | null;
    metadata?: {
        flavor?: string | null;
        terminalId?: string;
        sessionVariant?: string | null;
        piSessionId?: string | null;
        capabilities?: readonly string[] | null;
        summary?: { text?: string | null } | null;
        path?: string | null;
    } | null;
};

type TerminalFact = { id: string; createdAt?: number | null; closedAt?: number | null };

export type UsageBreakdown = {
    key: string;
    tokens: number;
    sessions: number;
    share: number;
    cost?: number;
};

export type UsageTimelineBucket = {
    /** Bucket start in Unix seconds (local timezone aligned). */
    timestamp: number;
    tokens: number;
    cost: number;
    sessions: number;
    /** Per-agent token totals in this bucket for stacked chart rendering. */
    byAgent: Record<string, number>;
};

export type UsageTokenKindRow = {
    key: string;
    tokens: number;
    share: number;
    isSubset?: boolean;
};

export type UsageSessionRow = {
    sessionId: string;
    title: string | null;
    agent: string;
    tokens: number;
    share: number;
    cost?: number;
    timestamp: number;
};

export type UsageCostCoverage = 'full' | 'partial' | 'none';

export type UsageDashboard = {
    totalTokens: number;
    totalCost: number;
    costKnown: boolean;
    costCoverage: UsageCostCoverage;
    /** Cache read share of total input (uncached + cache_read + cache_creation), or null when no input. */
    cacheHitRate: number | null;
    structuredSessions: number;
    terminalSessions: number;
    peakBucket: UsageTimelineBucket | null;
    timeline: UsageTimelineBucket[];
    agents: UsageBreakdown[];
    tokenKinds: UsageTokenKindRow[];
    topSessions: UsageSessionRow[];
};

const MAX_TOP_SESSIONS = 8;

/**
 * Local-timezone aligned time range for the usage period selector.
 * `today`: local 00:00 → now (`hour` buckets).
 * `7days`: 7 calendar days including today (`day` buckets).
 * `30days`: 30 calendar days including today (`day` buckets).
 */
export function usagePeriodRange(period: UsagePeriod, nowMs = Date.now()): {
    startMs: number;
    endMs: number;
    groupBy: 'hour' | 'day';
} {
    const today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    if (period === 'today') {
        return { startMs: today.getTime(), endMs: nowMs, groupBy: 'hour' };
    }
    const daysBack = period === '7days' ? 6 : 29;
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack, 0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: nowMs, groupBy: 'day' };
}

export function formatCompactTokens(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(Math.round(n));
}

function isPiSession(session?: SessionFact): boolean {
    if (session?.metadata?.flavor === 'pi') return true;
    if (session?.metadata?.piSessionId) return true;
    const caps = session?.metadata?.capabilities;
    if (!Array.isArray(caps)) return false;
    return caps.includes('pi-session-v1') || caps.includes('pi-rpc-v1');
}

function sessionAgent(session?: SessionFact): string {
    if (!session) return 'unknown';
    if (isPiSession(session)) return 'pi';
    return session.metadata?.flavor || 'unknown';
}

function sessionDisplayTitle(session?: SessionFact): string | null {
    const summary = session?.metadata?.summary?.text?.trim();
    if (summary) return summary;
    const path = session?.metadata?.path?.trim();
    if (!path) return null;
    const parts = path.split(/[\\/]+/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : null;
}

function reportAgent(report: UsageReportPoint, session?: SessionFact): string {
    const match = /^usage:([^:]+):/.exec(report.key);
    if (match) {
        const key = match[1];
        // Historical Pi sessions reported under `usage:acp:session`; attribute
        // them to `pi` when the session carries Pi capabilities.
        if (key === 'acp' && isPiSession(session)) return 'pi';
        return key;
    }
    if (report.key === 'claude-session') return 'claude';
    return sessionAgent(session);
}

function reportHasKnownCost(report: UsageReportPoint): boolean {
    if (typeof report.cost.total !== 'number' || !Number.isFinite(report.cost.total)) return false;
    if (report.key === 'claude-session' || report.key.startsWith('usage:claude:')) return true;
    // Other providers (e.g. Pi `get_session_stats`) only report real cost when > 0;
    // Codex / agy / gemini send `{ total: 0 }` as an unknown-cost sentinel.
    return report.cost.total > 0;
}

function isTerminalMirror(session: SessionFact): boolean {
    return session.metadata?.flavor === 'terminal-mirror' || typeof session.metadata?.terminalId === 'string';
}

function localBucketStartMs(timestampMs: number, groupBy: 'hour' | 'day'): number {
    const d = new Date(timestampMs);
    if (groupBy === 'hour') {
        return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), 0, 0, 0).getTime();
    }
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

function buildTimeline(input: {
    usage: UsageDataPoint[];
    reports?: UsageReportPoint[];
    sessionById: Map<string, SessionFact>;
    period?: UsagePeriod;
    startMs: number;
    endMs?: number;
}): UsageTimelineBucket[] {
    const groupBy: 'hour' | 'day' = input.period === 'today' ? 'hour' : 'day';
    const endMs = input.endMs ?? Date.now();
    const firstSlotMs = localBucketStartMs(input.startMs, groupBy);
    const lastSlotMs = Math.max(firstSlotMs, localBucketStartMs(endMs, groupBy));

    const slots = new Map<number, {
        timestamp: number;
        tokens: number;
        cost: number;
        sessions: Set<string>;
        fallbackCount: number;
        byAgent: Record<string, number>;
    }>();
    const cursor = new Date(firstSlotMs);
    // Cap loop defensively (max 60 buckets even for malformed ranges).
    for (let i = 0; i < 60 && cursor.getTime() <= lastSlotMs; i++) {
        const slotSec = Math.floor(cursor.getTime() / 1000);
        slots.set(slotSec, { timestamp: slotSec, tokens: 0, cost: 0, sessions: new Set(), fallbackCount: 0, byAgent: {} });
        if (groupBy === 'hour') {
            cursor.setHours(cursor.getHours() + 1);
        } else {
            cursor.setDate(cursor.getDate() + 1);
        }
    }

    if (input.reports) {
        for (const report of input.reports) {
            const slotSec = Math.floor(localBucketStartMs(report.timestamp * 1000, groupBy) / 1000);
            const bucket = slots.get(slotSec);
            if (!bucket) continue;
            const tok = typeof report.tokens.total === 'number' && Number.isFinite(report.tokens.total) ? report.tokens.total : 0;
            const session = report.sessionId ? input.sessionById.get(report.sessionId) : undefined;
            const agent = reportAgent(report, session);
            bucket.tokens += tok;
            if (tok > 0) bucket.byAgent[agent] = (bucket.byAgent[agent] ?? 0) + tok;
            if (reportHasKnownCost(report)) bucket.cost += report.cost.total;
            if (report.sessionId) bucket.sessions.add(report.sessionId);
            else bucket.fallbackCount += 1;
        }
    } else {
        for (const point of input.usage) {
            const slotSec = Math.floor(localBucketStartMs(point.timestamp * 1000, groupBy) / 1000);
            const bucket = slots.get(slotSec);
            if (!bucket) continue;
            const tok = typeof point.tokens.total === 'number' && Number.isFinite(point.tokens.total) ? point.tokens.total : 0;
            const cost = typeof point.cost.total === 'number' && Number.isFinite(point.cost.total) ? point.cost.total : 0;
            bucket.tokens += tok;
            if (tok > 0) bucket.byAgent.unknown = (bucket.byAgent.unknown ?? 0) + tok;
            bucket.cost += cost;
            bucket.fallbackCount += point.reportCount || 0;
        }
    }

    return [...slots.values()]
        .sort((a, b) => a.timestamp - b.timestamp)
        .map((b) => ({
            timestamp: b.timestamp,
            tokens: b.tokens,
            cost: b.cost,
            sessions: b.sessions.size > 0 ? b.sessions.size : b.fallbackCount,
            byAgent: b.byAgent,
        }));
}

export function buildUsageDashboard(input: {
    usage: UsageDataPoint[];
    reports?: UsageReportPoint[];
    sessions: SessionFact[];
    terminals: TerminalFact[];
    startMs: number;
    endMs?: number;
    period?: UsagePeriod;
}): UsageDashboard {
    const totalsInput: UsageTotalsInput[] = input.reports !== undefined
        ? input.reports
        : input.usage;
    const totals = calculateTotals(totalsInput);
    const sessionsInWindow = input.sessions.filter((session) => (
        Math.max(session.createdAt, session.updatedAt ?? 0, session.activeAt ?? 0) >= input.startMs
    ));
    const sessionById = new Map(input.sessions.map((session) => [session.id, session]));
    const terminalIds = new Set(
        input.terminals
            .filter((terminal) => Math.max(terminal.createdAt ?? 0, terminal.closedAt ?? 0) >= input.startMs)
            .map((terminal) => terminal.id),
    );
    for (const session of sessionsInWindow) {
        if (isTerminalMirror(session) && session.metadata?.terminalId) terminalIds.add(session.metadata.terminalId);
    }

    const agents = new Map<string, { tokens: number; sessions: Set<string>; cost: number; hasCost: boolean }>();
    const ensureAgent = (key: string) => {
        const normalized = key || 'unknown';
        const current = agents.get(normalized) ?? { tokens: 0, sessions: new Set<string>(), cost: 0, hasCost: false };
        agents.set(normalized, current);
        return current;
    };
    for (const session of sessionsInWindow) {
        // Terminal sessions have their own KPI card and are not AI agents.
        if (isTerminalMirror(session)) continue;
        ensureAgent(sessionAgent(session)).sessions.add(session.id);
    }

    const sessionUsage = new Map<string, {
        sessionId: string;
        title: string | null;
        agent: string;
        tokens: number;
        cost: number;
        hasCost: boolean;
        timestamp: number;
    }>();

    let reportsWithKnownCost = 0;
    let hasUnbilledTokens = false;
    for (const report of input.reports ?? []) {
        const session = report.sessionId ? sessionById.get(report.sessionId) : undefined;
        const agent = reportAgent(report, session);
        const row = ensureAgent(agent);
        const tok = typeof report.tokens.total === 'number' && Number.isFinite(report.tokens.total) ? report.tokens.total : 0;
        const knownCost = reportHasKnownCost(report);
        row.tokens += tok;
        if (knownCost) {
            row.hasCost = true;
            row.cost += report.cost.total;
            if (tok > 0 || report.cost.total > 0) reportsWithKnownCost++;
        } else if (tok > 0) {
            hasUnbilledTokens = true;
        }
        if (report.sessionId) {
            row.sessions.add(report.sessionId);
            if (tok > 0) {
                const existing = sessionUsage.get(report.sessionId);
                if (existing) {
                    existing.tokens += tok;
                    if (knownCost) {
                        existing.hasCost = true;
                        existing.cost += report.cost.total;
                    }
                    if (report.timestamp > existing.timestamp) existing.timestamp = report.timestamp;
                } else {
                    sessionUsage.set(report.sessionId, {
                        sessionId: report.sessionId,
                        title: sessionDisplayTitle(session),
                        agent,
                        tokens: tok,
                        cost: knownCost ? report.cost.total : 0,
                        hasCost: knownCost,
                        timestamp: report.timestamp,
                    });
                }
            }
        }
    }

    const structuredSessionIds = new Set(
        sessionsInWindow.filter((session) => !isTerminalMirror(session)).map((session) => session.id),
    );
    for (const report of input.reports ?? []) {
        if (!report.sessionId) continue;
        const session = sessionById.get(report.sessionId);
        if (!session || !isTerminalMirror(session)) structuredSessionIds.add(report.sessionId);
    }

    let costCoverage: UsageCostCoverage = 'none';
    if (input.reports !== undefined) {
        if (reportsWithKnownCost === 0) {
            costCoverage = 'none';
        } else if (hasUnbilledTokens) {
            costCoverage = 'partial';
        } else {
            costCoverage = 'full';
        }
    } else if (totals.totalCost > 0) {
        costCoverage = 'full';
    }
    const costKnown = costCoverage !== 'none';

    const additiveKinds: UsageTokenKindRow[] = [];
    const subsetKinds: UsageTokenKindRow[] = [];
    for (const [key, tokens] of Object.entries(totals.tokensByKind)) {
        if (tokens <= 0) continue;
        const share = totals.totalTokens > 0 ? tokens / totals.totalTokens : 0;
        if (SUBSET_TOKEN_KINDS.has(key)) {
            subsetKinds.push({ key, tokens, share, isSubset: true });
        } else {
            additiveKinds.push({ key, tokens, share });
        }
    }
    additiveKinds.sort((a, b) => b.tokens - a.tokens);
    subsetKinds.sort((a, b) => b.tokens - a.tokens);

    const totalInputWithCache = (totals.tokensByKind.input ?? 0)
        + (totals.tokensByKind.cache_read ?? 0)
        + (totals.tokensByKind.cache_creation ?? 0);
    const cacheRead = totals.tokensByKind.cache_read ?? 0;
    const cacheHitRate = totalInputWithCache > 0 && cacheRead > 0
        ? cacheRead / totalInputWithCache
        : null;

    const timeline = buildTimeline({
        usage: input.usage,
        reports: input.reports,
        sessionById,
        period: input.period,
        startMs: input.startMs,
        endMs: input.endMs,
    });
    let peakBucket: UsageTimelineBucket | null = null;
    for (const bucket of timeline) {
        if (bucket.tokens > 0 && (!peakBucket || bucket.tokens > peakBucket.tokens)) {
            peakBucket = bucket;
        }
    }

    const topSessions: UsageSessionRow[] = [...sessionUsage.values()]
        .sort((a, b) => b.tokens - a.tokens || b.timestamp - a.timestamp)
        .slice(0, MAX_TOP_SESSIONS)
        .map((entry) => ({
            sessionId: entry.sessionId,
            title: entry.title,
            agent: entry.agent,
            tokens: entry.tokens,
            share: totals.totalTokens > 0 ? entry.tokens / totals.totalTokens : 0,
            ...(entry.hasCost ? { cost: entry.cost } : {}),
            timestamp: entry.timestamp,
        }));

    return {
        totalTokens: totals.totalTokens,
        totalCost: totals.totalCost,
        costKnown,
        costCoverage,
        cacheHitRate,
        structuredSessions: structuredSessionIds.size,
        terminalSessions: terminalIds.size,
        peakBucket,
        timeline,
        agents: [...agents.entries()]
            .map(([key, value]) => ({
                key,
                tokens: value.tokens,
                sessions: value.sessions.size,
                share: totals.totalTokens > 0 ? value.tokens / totals.totalTokens : 0,
                ...(value.hasCost ? { cost: value.cost } : {}),
            }))
            .sort((a, b) => b.tokens - a.tokens || b.sessions - a.sessions || a.key.localeCompare(b.key)),
        tokenKinds: [...additiveKinds, ...subsetKinds],
        topSessions,
    };
}
