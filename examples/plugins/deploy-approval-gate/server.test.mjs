// node --test examples/plugins/deploy-approval-gate/server.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, ensureCallerToken } from './server.mjs';
import { decodeSecret, signEvent, signRequest } from './verify.mjs';

const KEY = decodeSecret('AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE\n');
const CALLER_TOKEN = 'vhg_test_caller_token_0123456789abcdef';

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

test('ensureCallerToken writes outside daemon plugins dir, replaces truncated tokens, and rejects symlinks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vh-gate-tok-'));
    try {
        const tokFile = join(dir, 'plugin-data', 'deploy-approval-gate', 'caller.token');
        const tok = ensureCallerToken(tokFile);
        assert.match(tok, /^vhg_/);
        assert.equal(ensureCallerToken(tokFile), tok);
        assert.equal(existsSync(join(dir, 'plugins')), false);

        // Truncated/empty token file is replaced cleanly instead of crashing with EEXIST (R-M2)
        writeFileSync(tokFile, '', { mode: 0o600 });
        const replaced = ensureCallerToken(tokFile);
        assert.match(replaced, /^vhg_/);
        assert.notEqual(replaced, tok);

        const link = join(dir, 'symlink.token');
        symlinkSync(tokFile, link);
        assert.throws(() => ensureCallerToken(link), /Refusing symlink/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('appendAudit works inside /tmp (symlinked parent on macOS) without touching parent permissions', async () => {
    const tmpAudit = `/tmp/vh-gate-audit-${process.pid}-${Date.now()}.jsonl`;
    const app = createApp({ callerToken: CALLER_TOKEN, auditLogPath: tmpAudit });
    try {
        await app.submitRequest({ id: 'tmp_1', title: 'Audit parent test' });
        assert.ok(readFileSync(tmpAudit, 'utf8').includes('tmp_1'));
    } finally {
        rmSync(tmpAudit, { force: true });
    }
});

test('deploy-approval-gate fails closed without mutating state when audit log write fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vh-gate-failclosed-'));
    const realFile = join(dir, 'real.jsonl');
    const symAudit = join(dir, 'symlink.jsonl');
    writeFileSync(realFile, '', { mode: 0o600 });
    symlinkSync(realFile, symAudit);
    try {
        const app = createApp({ callerToken: CALLER_TOKEN, auditLogPath: symAudit });
        await assert.rejects(() => app.submitRequest({ id: 'fc_1', title: 'Should fail closed' }), /Refusing symlink/);
        assert.equal(app.listRequests().length, 0);

        // Now start with valid audit log, submit a request, then replace audit log with symlink before deciding
        const switchAudit = join(dir, 'switch.jsonl');
        const app2 = createApp({ callerToken: CALLER_TOKEN, auditLogPath: switchAudit });
        await app2.submitRequest({ id: 'fc_2', title: 'Pending request' });
        rmSync(switchAudit);
        symlinkSync(realFile, switchAudit);
        await assert.rejects(() => app2.decideRequest('fc_2', 'approve', { source: 'panel' }), /Refusing symlink/);
        assert.equal(app2.listRequests()[0].status, 'pending');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('deploy-approval-gate gates reads & writes, handles malformed URIs/413/null/unknown cards, and writes JSONL audit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vh-gate-test-'));
    const auditLog = join(dir, 'audit.jsonl');
    let nowMs = 1_795_577_286_000;
    const daemon = await startMockDaemon();
    const app = createApp({
        apiBase: daemon.baseUrl,
        token: 'vhp_test',
        signingKey: KEY,
        callerToken: CALLER_TOKEN,
        auditLogPath: auditLog,
        now: () => nowMs,
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
        // Unauthenticated submission and reads -> 401
        assert.equal((await fetch(`${base}/api/requests`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Prod deploy' }),
        })).status, 401);
        assert.equal((await fetch(`${base}/api/requests`)).status, 401);
        assert.equal((await fetch(`${base}/api/requests/rel_42`)).status, 401);

        // Oversized >64KB POST -> clean HTTP 413
        assert.equal((await fetch(`${base}/api/requests`, {
            method: 'POST',
            headers: { authorization: `Bearer ${CALLER_TOKEN}`, 'content-type': 'application/json' },
            body: 'x'.repeat(70_000),
        })).status, 413);

        // Malformed percent-encoding returns 400 (not 500)
        assert.equal((await fetch(`${base}/api/requests/%ZZ`, {
            headers: { authorization: `Bearer ${CALLER_TOKEN}` },
        })).status, 400);

        // Authenticated caller submission strips control chars and reports delivered: true
        const createRes = await fetch(`${base}/api/requests`, {
            method: 'POST',
            headers: { authorization: `Bearer ${CALLER_TOKEN}`, 'content-type': 'application/json' },
            body: JSON.stringify({ id: 'rel_42', title: 'Deploy API\nv2.4\u202e', environment: 'production', risk: 'high', ttlSec: 600 }),
        });
        assert.equal(createRes.status, 201);
        const created = await createRes.json();
        assert.equal(created.delivered, true);
        assert.equal(created.request.title, 'Deploy API v2.4');
        assert.ok(daemon.calls.some((c) => c.method === 'POST' && c.url === '/plugin/v1/decisions' && c.body.key === 'gate:rel_42'));
        assert.ok(daemon.calls.some((c) => c.method === 'PUT' && c.url === '/plugin/v1/badge' && c.body.count === 1 && c.body.tone === 'attention'));

        // Unsigned panel decision -> 401
        assert.equal((await fetch(`${base}/api/requests/rel_42/decide`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
        })).status, 401);

        // Signed callback approves rel_42 and closes card
        const ts = Math.floor(Date.now() / 1000);
        const evBody = JSON.stringify({ id: 'evt_gate_1', type: 'decision.responded', data: { key: 'gate:rel_42', action: 'choose', choice: 'approve' } });
        const evSig = signEvent(KEY, ts, 'evt_gate_1', evBody);
        assert.equal((await fetch(`${base}/vh/callback`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_gate_1', 'x-vh-signature': evSig },
            body: evBody,
        })).status, 200);

        // Authenticated caller poll sees approved
        const pollRes = await fetch(`${base}/api/requests/rel_42`, { headers: { authorization: `Bearer ${CALLER_TOKEN}` } });
        assert.equal(pollRes.status, 200);
        const polled = await pollRes.json();
        assert.equal(polled.request.status, 'approved');
        assert.equal(polled.request.source, 'decision_card');
        assert.ok(daemon.calls.some((c) => c.method === 'DELETE' && c.url === '/plugin/v1/decisions/gate%3Arel_42'));

        // Signed panel GET /api/requests succeeds
        const listSig = signRequest(KEY, ts, 'req_list', 'GET', '/api/requests', Buffer.alloc(0));
        assert.equal((await fetch(`${base}/api/requests`, {
            headers: { 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_list', 'x-vh-signature': listSig },
        })).status, 200);

        // Second decision on same request -> 409; JSON null -> 400
        const decideBody = Buffer.from(JSON.stringify({ decision: 'reject' }));
        const reqSig = signRequest(KEY, ts, 'req_d2', 'POST', '/api/requests/rel_42/decide', decideBody);
        assert.equal((await fetch(`${base}/api/requests/rel_42/decide`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_d2', 'x-vh-signature': reqSig },
            body: decideBody,
        })).status, 409);

        const nullBuf = Buffer.from('null');
        const nullSig = signRequest(KEY, ts, 'req_d3', 'POST', '/api/requests/rel_42/decide', nullBuf);
        assert.equal((await fetch(`${base}/api/requests/rel_42/decide`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-request-id': 'req_d3', 'x-vh-signature': nullSig },
            body: nullBuf,
        })).status, 400);

        // Callback for unknown/restarted request still closes dangling card
        const staleEv = JSON.stringify({ id: 'evt_stale_1', type: 'decision.responded', data: { key: 'gate:gone_99', action: 'choose', choice: 'approve' } });
        const staleSig = signEvent(KEY, ts, 'evt_stale_1', staleEv);
        assert.equal((await fetch(`${base}/vh/callback`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_stale_1', 'x-vh-signature': staleSig },
            body: staleEv,
        })).status, 200);
        assert.ok(daemon.calls.some((c) => c.method === 'DELETE' && c.url === '/plugin/v1/decisions/gate%3Agone_99'));

        // Header-based dedupe blocks concurrent duplicate callbacks even without body.id
        const beforeDeletes = daemon.calls.filter((c) => c.method === 'DELETE').length;
        const bodyNoId = JSON.stringify({ type: 'decision.responded', data: { key: 'gate:gone_100', action: 'choose', choice: 'approve' } });
        const sigNoId = signEvent(KEY, ts, 'evt_gate_hdr_1', bodyNoId);
        const hdrOnly = { 'content-type': 'application/json', 'x-vh-timestamp': String(ts), 'x-vh-event-id': 'evt_gate_hdr_1', 'x-vh-signature': sigNoId };
        const [rA, rB] = await Promise.all([
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
            fetch(`${base}/vh/callback`, { method: 'POST', headers: hdrOnly, body: bodyNoId }),
        ]);
        assert.equal(rA.status, 200);
        assert.equal(rB.status, 200);
        assert.equal(daemon.calls.filter((c) => c.method === 'DELETE').length, beforeDeletes + 1);

        // Second request expires after TTL
        await fetch(`${base}/api/requests`, {
            method: 'POST',
            headers: { authorization: `Bearer ${CALLER_TOKEN}`, 'content-type': 'application/json' },
            body: JSON.stringify({ id: 'rel_43', title: 'Staging deploy', ttlSec: 30 }),
        });
        nowMs += 31_000;
        const expRes = await fetch(`${base}/api/requests/rel_43`, { headers: { authorization: `Bearer ${CALLER_TOKEN}` } });
        assert.equal((await expRes.json()).request.status, 'expired');

        // Audit JSONL recorded submissions + decisions + expiry
        const lines = readFileSync(auditLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.ok(lines.length >= 4);
        assert.ok(lines.some((r) => r.id === 'rel_42' && r.status === 'approved'));
        assert.ok(lines.some((r) => r.id === 'rel_43' && r.status === 'expired'));
    } finally {
        await new Promise((r) => app.server.close(r));
        await daemon.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
