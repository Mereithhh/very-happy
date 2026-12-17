import { calculateCost } from '@/utils/pricing';

export type UsageDimensions = {
    total: number;
    input?: number;
    output?: number;
    cache_creation?: number;
    cache_read?: number;
    reasoning?: number;
};

export type UsageCostBreakdown = {
    total: number;
    input?: number;
    output?: number;
};

export type UsageScope = 'turn' | 'session';

export type MonotonicUsageState = {
    offsetTokens: UsageDimensions;
    offsetCost: number;
    lastRawTokens: UsageDimensions | null;
    lastRawCost: number;
};

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function finiteNonNegative(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function firstNumber(source: Record<string, unknown>, keys: string[]): number | undefined {
    for (const key of keys) {
        const value = finiteNonNegative(source[key]);
        if (value !== undefined) return value;
    }
    return undefined;
}

/**
 * B-1084: OpenAI / Codex report `inputTokens` inclusive of cached input tokens
 * (`input + output === total`), whereas Claude, ACP/agy, and Pi report
 * uncached `input` (`input + cache_read + cache_creation + output === total`).
 * Strip included cache from `input` when the explicit total proves overlap so
 * every provider stores non-overlapping `input` (uncached), `cache_read`,
 * `cache_creation`, and `output`.
 */
export function normalizeUncachedInput(
    input: number | undefined,
    output: number | undefined,
    cacheRead: number | undefined,
    cacheCreation: number | undefined,
    explicitTotal: number | undefined,
): number | undefined {
    if (input === undefined || explicitTotal === undefined) return input;
    const cacheTotal = (cacheRead ?? 0) + (cacheCreation ?? 0);
    if (cacheTotal <= 0 || input < cacheTotal) return input;
    const out = output ?? 0;
    const inclusiveDiff = Math.abs((input + out) - explicitTotal);
    const additiveDiff = Math.abs((input + out + cacheTotal) - explicitTotal);
    const tolerance = Math.max(10, explicitTotal * 0.02);
    if (inclusiveDiff < additiveDiff && inclusiveDiff <= tolerance) {
        return Math.max(0, input - cacheTotal);
    }
    return input;
}

/** Normalize token-count notifications from Codex, Pi, OpenClaw, and ACP agents. */
export function normalizeAgentUsage(raw: unknown): UsageDimensions | null {
    const outer = record(raw);
    if (!outer) return null;
    const wrapped = record(outer.totalTokenUsage)
        ?? record(outer.total_token_usage)
        // Codex app-server ThreadTokenUsage: { total, last, modelContextWindow }.
        ?? record(outer.total)
        ?? record(outer.usage)
        ?? outer;
    const rawInput = firstNumber(wrapped, ['inputTokens', 'input_tokens', 'input']);
    const output = firstNumber(wrapped, ['outputTokens', 'output_tokens', 'output']);
    const cacheRead = firstNumber(wrapped, [
        'cachedInputTokens', 'cached_input_tokens',
        'cachedReadTokens', 'cacheReadTokens',
        'cacheReadInputTokens', 'cache_read_input_tokens', 'cache_read',
    ]);
    const cacheCreation = firstNumber(wrapped, [
        'cacheCreationInputTokens', 'cache_creation_input_tokens',
        'cachedWriteTokens', 'cacheWriteTokens',
        'cacheWriteInputTokens', 'cache_write_input_tokens', 'cache_creation',
    ]);
    const reasoning = firstNumber(wrapped, ['reasoningOutputTokens', 'reasoning_output_tokens', 'thoughtTokens', 'reasoning']);
    const explicitTotal = firstNumber(wrapped, ['totalTokens', 'total_tokens', 'total']);
    const input = normalizeUncachedInput(rawInput, output, cacheRead, cacheCreation, explicitTotal);
    // When no explicit total is provided, sum input + output (generic providers
    // may already include cache inside input when omitting total).
    const fallbackTotal = input !== undefined || output !== undefined ? (input ?? 0) + (output ?? 0) : undefined;
    const total = explicitTotal ?? fallbackTotal;
    if (total === undefined) return null;
    return {
        total,
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(cacheCreation !== undefined ? { cache_creation: cacheCreation } : {}),
        ...(cacheRead !== undefined ? { cache_read: cacheRead } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
    };
}

/** Read explicit reporting scope from an agent token-count event (`turn` vs `session`). */
export function extractAgentUsageScope(raw: unknown): UsageScope {
    const outer = record(raw);
    return outer?.usageScope === 'turn' ? 'turn' : 'session';
}

/** Extract provider-reported USD cost when present (e.g. Pi `get_session_stats`). */
export function extractAgentUsageCost(raw: unknown): number | undefined {
    const outer = record(raw);
    if (!outer) return undefined;
    const wrapped = record(outer.usage) ?? outer;
    return firstNumber(wrapped, ['costUsd', 'cost_usd', 'total_cost_usd', 'cost'])
        ?? firstNumber(outer, ['costUsd', 'cost_usd', 'total_cost_usd', 'cost']);
}

export function addUsageDimensions(base: UsageDimensions | null | undefined, delta: UsageDimensions): UsageDimensions {
    if (!base) return { ...delta };
    const sumOpt = (a: number | undefined, b: number | undefined): number | undefined => {
        if (a === undefined && b === undefined) return undefined;
        return (a ?? 0) + (b ?? 0);
    };
    const input = sumOpt(base.input, delta.input);
    const output = sumOpt(base.output, delta.output);
    const cache_creation = sumOpt(base.cache_creation, delta.cache_creation);
    const cache_read = sumOpt(base.cache_read, delta.cache_read);
    const reasoning = sumOpt(base.reasoning, delta.reasoning);
    return {
        total: base.total + delta.total,
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(cache_creation !== undefined ? { cache_creation } : {}),
        ...(cache_read !== undefined ? { cache_read } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
    };
}

export function createMonotonicUsageState(): MonotonicUsageState {
    return {
        offsetTokens: { total: 0 },
        offsetCost: 0,
        lastRawTokens: null,
        lastRawCost: 0,
    };
}

/**
 * Merge a cumulative provider snapshot monotonically. If the provider resets
 * its counter mid-session (e.g. `/clear` or child respawn), bank the previous
 * high-water segment so the session's cumulative total never shrinks.
 */
export function mergeMonotonicUsage(
    state: MonotonicUsageState,
    rawTokens: UsageDimensions,
    rawCost = 0,
): { tokens: UsageDimensions; costTotal: number } {
    if (state.lastRawTokens && rawTokens.total < state.lastRawTokens.total) {
        state.offsetTokens = addUsageDimensions(state.offsetTokens, state.lastRawTokens);
        state.offsetCost += state.lastRawCost;
    }
    state.lastRawTokens = { ...rawTokens };
    state.lastRawCost = rawCost;
    return {
        tokens: addUsageDimensions(state.offsetTokens, rawTokens),
        costTotal: state.offsetCost + rawCost,
    };
}

/**
 * B-1084: Aggregate Claude SDK `result.modelUsage` (authoritative cumulative
 * per-model totals covering main loop, Task subagents, sidechains, and
 * compaction, with real final output_tokens and SDK costUSD).
 * Returns null on zeroed crash/startup-error results.
 */
export function fromClaudeModelUsage(
    modelUsage: unknown,
    totalCostUsd?: number,
): { tokens: UsageDimensions; cost: { total: number; input: number; output: number } } | null {
    const models = record(modelUsage);
    if (!models) return null;

    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheCreation = 0;
    let reasoning = 0;
    let modelCostSum = 0;
    let estimatedInputCost = 0;
    let estimatedOutputCost = 0;
    let hasModelCost = false;

    for (const [modelId, rawEntry] of Object.entries(models)) {
        const entry = record(rawEntry);
        if (!entry) continue;
        const mIn = firstNumber(entry, ['inputTokens', 'input_tokens']) ?? 0;
        const mOut = firstNumber(entry, ['outputTokens', 'output_tokens']) ?? 0;
        const mRead = firstNumber(entry, ['cacheReadInputTokens', 'cache_read_input_tokens']) ?? 0;
        const mCreate = firstNumber(entry, ['cacheCreationInputTokens', 'cache_creation_input_tokens']) ?? 0;
        const mThink = firstNumber(entry, ['thinkingTokens', 'thinking_tokens']) ?? 0;
        const mCost = firstNumber(entry, ['costUSD', 'costUsd', 'cost_usd']);

        input += mIn;
        output += mOut;
        cacheRead += mRead;
        cacheCreation += mCreate;
        reasoning += mThink;

        const est = calculateCost({
            input_tokens: mIn,
            output_tokens: mOut,
            cache_read_input_tokens: mRead,
            cache_creation_input_tokens: mCreate,
        }, modelId);
        estimatedInputCost += est.input;
        estimatedOutputCost += est.output;

        if (mCost !== undefined) {
            hasModelCost = true;
            modelCostSum += mCost;
        }
    }

    const total = input + output + cacheRead + cacheCreation;
    if (total <= 0) return null;

    const estTotal = estimatedInputCost + estimatedOutputCost;
    const authoritativeTotal = finiteNonNegative(totalCostUsd)
        ?? (hasModelCost ? modelCostSum : estTotal);
    const scale = estTotal > 0 ? authoritativeTotal / estTotal : 0;
    const costInput = estTotal > 0 ? estimatedInputCost * scale : authoritativeTotal;
    const costOutput = estTotal > 0 ? estimatedOutputCost * scale : 0;

    return {
        tokens: {
            total,
            input,
            output,
            cache_creation: cacheCreation,
            cache_read: cacheRead,
            ...(reasoning > 0 ? { reasoning } : {}),
        },
        cost: {
            total: authoritativeTotal,
            input: costInput,
            output: costOutput,
        },
    };
}

export function usageAgentKey(agent: string): string {
    return agent.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';
}
