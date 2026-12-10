// node --test examples/plugins/github-pr-watch/server.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp, normalizePr, summarizeChecks } from './server.mjs';
import { decodeSecret, signEvent, signRequest } from './verify.mjs';

const KEY = decodeSecret('AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE\n');

async function startMockDaemon() {
    const calls = [];
    const srv = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    const { port } = srv.address();
    return { calls, baseUrl: `http://127.0.0.1:${port}/plugin/v1`, close: () => new Promise((r) => srv.close(r)) };
}

test('summarizeChecks and normalizePr sanitize control/bidi text and unsafe URLs/branches', () => {
    assert.deepEqual(summarizeChecks([
        { name: 'vitest\u202e', conclusion: 'FAILURE' },
        { name: 'lint', conclusion: 'SUCCESS' },
    ]), { overall: 'failing', passed: 1, failed: 1, pending: 0, total: 2, failedNames: ['vitest'] });
    assert.equal(summarizeChecks([{ context: 'ci', state: 'PENDING' }]).overall, 'pending');
    assert.equal(summarizeChecks([{ context: 'ci', state: 'SUCCESS' }]).overall, 'passing');
    assert.equal(summarizeChecks([]).overall, 'none');

    const pr = normalizePr({
        number: 7,
        title: 'Bad\nTitle\u202e',
        headRefName: '--evil-flag',
        headRefOid: 'a'.repeat(40),
        url: 'https://user:pass@github.com/x/y',
        statusCheckRollup: [],
    });
    assert.equal(pr.title, 'Bad Title');
    assert.equal(pr.branch, '');
    assert.equal(pr.fullSha, 'a'.repeat(40));
    assert.equal(pr.url, '');
});

test('github-pr-watch enforces HMAC on reads/writes/callbacks, returns 413 cleanly, and delivers after approval', async () => {
    const daemon = await startMockDaemon();
    let approved = false;
    const app = createApp({
        apiBase: daemon.baseUrl,
        token: 'vhp_test',
        signingKey: KEY,
        sessionId: 'sess_1',
        demo: true,
        allowRerun: true,
        fetchImpl: (url, init) => approved ? fetch(url, init) : Promise.resolve(new Response(JSON.stringify({ error: 'plugin_pending' }), { status: 403 })),
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
        // Pre-approval refresh must NOT permanently suppress future alert delivery (B6)
        await app.refresh();
        assert.equal(daemon.calls.length, 0);

        // Once approved, refresh delivers badge + widget + decision card
        approved = true;
        await app.refresh();
        assert.ok(daemon.calls.some((c) => c.method === 'PUT' && c.url === '/plugin/v1/badge' && c.body.tone === 'attention' && c.body.count === 1));
        assert.ok(daemon.calls.some((c) => c.method === 'PUT' && c.url === '/plugin/v1/sessions/sess_1/widget' && c.body.status.tone === 'danger'));
        assert.ok(daemon.calls.some((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'pr-fail:1088:a91f0c3e8b12'));

        // Unsigned GET /api/state and POST /api/refresh rejected (401)
        assert.equal((await fetch(`${base}/api/state`)).status, 401);
        assert.equal((await fetch(`${base}/api/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);

        // Oversized >64KB request receives clean HTTP 413 (not socket reset)
        const big = await fetch(`${base}/vh/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(70_000) });
        assert.equal(big.status, 413);

        // Signed GET /api/state succeeds; signed POST with JSON null -> 400
        const ts = Math.floor(Date.now() / 1000);
        const getSig = signRequest(KEY, ts, 'req_g1', 'GET', '/api/state', Buffer.alloc(0));
        assert.equal((await fetch(`${base}/api/state`, {
            headers: { 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_g1', 'x-vh-signature': getSig },
        })).status, 200);

        const nullBuf = Buffer.from('null');
        const nullSig = signRequest(KEY, ts, 'req_n1', 'POST', '/api/mute', nullBuf);
        assert.equal((await fetch(`${base}/api/mute`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_n1', 'x-vh-signature': nullSig },
            body: nullBuf,
        })).status, 400);

        // Signed mute works
        const bodyBuf = Buffer.from(JSON.stringify({ number: 1088, sha: 'a91f0c3e8b12', muted: false }));
        const sig = signRequest(KEY, ts, 'req_1', 'POST', '/api/mute', bodyBuf);
        assert.equal((await fetch(`${base}/api/mute`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_1', 'x-vh-signature': sig },
            body: bodyBuf,
        })).status, 200);

        // Signed callback mutes SHA and dedupes replay
        const evBody = JSON.stringify({
            id: 'evt_mute_1', type: 'decision.responded',
            data: { key: 'pr-fail:1088:a91f0c3e8b12', action: 'choose', choice: 'mute' },
        });
        const evSig = signEvent(KEY, ts, 'evt_mute_1', evBody);
        const cbHeaders = { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_mute_1', 'x-vh-signature': evSig };
        assert.equal((await fetch(`${base}/vh/callback`, { method: 'POST', headers: cbHeaders, body: evBody })).status, 200);
        assert.equal(daemon.calls.filter((c) => c.method === 'DELETE').length, 1);
        assert.equal((await fetch(`${base}/vh/callback`, { method: 'POST', headers: cbHeaders, body: evBody })).status, 200);
        assert.equal(daemon.calls.filter((c) => c.method === 'DELETE').length, 1);
        assert.ok(app.publicState().mutedShas.includes('1088:a91f0c3e8b12'));

        // Header-based dedupe handles concurrent replays even when JSON body omits id
        const bodyNoId = JSON.stringify({ type: 'decision.responded', data: { key: 'pr-fail:1088:a91f0c3e8b12', action: 'choose', choice: 'ack' } });
        const sigNoId = signEvent(KEY, ts, 'evt_hdr_only_1', bodyNoId);
        const hdrOnly = { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_hdr_only_1', 'x-vh-signature': sigNoId };
        const [rA, rB] = await Promise.all([
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
        ]);
        assert.equal(rA.status, 200);
        assert.equal(rB.status, 200);
        assert.equal(daemon.calls.filter((c) => c.method === 'DELETE').length, 2);

        // Panel HTML renders cleanly with CSP & nosniff
        const htmlRes = await fetch(`${base}/`);
        assert.equal(htmlRes.status, 200);
        assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
        assert.match(htmlRes.headers.get('content-security-policy') ?? '', /default-src 'self'/);
        assert.match(await htmlRes.text(), /GitHub PR Watch/);
    } finally {
        await new Promise((r) => app.server.close(r));
        await daemon.close();
    }
});

test('github-pr-watch reruns failed checks by full commit SHA rather than colliding branch name', async () => {
    const daemon = await startMockDaemon();
    const fullSha = 'b'.repeat(40);
    const execCalls = [];
    const app = createApp({
        apiBase: daemon.baseUrl,
        token: 'vhp_test',
        signingKey: KEY,
        demo: false,
        allowRerun: true,
        execFileImpl: async (cmd, args) => {
            execCalls.push({ cmd, args });
            if (args[0] === 'pr') {
                return {
                    stdout: JSON.stringify([{
                        number: 99,
                        title: 'External fork PR on main',
                        headRefName: 'main',
                        headRefOid: fullSha,
                        url: 'https://github.com/org/repo/pull/99',
                        statusCheckRollup: [{ name: 'ci', conclusion: 'FAILURE' }],
                    }]),
                };
            }
            if (args[0] === 'run' && args[1] === 'list') return { stdout: '[{"databaseId": 777}]' };
            return { stdout: '' };
        },
    });
    try {
        await app.refresh();
        await app.handleEvent({
            id: 'evt_rerun_1',
            type: 'decision.responded',
            data: { key: `pr-fail:99:${fullSha.slice(0, 12)}`, action: 'choose', choice: 'rerun' },
        });
        assert.ok(execCalls.some((c) => c.cmd === 'gh' && c.args.includes(`--commit=${fullSha}`)));
        assert.ok(execCalls.some((c) => c.cmd === 'gh' && c.args.join(' ') === 'run rerun 777 --failed'));
    } finally {
        await daemon.close();
    }
});
