import { describe, expect, it } from 'vitest';
import { AGY_AUTH_METHOD_API_KEY, GEMINI_API_KEY_ENV, GEMINI_BASE_URL_ENV } from '@/agent/acp/agyRunner';
import { geminiBaseUrlProblem, geminiChildEnv, resolveGeminiAccount } from './geminiAccount';
import type { AccountsFile } from './store';

const FAKE_KEY = 'test-gemini-key-0123456789';

function accountsWith(entry: AccountsFile['accounts']): AccountsFile {
    return { version: 2, accounts: entry, defaults: {} };
}

describe('geminiAccount resolver (gemini-api & agy-api)', () => {
    it('returns machine login when session has no binding or null binding', () => {
        const res = resolveGeminiAccount('s1', {
            home: '/h',
            agent: 'agy',
            accounts: accountsWith({}),
            bindings: {},
            env: {},
            readSecret: () => '',
        });
        expect(res).toEqual({ kind: 'machine' });
    });

    it('resolves an active agy-api account with authMethodId and custom baseUrl', () => {
        const res = resolveGeminiAccount('s1', {
            home: '/h',
            agent: 'agy',
            accounts: accountsWith({
                hub: {
                    label: 'LLM Hub',
                    agent: 'agy',
                    kind: 'agy-api',
                    createdAt: 1,
                    baseUrl: 'https://your-gateway.example.com',
                    models: ['gemini-4-neon', 'gemini-4-carbon'],
                    key: { source: 'env', name: 'HUB_KEY' },
                },
            }),
            bindings: { s1: { account: 'hub' } },
            env: { HUB_KEY: FAKE_KEY },
            readSecret: () => '',
        });
        expect(res).toEqual({
            kind: 'active',
            id: 'hub',
            key: FAKE_KEY,
            baseUrl: 'https://your-gateway.example.com',
            model: 'gemini-4-neon',
            authMethodId: AGY_AUTH_METHOD_API_KEY,
            profile: { id: 'hub', label: 'LLM Hub', kind: 'agy-api', status: 'active', model: 'gemini-4-neon' },
        });
        expect(geminiChildEnv(FAKE_KEY, 'https://your-gateway.example.com')).toEqual({
            [GEMINI_API_KEY_ENV]: FAKE_KEY,
            [GEMINI_BASE_URL_ENV]: 'https://your-gateway.example.com',
        });
    });

    it('resolves an active gemini-api account with gemini-api-key authMethodId', () => {
        const res = resolveGeminiAccount('s2', {
            home: '/h',
            agent: 'gemini',
            accounts: accountsWith({
                studio: {
                    label: 'AI Studio',
                    agent: 'gemini',
                    kind: 'gemini-api',
                    createdAt: 1,
                    key: { source: 'stored' },
                },
            }),
            bindings: { s2: { account: 'studio' } },
            env: {},
            readSecret: () => `${FAKE_KEY}\n`,
        });
        expect(res).toEqual({
            kind: 'active',
            id: 'studio',
            key: FAKE_KEY,
            authMethodId: AGY_AUTH_METHOD_API_KEY,
            profile: { id: 'studio', label: 'AI Studio', kind: 'gemini-api', status: 'active' },
        });
        expect(geminiChildEnv(FAKE_KEY, undefined, 'gemini-4-neon')).toEqual({
            [GEMINI_API_KEY_ENV]: FAKE_KEY,
            GEMINI_MODEL: 'gemini-4-neon',
        });
    });

    it('refuses turns when bound account is missing, mismatched, invalid, or lacks secret (Q3)', () => {
        expect(resolveGeminiAccount('s1', {
            home: '/h',
            agent: 'agy',
            accounts: accountsWith({}),
            bindings: { s1: { account: 'gone' } },
            env: {},
            readSecret: () => '',
        })).toMatchObject({ kind: 'unavailable', profile: { status: 'unavailable', reason: 'missing' } });

        expect(resolveGeminiAccount('s1', {
            home: '/h',
            agent: 'agy',
            accounts: accountsWith({
                g: { label: 'Gemini', agent: 'gemini', kind: 'gemini-api', createdAt: 1, key: { source: 'env', name: 'K' } },
            }),
            bindings: { s1: { account: 'g' } },
            env: { K: FAKE_KEY },
            readSecret: () => '',
        })).toMatchObject({ kind: 'unavailable', profile: { status: 'unavailable', reason: 'agent-mismatch' } });

        expect(resolveGeminiAccount('s1', {
            home: '/h',
            agent: 'agy',
            accounts: accountsWith({
                a: { label: 'A', agent: 'agy', kind: 'agy-api', createdAt: 1, key: { source: 'env', name: 'MISSING' } },
            }),
            bindings: { s1: { account: 'a' } },
            env: {},
            readSecret: () => '',
        })).toMatchObject({ kind: 'unavailable', profile: { status: 'unavailable', reason: 'missing-secret' } });
    });

    it('validates custom base URLs cleanly', () => {
        expect(geminiBaseUrlProblem('https://your-gateway.example.com')).toBeNull();
        expect(geminiBaseUrlProblem('http://localhost:8080')).toBeNull();
        expect(geminiBaseUrlProblem('ftp://example.com')).not.toBeNull();
        expect(geminiBaseUrlProblem('https://user:pass@example.com')).not.toBeNull();
        expect(geminiBaseUrlProblem('https://example.com?foo=bar')).not.toBeNull();
    });
});
