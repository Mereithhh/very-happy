import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countsAsTurnRequest, forwardHeaders, shouldTagUpstream, splitLoopbackPath, startRequestTagger, upstreamUrl, type RequestTagger } from './requestTagger';
import { modelTaggingStatus, resolveClaudeUpstream, startClaudeRequestTagging } from './claudeTagging';
import { conversationEnvOverride, withTaggedBaseUrl } from './conversationBaseUrl';

const config = { sessionHeader: 'X-Test-Session', requestHeader: 'X-Test-Request', hosts: ['gateway.example.com', '*.models.example.org'] };

describe('shouldTagUpstream', () => {
    it('matches listed hosts and suffix patterns only', () => {
        expect(shouldTagUpstream('https://gateway.example.com/api', config)).toBe(true);
        expect(shouldTagUpstream('https://a.models.example.org', config)).toBe(true);
        expect(shouldTagUpstream('https://models.example.org', config)).toBe(false);
        expect(shouldTagUpstream('https://evilgateway.example.com', config)).toBe(false);
        expect(shouldTagUpstream('https://api.anthropic.com', config)).toBe(false);
        expect(shouldTagUpstream('https://api.anthropic.com', config, true)).toBe(true);
        expect(shouldTagUpstream('not a url', config, true)).toBe(false);
        expect(shouldTagUpstream('https://gateway.example.com', null)).toBe(false);
    });
});

describe('upstreamUrl / forwardHeaders', () => {
    it('keeps a query with a second ? intact', () => {
        expect(upstreamUrl(new URL('https://g.example.com'), '/v1/messages?a=1&b=x?y').search).toBe('?a=1&b=x?y');
    });
    it('splits the loopback prefix: /t counts, /o and anything else do not', () => {
        expect(splitLoopbackPath('/t/v1/messages?beta=true')).toEqual({ tracked: true, path: '/v1/messages?beta=true' });
        expect(splitLoopbackPath('/o/v1/messages')).toEqual({ tracked: false, path: '/v1/messages' });
        expect(splitLoopbackPath('/v1/messages')).toEqual({ tracked: false, path: '/v1/messages' });
        expect(splitLoopbackPath('/tx/v1')).toEqual({ tracked: false, path: '/tx/v1' });
        expect(countsAsTurnRequest('POST', '/v1/messages?beta=true')).toBe(true);
        expect(countsAsTurnRequest('POST', '/v1/messages/count_tokens?beta=true')).toBe(false);
        expect(countsAsTurnRequest('HEAD', '/api/hello')).toBe(false);
    });
    it('keeps the base path prefix and query', () => {
        expect(upstreamUrl(new URL('https://g.example.com/anthropic/'), '/v1/messages?beta=true').toString()).toBe('https://g.example.com/anthropic/v1/messages?beta=true');
        expect(upstreamUrl(new URL('https://g.example.com'), '/v1/messages').toString()).toBe('https://g.example.com/v1/messages');
    });
    it('drops hop-by-hop headers, rewrites host and lets no client spoof a tag', () => {
        const out = forwardHeaders({ host: '127.0.0.1:1', connection: 'keep-alive', 'x-api-key': 'k', 'x-test-request': 'spoofed' }, new URL('https://g.example.com'), { 'X-Test-Request': 'real' });
        expect(out).toEqual({ host: 'g.example.com', 'x-api-key': 'k', 'X-Test-Request': 'real' });
    });
});

describe('startRequestTagger (real loopback upstream)', () => {
    let upstream: http.Server | null = null;
    let tagger: RequestTagger | null = null;
    afterEach(async () => {
        await tagger?.close();
        await new Promise(r => (upstream ? upstream.close(r) : r(null)));
        upstream = null; tagger = null;
    });

    async function startUpstream(handler: http.RequestListener): Promise<string> {
        upstream = http.createServer(handler);
        await new Promise<void>(r => upstream!.listen(0, '127.0.0.1', r));
        return `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/prefix`;
    }

    it('adds session + fresh request id headers, streams the body, and hands ids to the turn once', async () => {
        const seen: Array<{ url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
        const base = await startUpstream((req, res) => {
            let body = '';
            req.on('data', c => { body += c; });
            req.on('end', () => {
                seen.push({ url: req.url, headers: req.headers, body });
                res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'up-1' });
                res.write('event: a\ndata: 1\n\n');
                setTimeout(() => res.end('event: b\ndata: 2\n\n'), 20);
            });
        });
        let n = 0;
        tagger = await startRequestTagger({ upstream: base, sessionId: 'sess-1', config, newRequestId: () => `req-${++n}` });
        expect(tagger.conversationBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/t$/);
        expect(tagger.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/o$/);
        for (const i of [1, 2]) {
            const res = await fetch(`${tagger.conversationBaseUrl}/v1/messages?beta=true`, { method: 'POST', headers: { 'x-api-key': 'secret', 'content-type': 'application/json' }, body: JSON.stringify({ i }) });
            expect(res.status).toBe(200);
            expect(res.headers.get('request-id')).toBe('up-1');
            expect(await res.text()).toBe('event: a\ndata: 1\n\nevent: b\ndata: 2\n\n');
        }
        expect(seen.map(s => [s.url, s.headers['x-test-session'], s.headers['x-test-request'], s.headers['x-api-key'], s.body])).toEqual([
            ['/prefix/v1/messages?beta=true', 'sess-1', 'req-1', 'secret', '{"i":1}'],
            ['/prefix/v1/messages?beta=true', 'sess-1', 'req-2', 'secret', '{"i":2}'],
        ]);
        expect(tagger.takeRequestIds()).toEqual(['req-1', 'req-2']);
        // A HEAD probe, and a side process's call on the untracked URL, are tagged upstream but are not the turn's.
        await fetch(`${tagger.conversationBaseUrl}/api/hello`, { method: 'HEAD' });
        expect(seen.at(-1)?.headers['x-test-request']).toBe('req-3');
        await (await fetch(`${tagger.baseUrl}/v1/messages`, { method: 'POST', body: '{}' })).text();
        expect(seen.at(-1)).toMatchObject({ url: '/prefix/v1/messages', headers: { 'x-test-session': 'sess-1', 'x-test-request': 'req-4' } });
        expect(tagger.takeRequestIds()).toEqual([]);
        expect(tagger.takeRequestIds()).toEqual([]);
    });

    it('breaks the response when the upstream drops the stream mid-way (no hang)', async () => {
        const base = await startUpstream((req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write('event: a\ndata: 1\n\n');
            setTimeout(() => req.socket.destroy(), 30);
        });
        tagger = await startRequestTagger({ upstream: base, sessionId: 's', config });
        const res = await fetch(`${tagger.conversationBaseUrl}/v1/messages`, { method: 'POST', body: '{}' });
        expect(res.status).toBe(200);
        await expect(Promise.race([res.text(), new Promise((_, reject) => setTimeout(() => reject(new Error('hung')), 3000))])).rejects.not.toThrow('hung');
    });

    it('answers 502 in the provider error shape when the upstream is down', async () => {
        const base = await startUpstream(() => undefined);
        await new Promise(r => upstream!.close(r)); upstream = null;
        tagger = await startRequestTagger({ upstream: base, sessionId: 's', config });
        const res = await fetch(`${tagger.conversationBaseUrl}/v1/messages`, { method: 'POST', body: '{}' });
        expect(res.status).toBe(502);
        expect((await res.json()).type).toBe('error');
    });
});

describe('startClaudeRequestTagging', () => {
    const home = () => mkdtempSync(join(tmpdir(), 'vh-tag-'));
    const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

    it('points the env at the forwarder only for a configured gateway', async () => {
        const h = home();
        try {
            const env: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.com/x' };
            const r = await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({ modelRequestTagging: config }) });
            if (!r.tagged) throw new Error('expected tagged');
            expect(env.ANTHROPIC_BASE_URL).toBe(r.tagger.baseUrl);
            await r.tagger.close();

            const other: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' };
            expect(await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env: other, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({ modelRequestTagging: config }) })).toEqual({ tagged: false, reason: 'host-not-listed' });
            expect(other.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com');
        } finally {
            rmSync(h, { recursive: true, force: true });
        }
    });

    it('keeps the last good config when the server is unreachable, and never tags an unusable account', async () => {
        const h = home();
        try {
            const first: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.com' };
            const firstResult = await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env: first, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({ modelRequestTagging: config }) });
            if (firstResult.tagged) await firstResult.tagger.close();
            const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
            const env: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.com' };
            const t = await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: down });
            if (!t.tagged) throw new Error('expected tagged from the cached config');
            await t.tagger.close();
            const blocked: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.com' };
            expect(await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env: blocked, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: false, fetch: ok({ modelRequestTagging: config }) })).toEqual({ tagged: false, reason: 'account-unavailable' });
        } finally {
            rmSync(h, { recursive: true, force: true });
        }
    });

    it('an older server (404) turns tagging off', async () => {
        const h = home();
        try {
            const env: NodeJS.ProcessEnv = { ANTHROPIC_BASE_URL: 'https://gateway.example.com' };
            const notFound = (async () => new Response('{"error":"Not Found"}', { status: 404 })) as unknown as typeof fetch;
            expect(await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: notFound })).toEqual({ tagged: false, reason: 'config-unavailable' });
        } finally {
            rmSync(h, { recursive: true, force: true });
        }
    });
});

describe('C-143: the gateway Claude Code actually uses', () => {
    const home = () => mkdtempSync(join(tmpdir(), 'vh-tag-'));
    const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

    it('resolves in Claude Code\'s order: --settings env > settings.json env > process env', () => {
        const env = { ANTHROPIC_BASE_URL: 'https://proc.example.com' };
        expect(resolveClaudeUpstream({ flagSettings: { env: { ANTHROPIC_BASE_URL: 'https://flag.example.com' } }, settingsEnv: { ANTHROPIC_BASE_URL: 'https://user.example.com' }, env })).toEqual({ url: 'https://flag.example.com', source: 'account-settings' });
        expect(resolveClaudeUpstream({ flagSettings: { apiKeyHelper: 'x' }, settingsEnv: { ANTHROPIC_BASE_URL: ' https://user.example.com ' }, env })).toEqual({ url: 'https://user.example.com', source: 'settings-env' });
        expect(resolveClaudeUpstream({ flagSettings: {}, settingsEnv: { ANTHROPIC_BASE_URL: '' }, env })).toEqual({ url: 'https://proc.example.com', source: 'process-env' });
        expect(resolveClaudeUpstream({ flagSettings: {}, settingsEnv: {}, env: {} })).toBeNull();
    });

    it('tags a gateway written in settings.json and routes every --settings file through the forwarder', async () => {
        const h = home();
        const env: NodeJS.ProcessEnv = {};
        const r = await startClaudeRequestTagging({ flagSettings: { apiKeyHelper: 'helper' }, settingsEnv: { ANTHROPIC_BASE_URL: 'https://gateway.example.com', ANTHROPIC_CUSTOM_HEADERS: 'x: y' }, env, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({ modelRequestTagging: config }) });
        try {
            if (!r.tagged) throw new Error(`expected tagged, got ${r.reason}`);
            expect(r.source).toBe('settings-env');
            expect(r.upstream).toBe('https://gateway.example.com');
            expect(env.ANTHROPIC_BASE_URL).toBe(r.tagger.baseUrl);
            // --settings beats ~/.claude/settings.json, so the forwarder address must be in our files.
            expect(withTaggedBaseUrl({ apiKeyHelper: 'helper', env: { KEEP: '1' } }, 'conversation')).toEqual({ apiKeyHelper: 'helper', env: { KEEP: '1', ANTHROPIC_BASE_URL: r.tagger.conversationBaseUrl } });
            expect(withTaggedBaseUrl({}, 'other')).toEqual({ env: { ANTHROPIC_BASE_URL: r.tagger.baseUrl } });
            expect(conversationEnvOverride()).toEqual({ ANTHROPIC_BASE_URL: r.tagger.conversationBaseUrl });
        } finally {
            if (r.tagged) await r.tagger.close();
            rmSync(h, { recursive: true, force: true });
        }
        // Closed: settings files go back to untouched.
        expect(withTaggedBaseUrl({ apiKeyHelper: 'helper' }, 'conversation')).toEqual({ apiKeyHelper: 'helper' });
        expect(conversationEnvOverride()).toBeUndefined();
    });

    it('says why when nothing is tagged', async () => {
        const h = home();
        try {
            expect(await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: {}, env: {}, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({ modelRequestTagging: config }) })).toEqual({ tagged: false, reason: 'no-upstream' });
            expect(await startClaudeRequestTagging({ flagSettings: {}, settingsEnv: { ANTHROPIC_BASE_URL: 'https://gateway.example.com' }, env: {}, sessionId: 's', serverUrl: 'http://server', token: 't', happyHome: h, accountUsable: true, fetch: ok({}) })).toEqual({ tagged: false, reason: 'config-unavailable' });
            expect(modelTaggingStatus({ tagged: false, reason: 'host-not-listed' })).toBe('untagged:host-not-listed');
            expect(modelTaggingStatus({ tagged: true })).toBe('tagged');
        } finally {
            rmSync(h, { recursive: true, force: true });
        }
    });

    it('runClaude writes the forwarder into the conversation, prewarm, /btw and one-shot settings and publishes the status', () => {
        const strip = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
        const src = strip('../claude/runClaude.ts');
        expect(src.match(/generateHookSettingsFile\(hookServer\.port, (?:undefined|tag), withTaggedBaseUrl\(account\.settings, 'conversation'\)\)/g)).toHaveLength(2);
        expect(src).toContain("writeSideQuestionSettingsFile(configuration.happyHomeDir, withTaggedBaseUrl(account.settings, 'other'))");
        expect(src).toContain('settingsEnv: readClaudeMergedSettings(env, input.workingDirectory).env,');
        expect(src).toContain('modelTagging: status');
        expect(src).toContain('log(`not tagged: ${result.reason}`)');
        expect(strip('../claude/utils/titleGenerator.ts')).toContain("oneShotArgs(withTaggedBaseUrl(accountClaudeSettings(), 'other'))");
    });
});
