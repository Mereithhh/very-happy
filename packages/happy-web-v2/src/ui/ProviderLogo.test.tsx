import { describe, expect, it } from 'vitest';
import { avatarHueIndex, resolveModelProvider } from './ProviderLogo';

describe('B-1041 ProviderLogo resolver', () => {
    it('identifies major model families and gateway prefixes accurately', () => {
        expect(resolveModelProvider({ model: 'claude-opus-5-5' })).toBe('claude');
        expect(resolveModelProvider({ model: 'gw/opus', label: 'Opus 5.5' })).toBe('claude');
        expect(resolveModelProvider({ model: 'gpt-5.6-sol' })).toBe('openai');
        expect(resolveModelProvider({ harness: 'codex' })).toBe('openai');
        expect(resolveModelProvider({ model: 'gemini-4-neon', harness: 'agy' })).toBe('gemini');
        expect(resolveModelProvider({ harness: 'agy', model: 'default' })).toBe('agy');
        expect(resolveModelProvider({ model: 'deepseek-r1' })).toBe('deepseek');
        expect(resolveModelProvider({ model: 'kimi-k2' })).toBe('kimi');
        expect(resolveModelProvider({ model: 'qwen-3-coder' })).toBe('qwen');
        expect(resolveModelProvider({ harness: 'pi' })).toBe('pi');
    });

    it('produces deterministic 0..5 avatar hue indices', () => {
        const idx = avatarHueIndex('alice@acme.com');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(6);
        expect(avatarHueIndex('alice@acme.com')).toBe(idx);
    });
});
