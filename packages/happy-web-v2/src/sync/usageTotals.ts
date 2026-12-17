/**
 * 用量汇总（B-136 / B-1084）—— 纯函数、零副作用 import。
 *
 * 从 `apiUsage.ts` 抽出来有两个原因：①那边的 import 链会拽进 apiSocket →
 * localStorage，node 测试环境加载不了；②这段逻辑曾经把数字算成真实值的 **2 倍**，
 * 必须有测试钉死。
 *
 * B-1084：
 * - 历史 OpenAI / Codex 上报里 `input` 包含 `cache_read` + `cache_creation`
 *   （`input + output === total`），而 Claude / agy / Pi 的 `input` 为未缓存输入
 *   （`input + cache_read + cache_creation + output === total`）。聚合前把重叠
 *   缓存从 `input` 剥离，保证按类型分项不重复计数、不超总量。
 * - `reasoning` 是 `output` 的子集，缺失 `total` 时不计入回落求和。
 */

export interface UsageTotalsInput {
    tokens: Record<string, unknown>;
    cost: Record<string, unknown>;
}

export interface UsageTotals {
    totalTokens: number;
    totalCost: number;
    tokensByKind: Record<string, number>;
    costByKind: Record<string, number>;
}

/** Token dimensions that are subsets of another additive dimension (e.g. reasoning ⊆ output). */
export const SUBSET_TOKEN_KINDS = new Set<string>(['reasoning']);

function finiteNonNegative(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Normalize one report's token map so `input` represents uncached input tokens
 * even for historical Codex/OpenAI rows where `input` included cached tokens.
 */
export function normalizeUsageTokens(source: Record<string, unknown>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [kind, raw] of Object.entries(source)) {
        const value = finiteNonNegative(raw);
        if (value !== undefined) out[kind] = value;
    }
    const total = out.total;
    const input = out.input;
    const cacheTotal = (out.cache_read ?? 0) + (out.cache_creation ?? 0);
    if (total !== undefined && input !== undefined && cacheTotal > 0 && input >= cacheTotal) {
        const output = out.output ?? 0;
        const inclusiveDiff = Math.abs((input + output) - total);
        const additiveDiff = Math.abs((input + output + cacheTotal) - total);
        const tolerance = Math.max(10, total * 0.02);
        if (inclusiveDiff < additiveDiff && inclusiveDiff <= tolerance) {
            out.input = Math.max(0, input - cacheTotal);
        }
    }
    return out;
}

export function calculateTotals(usage: UsageTotalsInput[]): UsageTotals {
    // B-136: 这里的 key **不是模型名**。CLI 上报时 model key 是常量 'claude-session'
    // （apiSession.ts sendUsageData），而 `tokens` / `cost` 对象的 key 是
    // total / input / output / cache_creation / cache_read —— 是**分项**。
    //
    // 修法：总量只取 `total`（缺失才回落到非子集分项求和），分项排除 `total` 后按类型展示。
    const result = {
        totalTokens: 0,
        totalCost: 0,
        tokensByKind: {} as Record<string, number>,
        costByKind: {} as Record<string, number>
    };

    const accumulateTokens = (source: Record<string, unknown>) => {
        const normalized = normalizeUsageTokens(source);
        if (normalized.total !== undefined) {
            result.totalTokens += normalized.total;
        } else {
            for (const [kind, value] of Object.entries(normalized)) {
                if (kind !== 'total' && !SUBSET_TOKEN_KINDS.has(kind)) {
                    result.totalTokens += value;
                }
            }
        }
        for (const [kind, value] of Object.entries(normalized)) {
            if (kind === 'total') continue;
            result.tokensByKind[kind] = (result.tokensByKind[kind] || 0) + value;
        }
    };

    const accumulateCost = (source: Record<string, unknown>) => {
        const total = finiteNonNegative(source.total);
        if (total !== undefined) {
            result.totalCost += total;
        } else {
            for (const [kind, raw] of Object.entries(source)) {
                if (kind === 'total') continue;
                const value = finiteNonNegative(raw);
                if (value !== undefined) result.totalCost += value;
            }
        }
        for (const [kind, raw] of Object.entries(source)) {
            if (kind === 'total') continue;
            const value = finiteNonNegative(raw);
            if (value !== undefined) {
                result.costByKind[kind] = (result.costByKind[kind] || 0) + value;
            }
        }
    };

    for (const dataPoint of usage) {
        accumulateTokens(dataPoint.tokens as Record<string, unknown>);
        accumulateCost(dataPoint.cost as Record<string, unknown>);
    }

    return result;
}
