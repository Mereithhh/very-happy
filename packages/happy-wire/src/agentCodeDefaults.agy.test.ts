import { describe, expect, it } from 'vitest';
import { AGENT_KEYS, getAgentCodeDefaults, normalizeAgentKey } from './agentCodeDefaults';
import { AGENT_VERSION_SOURCES } from './agentVersions';
import { AGENT_PROFILE_KINDS, AgentProfileAddRequestSchema } from './agentProfiles';
import { AccountSettingsSchema } from './accountSettings';

describe('Antigravity CLI (agy) & Gemini API wire contracts', () => {
    it('registers agy as its own launcher key and session flavor', () => {
        expect(AGENT_KEYS).toContain('agy');
        expect(normalizeAgentKey('agy')).toBe('agy');
        expect(normalizeAgentKey('acp')).toBe('pi');
    });

    it('asks before tools by default and defaults to gemini-4-neon + high thinking', () => {
        expect(getAgentCodeDefaults('agy')).toEqual({ permissionMode: 'default', modelMode: 'gemini-4-neon', effortLevel: 'high' });
    });

    it('has an agy version source without an npm package', () => {
        expect(AGENT_VERSION_SOURCES.find((s) => s.id === 'agy')).toMatchObject({ command: 'agy', package: null });
    });

    it('accepts gemini-api and agy-api add requests with optional baseUrl and models', () => {
        expect(AGENT_PROFILE_KINDS).toContain('gemini-api');
        expect(AGENT_PROFILE_KINDS).toContain('agy-api');
        expect(AgentProfileAddRequestSchema.safeParse({
            agent: 'agy',
            kind: 'agy-api',
            label: 'LLM Hub',
            baseUrl: 'https://your-gateway.example.com',
            models: ['gemini-4-neon', 'gemini-4-carbon'],
            key: { source: 'env', name: 'LLM_HUB_KEY' },
        }).success).toBe(true);
        expect(AgentProfileAddRequestSchema.safeParse({
            agent: 'gemini',
            kind: 'gemini-api',
            label: 'AI Studio',
            key: { source: 'file', path: '~/.keys/gemini' },
        }).success).toBe(true);
    });

    it('keeps agy override optional without injecting defaults in partial parse', () => {
        const parsed = AccountSettingsSchema.shape.agentDefaultOverrides.parse({});
        expect(parsed.agy).toBeUndefined();
    });
});
