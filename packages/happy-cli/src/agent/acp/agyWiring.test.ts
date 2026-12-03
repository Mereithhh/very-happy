import { describe, expect, it } from 'vitest';
import { checkGeminiApiAccount, geminiApiModelsUrl } from '@/agentProfiles/checkAccount';
import { spawnAgentUnavailableError } from '@/daemon/spawnAgentAvailability';
import { resumePrecheck } from '@/daemon/resumePrecheck';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';
import { parseAccountArgs } from '@/commands/account';

const FAKE_KEY = 'AIzaTestFakeGeminiKey000000000000000';

describe('agy & gemini-api check, availability, resume, and CLI account parsing', () => {
    it('builds /v1beta/models URL for both default Google AI Studio and custom gateways', () => {
        expect(geminiApiModelsUrl()).toBe('https://generativelanguage.googleapis.com/v1beta/models');
        expect(geminiApiModelsUrl('https://your-gateway.example.com')).toBe('https://your-gateway.example.com/v1beta/models');
        expect(geminiApiModelsUrl('https://your-gateway.example.com/v1beta/')).toBe('https://your-gateway.example.com/v1beta/models');
    });

    it('checks gemini-api / agy-api keys via x-goog-api-key header and redacts echoed keys', async () => {
        let seenHeader: string | null = null;
        const okFetch = (async (_url: unknown, init?: RequestInit) => {
            seenHeader = new Headers(init?.headers).get('x-goog-api-key');
            return new Response(JSON.stringify({ models: [{ name: 'models/gemini-4-neon' }] }), { status: 200 });
        }) as unknown as typeof fetch;

        const ok = await checkGeminiApiAccount('agy-api', FAKE_KEY, () => 100, okFetch, 'https://your-gateway.example.com');
        expect(ok).toEqual({ status: 'ok', at: 100 });
        expect(seenHeader).toBe(FAKE_KEY);

        const invalidFetch = (async () => new Response(`{"error":{"message":"bad key ${FAKE_KEY}"}}`, { status: 401 })) as unknown as typeof fetch;
        const invalid = await checkGeminiApiAccount('gemini-api', FAKE_KEY, () => 200, invalidFetch);
        expect(invalid.status).toBe('invalid');
        expect(invalid.detail).not.toContain(FAKE_KEY);

        const unreachableFetch = (async () => new Response('<html>404</html>', { status: 404 })) as unknown as typeof fetch;
        const unreachable = await checkGeminiApiAccount('agy-api', FAKE_KEY, () => 300, unreachableFetch, 'https://wrong.example.com');
        expect(unreachable).toMatchObject({ status: 'unverified', reason: 'unreachable' });
    });

    it('gates agy spawn when unavailable and allows it when available', () => {
        expect(spawnAgentUnavailableError('agy', { pi: true, agy: false })?.type).toBe('error');
        expect(spawnAgentUnavailableError('agy', { pi: true })?.type).toBe('error');
        expect(spawnAgentUnavailableError('agy', { pi: true, agy: true })).toBeNull();
    });

    it('prechecks and builds resume launch args for agy and gemini sessions', () => {
        const fsOk = { cwdExists: () => true, conversationExists: () => false };
        expect(resumePrecheck({ path: '/repo', flavor: 'agy', agySessionId: 'agy-sess-1' }, fsOk)).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/repo', flavor: 'agy' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/gone', flavor: 'agy', agySessionId: 'agy-sess-1' }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });

        const session = {
            id: 's-agy',
            active: false,
            metadata: { path: '/repo', flavor: 'agy', agySessionId: 'agy-sess-1' },
        } as any;
        expect(buildResumeLaunch(session, { startedBy: 'daemon' })).toEqual({
            cwd: '/repo',
            args: ['agy', '--started-by', 'daemon', '--resume', 'agy-sess-1'],
        });
        expect(buildResumeLaunch(session, { startedBy: 'daemon', freshConversation: true })).toEqual({
            cwd: '/repo',
            args: ['agy', '--started-by', 'daemon'],
        });

        expect(resumePrecheck({ path: '/repo', flavor: 'gemini', geminiSessionId: 'gem-sess-1' }, fsOk)).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/repo', flavor: 'gemini' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        const gemSession = {
            id: 's-gem',
            active: false,
            metadata: { path: '/repo', flavor: 'gemini', geminiSessionId: 'gem-sess-1' },
        } as any;
        expect(buildResumeLaunch(gemSession, { startedBy: 'daemon' })).toEqual({
            cwd: '/repo',
            args: ['gemini', '--started-by', 'daemon', '--resume', 'gem-sess-1'],
        });
    });

    it('parses CLI account add/default flags for gemini and agy', () => {
        expect(parseAccountArgs(['add', '--agent', 'agy', '--label', 'LLM Hub', '--base-url', 'https://your-gateway.example.com', '--key-env', 'HUB_KEY', '--model', 'gemini-4-neon'])).toMatchObject({
            action: 'add',
            agent: 'agy',
            label: 'LLM Hub',
            baseUrl: 'https://your-gateway.example.com',
            key: { source: 'env', name: 'HUB_KEY' },
            models: ['gemini-4-neon'],
        });
        expect(parseAccountArgs(['add', '--agent', 'gemini', '--label', 'AI Studio', '--key-stdin'])).toMatchObject({
            action: 'add',
            agent: 'gemini',
            label: 'AI Studio',
            key: { source: 'stdin' },
        });
        expect(parseAccountArgs(['default', 'machine', '--agent', 'agy'])).toEqual({
            action: 'default',
            accountId: null,
            agent: 'agy',
        });
    });
});
