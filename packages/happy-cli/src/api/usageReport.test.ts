import { describe, expect, it } from 'vitest';
import {
    addUsageDimensions,
    createMonotonicUsageState,
    extractAgentUsageCost,
    extractAgentUsageScope,
    fromClaudeModelUsage,
    mergeMonotonicUsage,
    normalizeAgentUsage,
    usageAgentKey,
} from './usageReport';

describe('normalizeAgentUsage', () => {
    it('normalizes the Codex app-server cumulative shape into non-overlapping uncached input', () => {
        expect(normalizeAgentUsage({
            total: {
                totalTokens: 140, inputTokens: 100, cachedInputTokens: 60,
                cacheWriteInputTokens: 4, outputTokens: 40, reasoningOutputTokens: 10,
            },
            last: { totalTokens: 5 },
            modelContextWindow: 200_000,
        })).toEqual({ total: 140, input: 36, output: 40, cache_creation: 4, cache_read: 60, reasoning: 10 });
    });

    it('normalizes ACP snake_case usage and derives a total', () => {
        expect(normalizeAgentUsage({ type: 'token-count', input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 8 }))
            .toEqual({ total: 15, input: 12, output: 3, cache_read: 8 });
    });

    it('normalizes the official ACP PromptResponse usage shape without stripping uncached input', () => {
        expect(normalizeAgentUsage({
            totalTokens: 30,
            inputTokens: 20,
            outputTokens: 5,
            cachedReadTokens: 3,
            cachedWriteTokens: 1,
            thoughtTokens: 1,
        })).toEqual({ total: 30, input: 20, output: 5, cache_creation: 1, cache_read: 3, reasoning: 1 });
    });

    it('normalizes Pi get_session_stats camelCase cacheReadTokens / cacheWriteTokens and costUsd', () => {
        const raw = {
            type: 'token-count',
            usageScope: 'session',
            inputTokens: 72_384,
            outputTokens: 13_983,
            cacheReadTokens: 1_266_602,
            cacheWriteTokens: 100_000,
            totalTokens: 1_452_969,
            costUsd: 1.85,
        };
        expect(normalizeAgentUsage(raw)).toEqual({
            total: 1_452_969,
            input: 72_384,
            output: 13_983,
            cache_read: 1_266_602,
            cache_creation: 100_000,
        });
        expect(extractAgentUsageCost(raw)).toBe(1.85);
        expect(extractAgentUsageScope(raw)).toBe('session');
    });

    it('normalizes an OpenClaw sessions.list snapshot', () => {
        expect(normalizeAgentUsage({ inputTokens: 90, outputTokens: 10, totalTokens: 100 }))
            .toEqual({ total: 100, input: 90, output: 10 });
    });

    it('rejects unknown, negative and non-finite usage', () => {
        expect(normalizeAgentUsage({ prompt: 12 })).toBeNull();
        expect(normalizeAgentUsage({ total_tokens: -1 })).toBeNull();
        expect(normalizeAgentUsage({ total_tokens: Number.POSITIVE_INFINITY })).toBeNull();
    });
});

describe('B-1084 usage accumulation and Claude modelUsage', () => {
    it('accumulates per-turn dimensions without losing fields', () => {
        const turn1 = { total: 510_013, input: 78_328, output: 14_711, cache_read: 416_974, reasoning: 6_865 };
        const turn2 = { total: 84_588, input: 4_498, output: 3_828, cache_read: 76_262, reasoning: 3_088 };
        expect(addUsageDimensions(turn1, turn2)).toEqual({
            total: 594_601,
            input: 82_826,
            output: 18_539,
            cache_read: 493_236,
            reasoning: 9_953,
        });
    });

    it('banks prior cumulative segment when a provider resets mid-session', () => {
        const state = createMonotonicUsageState();
        expect(mergeMonotonicUsage(state, { total: 500, input: 400, output: 100 }, 0.5))
            .toEqual({ tokens: { total: 500, input: 400, output: 100 }, costTotal: 0.5 });
        // Provider reset (e.g. /clear)
        expect(mergeMonotonicUsage(state, { total: 80, input: 60, output: 20 }, 0.1))
            .toEqual({ tokens: { total: 580, input: 460, output: 120 }, costTotal: 0.6 });
    });

    it('aggregates Claude SDK result.modelUsage with real output_tokens and authoritative costUSD', () => {
        const parsed = fromClaudeModelUsage({
            'claude-opus-5-5': {
                inputTokens: 1_000,
                outputTokens: 50_000,
                thinkingTokens: 12_000,
                cacheReadInputTokens: 1_000_000,
                cacheCreationInputTokens: 100_000,
                costUSD: 1.75,
            },
            'claude-haiku-5-5': {
                inputTokens: 500,
                outputTokens: 2_000,
                cacheReadInputTokens: 10_000,
                cacheCreationInputTokens: 0,
                costUSD: 0.05,
            },
        }, 1.80);
        expect(parsed).not.toBeNull();
        expect(parsed!.tokens).toEqual({
            total: 1_163_500,
            input: 1_500,
            output: 52_000,
            cache_read: 1_010_000,
            cache_creation: 100_000,
            reasoning: 12_000,
        });
        expect(parsed!.cost.total).toBeCloseTo(1.80, 6);
        expect(parsed!.cost.input + parsed!.cost.output).toBeCloseTo(1.80, 6);
        expect(parsed!.cost.output).toBeGreaterThan(0.5);
    });

    it('ignores zeroed crash/error result.modelUsage', () => {
        expect(fromClaudeModelUsage({}, 0)).toBeNull();
        expect(fromClaudeModelUsage({
            'claude-opus-5-5': { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0 },
        }, 0)).toBeNull();
    });
});

it('creates a key-safe agent slug', () => {
    expect(usageAgentKey('My ACP / Agent')).toBe('my-acp-agent');
    expect(usageAgentKey('***')).toBe('unknown');
});
