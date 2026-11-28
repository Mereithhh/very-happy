import { describe, expect, it } from 'vitest';
import { codexUpstreamOf, retargetCodexOverrides } from './codexTagging';
import { dshLoopbackRoot, dshUpstreamOf, splitDshRoot } from './dshTagging';
import { piProviderUpstreams, startPiRequestTagging, PI_TAGGED_PROVIDERS_ENV } from './piTagging';
import { startAcpRequestTagging } from './acpTagging';
import { AcpSessionManager } from '@/agent/acp/AcpSessionManager';
import { mapCodexMcpMessageToSessionEnvelopes } from '@/codex/utils/sessionProtocolMapper';

const cfg = { sessionHeader: 'X-S', requestHeader: 'X-R', hosts: ['gateway.example.com'] };
const okFetch = (async () => new Response(JSON.stringify({ modelRequestTagging: cfg }), { status: 200 })) as unknown as typeof fetch;

describe('codex upstream', () => {
    const table = { name: 'GW', base_url: 'https://gateway.example.com/v1', wire_api: 'responses', auth: { command: 'node' } };
    const overrides = { env: {}, modelProvider: 'vh-a', config: { model_providers: { 'vh-a': table } } };
    it('reads the bound account table', () => {
        expect(codexUpstreamOf(overrides, [], 'openai')).toEqual({ providerId: 'vh-a', baseUrl: 'https://gateway.example.com/v1' });
    });
    it('falls back to a machine provider of config.toml', () => {
        const providers = [{ id: 'gw', baseUrl: 'https://gateway.example.com/x', table: { base_url: 'https://gateway.example.com/x', env_key: 'K' } }];
        expect(codexUpstreamOf({ env: {} }, providers, 'gw')?.baseUrl).toBe('https://gateway.example.com/x');
        expect(codexUpstreamOf({ env: {} }, [], 'openai')).toBeNull();
    });
    it('retargets only base_url and keeps the credential fields', () => {
        const out = retargetCodexOverrides(overrides, [], 'openai', 'http://127.0.0.1:1/t');
        expect((out.config as any).model_providers['vh-a']).toEqual({ ...table, base_url: 'http://127.0.0.1:1/t' });
        expect(out.modelProvider).toBe('vh-a');
        expect((overrides.config as any).model_providers['vh-a'].base_url).toBe('https://gateway.example.com/v1');
    });
    it('turns a machine provider into an explicit per-thread table', () => {
        const providers = [{ id: 'gw', baseUrl: 'https://gateway.example.com/x', table: { name: 'gw', base_url: 'https://gateway.example.com/x', env_key: 'K' } }];
        const out = retargetCodexOverrides({ env: {} }, providers, 'gw', 'http://127.0.0.1:1/t');
        expect(out.modelProvider).toBe('gw');
        expect((out.config as any).model_providers.gw).toEqual({ name: 'gw', base_url: 'http://127.0.0.1:1/t', env_key: 'K' });
    });
});

describe('dsh root', () => {
    it('prefers the account Base URL over the daemon env', () => {
        expect(dshUpstreamOf({ DEEPSEEK_BASE_URL: 'https://a.example.com' }, { DEEPSEEK_BASE_URL: 'https://b.example.com' })).toBe('https://a.example.com');
        expect(dshUpstreamOf({}, { DEEPSEEK_BASE_URL: 'https://b.example.com' })).toBe('https://b.example.com');
        expect(dshUpstreamOf({}, {})).toBeUndefined();
    });
    it('keeps the final request path: /v1 is split off and restored', () => {
        expect(splitDshRoot('https://gateway.example.com/anthropic/v1/')).toEqual({ upstream: 'https://gateway.example.com/anthropic', v1: true });
        expect(splitDshRoot('https://gateway.example.com')).toEqual({ upstream: 'https://gateway.example.com', v1: false });
        expect(splitDshRoot('not a url')).toBeNull();
        expect(dshLoopbackRoot('http://127.0.0.1:9/t', true)).toBe('http://127.0.0.1:9/t/v1');
        expect(dshLoopbackRoot('http://127.0.0.1:9/t', false)).toBe('http://127.0.0.1:9/t');
    });
});

describe('pi providers', () => {
    it('lists providers with their own endpoint and skips model-level baseUrl', () => {
        expect(piProviderUpstreams({ providers: {
            a: { baseUrl: 'https://gateway.example.com', api: 'anthropic-messages' },
            b: { baseUrl: 'https://other.example.org/v1', models: [{ id: 'm', baseUrl: 'https://x.example.org' }] },
            c: { api: 'openai-completions' },
        } })).toEqual([{ provider: 'a', baseUrl: 'https://gateway.example.com' }]);
        expect(piProviderUpstreams(null)).toEqual([]);
    });
    it('starts forwarders only for tagged hosts and names them in the env', async () => {
        const tagging = await startPiRequestTagging({
            processEnv: {}, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: '/nonexistent-home', fetch: okFetch,
            readModels: () => ({ providers: { a: { baseUrl: 'https://gateway.example.com' }, b: { baseUrl: 'https://untagged.example.org' } } }),
        });
        try {
            const redirects = JSON.parse(tagging!.env[PI_TAGGED_PROVIDERS_ENV]);
            expect(Object.keys(redirects)).toEqual(['a']);
            expect(redirects.a).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/t$/);
            expect(tagging!.env.NO_PROXY).toContain('127.0.0.1');
        } finally { await tagging?.close(); }
    });
    it('is off without a configured host', async () => {
        expect(await startPiRequestTagging({ processEnv: {}, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: '/nonexistent-home', fetch: okFetch, readModels: () => ({ providers: { b: { baseUrl: 'https://untagged.example.org' } } }) })).toBeNull();
    });
});

describe('acp tagging (dsh)', () => {
    const base = { agentName: 'dsh', childEnv: { DEEPSEEK_BASE_URL: 'https://gateway.example.com/v1' }, processEnv: {}, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: '/nonexistent-home', accountUsable: true, fetch: okFetch };
    it('points DEEPSEEK_BASE_URL at the forwarder and keeps /v1', async () => {
        const t = await startAcpRequestTagging(base);
        try {
            expect(t.env.DEEPSEEK_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/t\/v1$/);
            expect(t.takeRequestIds).toBeTypeOf('function');
        } finally { await t.close(); }
    });
    it('stays off for an unavailable account, an untagged host and other agents', async () => {
        expect((await startAcpRequestTagging({ ...base, accountUsable: false })).env).toEqual({});
        expect((await startAcpRequestTagging({ ...base, childEnv: { DEEPSEEK_BASE_URL: 'https://untagged.example.org' } })).env).toEqual({});
        expect((await startAcpRequestTagging({ ...base, agentName: 'gemini' })).env).toEqual({});
    });
    it('never fails the session when the config cannot be fetched', async () => {
        const failing = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
        expect((await startAcpRequestTagging({ ...base, fetch: failing })).env).toEqual({});
    });
});

describe('turn-end carries the request ids', () => {
    it('ACP: ids ride on turn-end and are taken once per turn', () => {
        const manager = new AcpSessionManager();
        let ids = ['r1', 'r2'];
        manager.setModelRequestIdSource(() => { const taken = ids; ids = []; return taken; });
        manager.startTurn?.();
        const end = manager.endTurn('completed').find((e) => (e.ev as any).t === 'turn-end');
        expect((end!.ev as any).modelRequestIds).toEqual(['r1', 'r2']);
    });
    it('ACP: untagged sessions send no field', () => {
        const manager = new AcpSessionManager();
        manager.startTurn?.();
        const end = manager.endTurn('completed').find((e) => (e.ev as any).t === 'turn-end');
        expect(end!.ev).not.toHaveProperty('modelRequestIds');
    });
    it('Codex: task_complete carries the ids', () => {
        const res = mapCodexMcpMessageToSessionEnvelopes({ type: 'task_complete' }, { currentTurnId: 't1', takeModelRequestIds: () => ['r9'] });
        const end = res.envelopes.find((e) => (e.ev as any).t === 'turn-end');
        expect((end!.ev as any).modelRequestIds).toEqual(['r9']);
        const plain = mapCodexMcpMessageToSessionEnvelopes({ type: 'task_complete' }, { currentTurnId: 't1' });
        expect(plain.envelopes.find((e) => (e.ev as any).t === 'turn-end')!.ev).not.toHaveProperty('modelRequestIds');
    });
});


describe('pi extension applies the tagged providers (B-985)', () => {
    const run = async (env: string | undefined) => {
        const { PI_TEAMS_EXTENSION } = await import('@/teams/resources');
        const prior = process.env.HAPPY_PI_TAGGED_PROVIDERS;
        const priorMcp = process.env.HAPPY_MCP_URL;
        const priorTerminal = process.env.HAPPY_TERMINAL_MCP_URL;
        if (env === undefined) delete process.env.HAPPY_PI_TAGGED_PROVIDERS; else process.env.HAPPY_PI_TAGGED_PROVIDERS = env;
        delete process.env.HAPPY_MCP_URL;
        delete process.env.HAPPY_TERMINAL_MCP_URL;
        const registered: Array<[string, unknown]> = [];
        try {
            const factory = new Function('loadModule', PI_TEAMS_EXTENSION.replace('export default ', 'return ').replaceAll('import(', 'loadModule('))((specifier: string) => import(specifier));
            await factory({ on: () => {}, registerTool: () => {}, registerProvider: (name: string, config: unknown) => registered.push([name, config]) });
        } finally {
            if (prior === undefined) delete process.env.HAPPY_PI_TAGGED_PROVIDERS; else process.env.HAPPY_PI_TAGGED_PROVIDERS = prior;
            if (priorMcp !== undefined) process.env.HAPPY_MCP_URL = priorMcp;
            if (priorTerminal !== undefined) process.env.HAPPY_TERMINAL_MCP_URL = priorTerminal;
        }
        return registered;
    };
    it('points each named provider at its loopback forwarder and nothing else', async () => {
        expect(await run(JSON.stringify({ a: 'http://127.0.0.1:5/t', b: 'https://evil.example.org' }))).toEqual([['a', { baseUrl: 'http://127.0.0.1:5/t' }]]);
    });
    it('does nothing when untagged or when the value is not JSON', async () => {
        expect(await run(undefined)).toEqual([]);
        expect(await run('not json')).toEqual([]);
    });
});
