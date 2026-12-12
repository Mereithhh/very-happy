// node --test examples/plugins/gpu-job-monitor/server.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp, parseNvidiaGpuCsv, parseNvidiaProcCsv } from './server.mjs';
import { decodeSecret, signEvent, signRequest } from './verify.mjs';

const KEY = decodeSecret('AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE\n');

async function startMockDaemon() {
    const calls = [];
    const srv = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            calls.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
        });
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    return { calls, baseUrl: `http://127.0.0.1:${srv.address().port}/plugin/v1`, close: () => new Promise((r) => srv.close(r)) };
}

test('nvidia-smi CSV parsers round floats, clamp percentages, and strip control chars', () => {
    const gpus = parseNvidiaGpuCsv('0, NVIDIA H100\u202e, 94.6, 85000, 81559, 74.2, 612.4\n1, NVIDIA H100 80GB HBM3, 12, 4096, 81559, 41, [N/A]\n');
    assert.equal(gpus.length, 2);
    assert.equal(gpus[0].name, 'NVIDIA H100');
    assert.equal(gpus[0].utilPct, 95);
    assert.equal(gpus[0].memPct, 100);
    assert.equal(gpus[0].powerW, 612);
    assert.equal(gpus[1].powerW, null);

    const procs = parseNvidiaProcCsv('41820, python3 train.py, 74900\n');
    assert.deepEqual(procs, [{ pid: 41820, name: 'python3 train.py', memUsedMiB: 74900 }]);
});

test('gpu-job-monitor pushes VRAM/PID alerts after approval, clears attention on Ack, returns 413 cleanly, and gates API reads/writes', async () => {
    const daemon = await startMockDaemon();
    let approved = false;
    let pidAlive = true;
    const app = createApp({
        apiBase: daemon.baseUrl,
        token: 'vhp_test',
        signingKey: KEY,
        demo: true,
        vramAlertPct: 92,
        watchPid: 99999,
        canNotify: true,
        isPidAlive: () => pidAlive,
        fetchImpl: (url, init) => approved ? fetch(url, init) : Promise.resolve(new Response(JSON.stringify({ error: 'plugin_pending' }), { status: 403 })),
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
        // Pre-approval sample does not suppress alert delivery once approved
        await app.sample();
        assert.equal(daemon.calls.length, 0);

        approved = true;
        await app.sample();
        assert.ok(daemon.calls.some((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'gpu-vram:0'));
        assert.ok(daemon.calls.some((c) => c.method === 'PUT' && c.url === '/plugin/v1/badge' && c.body.tone === 'attention'));

        // Watched PID exits -> pushes pid-exit decision card
        pidAlive = false;
        await app.sample();
        assert.ok(daemon.calls.some((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'pid-exit:99999'));

        // Unsigned GET /api/state and POST /api/snooze rejected (401)
        assert.equal((await fetch(`${base}/api/state`)).status, 401);
        assert.equal((await fetch(`${base}/api/snooze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"minutes":15}' })).status, 401);

        // Oversized >64KB request returns HTTP 413 cleanly
        assert.equal((await fetch(`${base}/vh/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(70_000) })).status, 413);

        // Signed callback Ack closes both cards and clears attention badge
        const ts = Math.floor(Date.now() / 1000);
        for (const [id, key] of [['evt_gpu_1', 'gpu-vram:0'], ['evt_gpu_2', 'pid-exit:99999']]) {
            const evBody = JSON.stringify({ id, type: 'decision.responded', data: { key, action: 'choose', choice: 'ack' } });
            const evSig = signEvent(KEY, ts, id, evBody);
            const cb = await fetch(`${base}/vh/callback`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': id, 'x-vh-signature': evSig },
                body: evBody,
            });
            assert.equal(cb.status, 200);
        }
        const lastBadge = [...daemon.calls].reverse().find((c) => c.url === '/plugin/v1/badge');
        assert.equal(lastBadge.body.tone, 'default');

        // Only signed panel requests can enumerate processes or change the current exit watch.
        assert.equal((await fetch(`${base}/api/processes`)).status, 401);
        assert.equal((await fetch(`${base}/api/watch`, { method: 'POST', body: '{}' })).status, 401);
        const request = async (path, id, data) => {
            const method = data ? 'POST' : 'GET';
            const body = Buffer.from(data ? JSON.stringify(data) : '');
            return fetch(base + path, { method, body: data ? body : undefined, headers: {
                'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': id,
                'x-vh-signature': signRequest(KEY, ts, id, method, path, body),
            } });
        };
        const processes = await (await request('/api/processes', 'req_jobs')).json();
        for (const job of processes.jobs) assert.deepEqual(Object.keys(job).sort(), ['cpu', 'name', 'pid', 'rss']);
        assert.equal((await request('/api/watch', 'req_w1', { pid: -1 })).status, 400);
        assert.equal((await request('/api/watch', 'req_w2', { pid: 1 })).status, 404);
        pidAlive = true;
        const watched = await (await request('/api/watch', 'req_w3', { pid: 123 })).json();
        assert.equal(watched.watch.pid, 123);
        assert.equal((await (await request('/api/watch', 'req_w4', { pid: null })).json()).watch, null);
        assert.equal(watched.history['gpu-0'].length, watched.history.time.length);

        // Signed POST /api/snooze succeeds; JSON null -> 400
        const bodyBuf = Buffer.from('{"minutes":15}');
        const sig = signRequest(KEY, ts, 'req_s1', 'POST', '/api/snooze', bodyBuf);
        const okRes = await fetch(`${base}/api/snooze`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_s1', 'x-vh-signature': sig },
            body: bodyBuf,
        });
        assert.equal(okRes.status, 200);
        assert.ok((await okRes.json()).snoozedUntil > Date.now());

        const nullBuf = Buffer.from('null');
        const nullSig = signRequest(KEY, ts, 'req_s2', 'POST', '/api/snooze', nullBuf);
        assert.equal((await fetch(`${base}/api/snooze`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_s2', 'x-vh-signature': nullSig },
            body: nullBuf,
        })).status, 400);

        // Header-based dedupe blocks concurrent duplicate callbacks even without body.id
        const beforeDeletes = daemon.calls.filter((c) => c.method === 'DELETE').length;
        const bodyNoId = JSON.stringify({ type: 'decision.responded', data: { key: 'gpu-vram:0', action: 'choose', choice: 'ack' } });
        const sigNoId = signEvent(KEY, ts, 'evt_gpu_hdr_1', bodyNoId);
        const hdrOnly = { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_gpu_hdr_1', 'x-vh-signature': sigNoId };
        const [rA, rB] = await Promise.all([
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
        ]);
        assert.equal(rA.status, 200);
        assert.equal(rB.status, 200);
        assert.equal(daemon.calls.filter((c) => c.method === 'DELETE').length, beforeDeletes + 1);

        const htmlRes = await fetch(`${base}/`);
        assert.equal(htmlRes.status, 200);
        assert.match(htmlRes.headers.get('content-security-policy') ?? '', /default-src 'self'/);
        assert.match(await htmlRes.text(), /GPU &amp; Job Monitor/);
    } finally {
        await new Promise((r) => app.server.close(r));
        await daemon.close();
    }
});

test('gpu-job-monitor re-fires snoozed alert after snooze window clears', async () => {
    const daemon = await startMockDaemon();
    const app = createApp({ apiBase: daemon.baseUrl, token: 'vhp_test', signingKey: KEY, demo: true, vramAlertPct: 92 });
    try {
        await app.sample();
        const firstPosts = daemon.calls.filter((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'gpu-vram:0').length;
        assert.equal(firstPosts, 1);

        await app.handleEvent({ id: 'evt_snz_1', type: 'decision.responded', data: { key: 'gpu-vram:0', action: 'choose', choice: 'snooze' } });
        // Simulate snooze expiry by setting snoozedUntil in the past via publicState check
        // Next sample while snoozed does NOT post
        await app.sample();
        assert.equal(daemon.calls.filter((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'gpu-vram:0').length, 1);

        // Once snooze ends (mock Date.now +31m), alert re-posts (R-M1)
        const realNow = Date.now;
        Date.now = () => realNow() + 31 * 60 * 1000;
        try {
            await app.sample();
        } finally {
            Date.now = realNow;
        }
        assert.equal(daemon.calls.filter((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'gpu-vram:0').length, 2);
    } finally {
        await daemon.close();
    }
});

test('panel-only approval reports missing notifications without starting a watch', async () => {
    const app = createApp({ canNotify: false, insecureLocal: true, isPidAlive: () => true });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    try {
        const base = `http://127.0.0.1:${app.server.address().port}`;
        const r = await fetch(base + '/api/watch', { method: 'POST', body: JSON.stringify({ pid: 123 }) });
        assert.equal(r.status, 403);
        assert.equal(app.publicState().canNotify, false);
        assert.equal(app.publicState().watch, null);
    } finally { app.server.close(); }
});
