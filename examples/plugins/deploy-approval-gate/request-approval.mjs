#!/usr/bin/env node
// CLI helper for CI/CD or deploy scripts: submits a release approval request to
// Deploy Approval Gate and blocks until the owner approves, rejects, or it expires.
// Exit codes: 0 = approved, 2 = rejected, 3 = expired / timed out, 1 = error.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function validateLoopbackUrl(raw) {
    let u;
    try { u = new URL(String(raw)); } catch { throw new Error(`Invalid --url: ${raw}`); }
    if (u.protocol !== 'http:' || !LOOPBACK_HOSTS.has(u.hostname) || u.username || u.password || u.search || u.hash) {
        throw new Error(`--url must be an http:// loopback origin (127.0.0.1, [::1], or localhost): ${raw}`);
    }
    return u.origin;
}

function parseArgs(argv) {
    const opts = { env: 'production', risk: 'medium', ttlSec: 900, url: `http://127.0.0.1:${process.env.GATE_PORT ?? 4313}` };
    const valueOf = (i, flag) => {
        if (i + 1 >= argv.length) throw new Error(`Missing value after ${flag}`);
        return argv[i + 1];
    };
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i];
        if (k === '--title') opts.title = valueOf(i++, k);
        else if (k === '--summary') opts.summary = valueOf(i++, k);
        else if (k === '--env') opts.env = valueOf(i++, k);
        else if (k === '--risk') opts.risk = valueOf(i++, k);
        else if (k === '--actor') opts.actor = valueOf(i++, k);
        else if (k === '--ttl') opts.ttlSec = Number(valueOf(i++, k));
        else if (k === '--url') opts.url = valueOf(i++, k);
        else throw new Error(`Unknown argument: ${k}`);
    }
    opts.url = validateLoopbackUrl(opts.url);
    if (!Number.isFinite(opts.ttlSec) || opts.ttlSec < 10) opts.ttlSec = 900;
    return opts;
}

let opts;
try {
    opts = parseArgs(process.argv.slice(2));
} catch (err) {
    console.error(err.message);
    process.exit(1);
}
if (!opts.title) {
    console.error('Usage: node request-approval.mjs --title "<title>" [--summary "..."] [--env production] [--risk low|medium|high] [--ttl 900]');
    process.exit(1);
}

const homeDir = process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy');
const tokenFile = process.env.GATE_CALLER_TOKEN_FILE ?? join(homeDir, 'plugin-data', 'deploy-approval-gate', 'caller.token');
let callerToken = process.env.GATE_CALLER_TOKEN?.trim();
if (!callerToken) {
    try {
        callerToken = readFileSync(tokenFile, 'utf8').trim();
    } catch {
        console.error(`Caller token not found at ${tokenFile}. Start server.mjs first or set GATE_CALLER_TOKEN.`);
        process.exit(1);
    }
}

let created;
try {
    created = await fetch(`${opts.url}/api/requests`, {
        method: 'POST',
        headers: { authorization: `Bearer ${callerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
            title: opts.title,
            summary: opts.summary ?? '',
            environment: opts.env,
            risk: opts.risk,
            actor: opts.actor ?? process.env.USER ?? 'script',
            ttlSec: opts.ttlSec,
        }),
        signal: AbortSignal.timeout(10_000),
    });
} catch (err) {
    console.error(`Could not reach Deploy Approval Gate at ${opts.url}: ${err.message}`);
    process.exit(1);
}

const payload = await created.json().catch(() => null);
if (!created.ok || !payload?.request?.id) {
    console.error(`Failed to submit approval request (HTTP ${created.status}):`, payload ?? 'non-JSON response');
    process.exit(1);
}
const id = payload.request.id;
const deadlineMs = (Number(payload.request.expiresAt) || (Date.now() + opts.ttlSec * 1000)) + 10_000;
if (!payload.delivered && !payload.queued) {
    console.error('Warning: plugin is not approved/active in Very Happy yet; no decision card was pushed.');
}
console.error(`Submitted ${id} — waiting for approval in Very Happy…`);

while (Date.now() < deadlineMs) {
    await new Promise((r) => setTimeout(r, 2000));
    let poll;
    try {
        poll = await fetch(`${opts.url}/api/requests/${encodeURIComponent(id)}`, {
            headers: { authorization: `Bearer ${callerToken}` },
            signal: AbortSignal.timeout(10_000),
        });
    } catch {
        continue;
    }
    if (poll.status === 401 || poll.status === 404) {
        console.error(`Approval request ${id} is no longer available (HTTP ${poll.status}).`);
        process.exit(1);
    }
    if (!poll.ok) continue;
    const body = await poll.json().catch(() => null);
    const request = body?.request;
    if (!request || request.status === 'pending') continue;
    console.log(JSON.stringify(request));
    if (request.status === 'approved') process.exit(0);
    if (request.status === 'rejected') process.exit(2);
    process.exit(3);
}

console.error(`Approval request ${id} timed out.`);
process.exit(3);
