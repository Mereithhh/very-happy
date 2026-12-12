// Deploy Approval Gate: zero-dependency Very Happy plugin (vh-plugin/v1).
// Blocks local release/CI scripts until the account owner taps Approve or Reject
// in Very Happy's mobile Needs-you inbox or full-page Approval Gate panel.
// Run: node server.mjs   (Node 20+). See README.md.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeSecret, verifyEvent, verifyRequest } from './verify.mjs';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RECORDS = 500;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const ACTIVE_STATES = new Set(['enabled', 'update_pending']);
const ALLOWED_RISKS = new Set(['low', 'medium', 'high']);
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const PANEL_CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'";

function safeEqual(a, b) {
    const x = Buffer.from(String(a ?? ''));
    const y = Buffer.from(String(b ?? ''));
    return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

function cleanText(value, maxChars) {
    return String(value ?? '').replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

function cleanMultiline(value, maxChars) {
    return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, maxChars);
}

function trimUtf8Bytes(text, maxBytes) {
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    let out = '';
    for (const ch of text) {
        if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break;
        out += ch;
    }
    return out;
}

function safeDecode(segment) {
    try { return decodeURIComponent(segment); } catch { return null; }
}

function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function assertNotSymlink(filePath) {
    try {
        const st = lstatSync(filePath);
        if (st.isSymbolicLink()) throw new Error(`Refusing symlink path: ${filePath}`);
        return st;
    } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
    }
}

function ensureParentExists(parentDir) {
    const abs = resolve(parentDir);
    if (!existsSync(abs)) {
        mkdirSync(abs, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') chmodSync(abs, 0o700);
    }
}

export function ensureCallerToken(tokenFile) {
    const abs = resolve(tokenFile);
    ensureParentExists(dirname(abs));
    const st = assertNotSymlink(abs);
    if (st) {
        if (!st.isFile()) throw new Error(`Expected regular file at ${abs}`);
        if (process.platform !== 'win32') chmodSync(abs, 0o600);
        const existing = readFileSync(abs, 'utf8').trim();
        if (existing.length >= 24) return existing;
        // Replace empty/truncated regular token file safely without following symlinks.
        const generated = `vhg_${randomBytes(32).toString('base64url')}`;
        const flags = fsConstants.O_WRONLY | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0);
        const fd = openSync(abs, flags, 0o600);
        try { writeSync(fd, `${generated}\n`); } finally { closeSync(fd); }
        if (process.platform !== 'win32') chmodSync(abs, 0o600);
        return generated;
    }
    const generated = `vhg_${randomBytes(32).toString('base64url')}`;
    try {
        writeFileSync(abs, `${generated}\n`, { flag: 'wx', mode: 0o600 });
        if (process.platform !== 'win32') chmodSync(abs, 0o600);
        return generated;
    } catch (err) {
        if (err?.code === 'EEXIST') {
            assertNotSymlink(abs);
            const existing = readFileSync(abs, 'utf8').trim();
            if (existing.length >= 24) return existing;
        }
        throw err;
    }
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
    return new Promise((resolveBody, rejectBody) => {
        const chunks = [];
        let total = 0;
        let overflow = false;
        req.on('data', (chunk) => {
            if (overflow) return;
            total += chunk.length;
            if (total > maxBytes) {
                overflow = true;
                req.pause();
                rejectBody(Object.assign(new Error('payload_too_large'), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => { if (!overflow) resolveBody(Buffer.concat(chunks)); });
        req.on('error', (err) => { if (!overflow) rejectBody(err); });
    });
}

function send(res, status, body, type = 'application/json', extraHeaders = {}, afterEnd) {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    const payload = type === 'application/json' ? JSON.stringify(body) : body;
    res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...(type.startsWith('text/html') ? { 'content-security-policy': PANEL_CSP } : {}),
        ...extraHeaders,
    });
    res.end(payload, afterEnd);
}

const PANEL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Deploy Approval Gate</title>
<style>
:root{--bg:#fafaf8;--bg1:#f1f1ed;--bg2:#e8e8e2;--ink:#181816;--dim:#55554f;--faint:#76766e;--line:rgba(24,24,22,.12);--ok:#167d70;--warn:#9a6700;--bad:#c93c37;--btn:#181816;--btnInk:#fafaf8}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}}
:root[data-theme=dark]{--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}
*{box-sizing:border-box}
body{margin:0;padding:18px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"IBM Plex Sans",system-ui,sans-serif;background:var(--bg);color:var(--ink)}
.mono{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:860px;margin:0 auto;display:grid;gap:16px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--line)}
h1{margin:0;font-size:18px;letter-spacing:-.02em}
h2{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--faint)}
.sub{color:var(--faint);font-size:12px}
.list{display:grid;gap:10px}
.card{padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--bg1);display:grid;gap:8px}
.row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px}
.title{font-weight:600;font-size:15px}
.summary{color:var(--dim);font-size:13px;white-space:pre-wrap}
.meta{color:var(--faint);font-size:12px}
.pill{padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--line)}
.pill.high,.pill.rejected{color:var(--bad);border-color:var(--bad)}
.pill.medium,.pill.pending{color:var(--warn);border-color:var(--warn)}
.pill.low,.pill.approved{color:var(--ok);border-color:var(--ok)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
button{min-height:40px;padding:0 14px;border-radius:8px;border:1px solid var(--line);background:var(--bg2);color:var(--ink);font:inherit;font-size:13px;cursor:pointer}
button.primary{border-color:transparent;background:var(--btn);color:var(--btnInk);font-weight:600}
button.danger{color:var(--bad);border-color:var(--bad);background:transparent}
@media(pointer:coarse){button{min-height:44px}}
.empty{padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--bg1);color:var(--dim)}
.err{padding:12px;border:1px solid var(--bad);border-radius:10px;background:var(--bg1);color:var(--bad);font-size:12px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Deploy Approval Gate</h1>
      <div id="sub" class="sub mono">Loading…</div>
    </div>
  </header>
  <div id="banner"></div>
  <section>
    <h2 class="mono">Pending approvals</h2>
    <div id="pending" class="list"></div>
  </section>
  <section>
    <h2 class="mono">Audit history</h2>
    <div id="history" class="list"></div>
  </section>
</div>
<script>
const $ = (id) => document.getElementById(id);
let uiError = '';
function applyTheme(t){if(t==='dark'||t==='light')document.documentElement.dataset.theme=t;}
window.addEventListener('message',(ev)=>{
  if(ev.source !== window.parent) return;
  const m=ev.data;if(!m||m.vh!==1)return;
  if(m.ok&&m.result&&m.result.theme)applyTheme(m.result.theme);
  if(m.event==='host.themeChanged'&&m.params&&m.params.theme)applyTheme(m.params.theme);
});
if(window.parent&&window.parent!==window){
  window.parent.postMessage({vh:1,id:'hello',method:'host.hello',params:{}},'*');
  window.parent.postMessage({vh:1,id:'theme',method:'host.theme.subscribe',params:{}},'*');
}
function el(tag, props, children){
  const n = document.createElement(tag);
  if(props) for(const [k,v] of Object.entries(props)){
    if(k==='className') n.className = v;
    else if(k==='textContent') n.textContent = v;
    else if(k.startsWith('on')) n.addEventListener(k.slice(2).toLowerCase(), v);
    else n.setAttribute(k, v);
  }
  if(children) for(const c of children) if(c) n.appendChild(c);
  return n;
}
function setBanner(msg){
  uiError = msg || '';
  $('banner').replaceChildren();
  if(uiError) $('banner').appendChild(el('div', {className:'err mono', textContent: uiError}));
}
async function decide(id, decision){
  const r = await fetch('/api/requests/' + encodeURIComponent(id) + '/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision }),
  });
  if(!r.ok){ setBanner('Decision failed (HTTP ' + r.status + '). Open via Very Happy or set GATE_INSECURE_LOCAL=1 for direct preview.'); return; }
  setBanner('');
  await load();
}
function cardOf(r){
  const kids = [
    el('div', {className:'row'}, [
      el('div', {className:'title', textContent: r.title}),
      el('span', {className:'pill mono ' + (r.status === 'pending' ? r.risk : r.status), textContent: r.status === 'pending' ? (r.environment + ' · ' + r.risk + ' risk') : r.status}),
    ]),
    r.summary ? el('div', {className:'summary', textContent: r.summary}) : null,
    el('div', {className:'meta mono', textContent: [
      'id ' + r.id,
      'env ' + r.environment,
      r.actor ? 'by ' + r.actor : '',
      r.status === 'pending'
        ? 'expires ' + new Date(r.expiresAt).toLocaleTimeString()
        : (r.decidedBy ? 'decided by ' + r.decidedBy + ' via ' + r.source : 'closed') + ' at ' + new Date(r.decidedAt || r.expiresAt).toLocaleTimeString(),
    ].filter(Boolean).join(' · ')}),
  ];
  if(r.status === 'pending'){
    kids.push(el('div', {className:'actions'}, [
      el('button', {type:'button', className:'primary', textContent:'Approve', onClick: () => decide(r.id, 'approve')}),
      el('button', {type:'button', className:'danger', textContent:'Reject', onClick: () => decide(r.id, 'reject')}),
    ]));
  }
  return el('article', {className:'card'}, kids);
}
function render(s){
  setBanner(uiError);
  const pending = s.requests.filter((r) => r.status === 'pending');
  const history = s.requests.filter((r) => r.status !== 'pending');
  $('sub').textContent = pending.length + ' pending · ' + history.length + ' recorded';
  const pEl = $('pending'), hEl = $('history');
  pEl.replaceChildren(); hEl.replaceChildren();
  if(!pending.length) pEl.appendChild(el('div', {className:'empty', textContent:'No pending approval requests.'}));
  else for(const r of pending) pEl.appendChild(cardOf(r));
  if(!history.length) hEl.appendChild(el('div', {className:'empty', textContent:'No completed decisions yet.'}));
  else for(const r of history) hEl.appendChild(cardOf(r));
}
async function load(){
  const r = await fetch('/api/requests');
  if(r.ok){ setBanner(''); render(await r.json()); }
  else setBanner('Unable to load approvals (HTTP ' + r.status + '). Open via Very Happy or set GATE_INSECURE_LOCAL=1 for direct preview.');
}
load();
setInterval(() => { if(!document.hidden) load(); }, 4000);
</script>
</body>
</html>`;

export function createApp(options = {}) {
    const homeDir = options.happyHomeDir ?? process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy');
    const pluginDir = join(homeDir, 'plugins', 'deploy-approval-gate');
    // Keep plugin-owned files outside daemon-managed `~/.happy/plugins/<id>/`.
    const defaultTokenFile = join(homeDir, 'plugin-data', 'deploy-approval-gate', 'caller.token');
    const insecureLocal = options.insecureLocal ?? process.env.GATE_INSECURE_LOCAL === '1';
    const auditLogPath = options.auditLogPath ?? process.env.GATE_AUDIT_LOG ?? null;
    const callerToken = options.callerToken
        ?? process.env.GATE_CALLER_TOKEN
        ?? ensureCallerToken(options.callerTokenFile ?? process.env.GATE_CALLER_TOKEN_FILE ?? defaultTokenFile);
    const fetchImpl = options.fetchImpl ?? fetch;
    const nowImpl = options.now ?? (() => Date.now());

    const readText = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
    const readRuntime = () => {
        if (options.apiBase) return { api: options.apiBase, state: 'enabled' };
        try { return JSON.parse(readFileSync(join(pluginDir, 'runtime.json'), 'utf8')); } catch {}
        if (process.env.VH_PLUGIN_API) return { api: process.env.VH_PLUGIN_API, state: 'enabled' };
        return null;
    };
    const token = () => options.token ?? readText(process.env.VH_PLUGIN_TOKEN_FILE || join(pluginDir, 'token'));
    const signingKey = () => {
        if (options.signingKey) return options.signingKey;
        const t = readText(process.env.VH_PLUGIN_SECRET_FILE || join(pluginDir, 'secret'));
        try { return t ? decodeSecret(t) : null; } catch { return null; }
    };

    /** @type {Map<string, any>} */
    const requests = new Map();
    const seenEvents = new Map();
    const inFlightEvents = new Map();
    const pruneSeen = (now) => { for (const [k, t] of seenEvents) if (now - t > DEDUPE_TTL_MS) seenEvents.delete(k); };
    const hasSeen = (id) => { const now = Date.now(); pruneSeen(now); return seenEvents.has(id); };
    const markSeen = (id) => { const now = Date.now(); pruneSeen(now); seenEvents.set(id, now); };

    function appendAudit(record) {
        if (!auditLogPath) return;
        const abs = resolve(auditLogPath);
        ensureParentExists(dirname(abs));
        assertNotSymlink(abs);
        const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | (fsConstants.O_NOFOLLOW ?? 0);
        const fd = openSync(abs, flags, 0o600);
        try {
            writeSync(fd, `${JSON.stringify(record)}\n`);
        } finally {
            closeSync(fd);
        }
        if (process.platform !== 'win32') chmodSync(abs, 0o600);
    }

    function pruneHistory() {
        if (requests.size <= MAX_RECORDS) return;
        const completed = [...requests.values()]
            .filter((r) => r.status !== 'pending')
            .sort((a, b) => (a.decidedAt ?? a.createdAt) - (b.decidedAt ?? b.createdAt));
        while (requests.size > MAX_RECORDS && completed.length > 0) {
            const oldest = completed.shift();
            if (oldest) requests.delete(oldest.id);
        }
    }

    async function vh(method, path, body) {
        const rt = readRuntime();
        const tok = token();
        if (!rt?.api || !tok || (rt.state && !ACTIVE_STATES.has(rt.state))) {
            return { status: 0, body: { error: 'inactive' } };
        }
        try {
            const res = await fetchImpl(rt.api + path, {
                method,
                headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
            const json = await res.json().catch(() => ({}));
            return { status: res.status, body: json };
        } catch (err) {
            return { status: 0, body: { error: err.message } };
        }
    }

    async function expireStale() {
        const now = nowImpl();
        let changed = false;
        for (const rec of requests.values()) {
            if (rec.status === 'pending' && now >= rec.expiresAt) {
                const next = { ...rec, status: 'expired', decidedAt: now, source: 'timeout' };
                appendAudit(next);
                Object.assign(rec, next);
                changed = true;
                await vh('DELETE', `/decisions/${encodeURIComponent(`gate:${rec.id}`)}`, { outcome: 'superseded', note: 'Approval request expired.' });
            }
        }
        if (changed) {
            pruneHistory();
            await publishBadge();
        }
    }

    async function publishBadge() {
        let pending = 0;
        for (const rec of requests.values()) if (rec.status === 'pending') pending++;
        await vh('PUT', '/badge', {
            count: pending > 0 ? Math.min(9999, pending) : null,
            tone: pending > 0 ? 'attention' : 'default',
            label: cleanText(pending > 0 ? `${Math.min(9999, pending)} pending` : 'No approvals', 16),
        });
    }

    async function submitRequest(input) {
        await expireStale();
        if (!isPlainObject(input)) throw Object.assign(new Error('invalid_request'), { status: 400 });
        const title = cleanText(input.title, 100);
        if (!title) throw Object.assign(new Error('title is required'), { status: 400 });
        const id = /^[a-zA-Z0-9_-]{3,48}$/.test(String(input.id ?? '')) ? String(input.id) : `req_${randomUUID().slice(0, 8)}`;
        if (requests.has(id)) throw Object.assign(new Error('duplicate request id'), { status: 409 });
        const risk = ALLOWED_RISKS.has(input.risk) ? input.risk : 'medium';
        const environment = cleanText(input.environment, 32) || 'production';
        const summary = cleanMultiline(input.summary, 1500);
        const actor = cleanText(input.actor, 60);
        const rawTtl = Number(input.ttlSec);
        const ttlSec = Number.isFinite(rawTtl) ? Math.min(86400, Math.max(10, Math.round(rawTtl))) : 900;
        const createdAt = nowImpl();
        const record = {
            id,
            title,
            summary,
            environment,
            risk,
            actor,
            status: 'pending',
            createdAt,
            expiresAt: createdAt + ttlSec * 1000,
            decidedAt: null,
            decidedBy: null,
            source: null,
            eventId: null,
        };
        appendAudit(record);
        requests.set(id, record);
        pruneHistory();

        const bodyMd = trimUtf8Bytes([
            `**Risk:** \`${risk}\` · **Request:** \`${id}\`${actor ? ` · **By:** ${actor}` : ''}`,
            summary || 'Waiting for human approval before continuing.',
        ].join('\n\n'), 7800);
        const cardRes = await vh('POST', '/decisions', {
            key: `gate:${id}`,
            kind: 'choice',
            title: cleanText(`[${environment}] ${title}`, 120),
            bodyMd,
            options: [
                { id: 'approve', label: 'Approve', style: 'primary' },
                { id: 'reject', label: 'Reject', style: 'danger' },
            ],
            panelPath: '/',
        });
        await publishBadge();
        return {
            record,
            delivered: cardRes.status === 200 || cardRes.status === 201,
            queued: cardRes.status === 503 && cardRes.body?.queued === true,
        };
    }

    async function decideRequest(id, decision, { source, eventId = null }) {
        await expireStale();
        const rec = requests.get(id);
        if (!rec) return { error: 'not_found', status: 404 };
        if (rec.status !== 'pending') return { error: 'already_decided', status: 409, record: rec };
        if (decision !== 'approve' && decision !== 'reject') return { error: 'invalid_decision', status: 400 };
        const next = {
            ...rec,
            status: decision === 'approve' ? 'approved' : 'rejected',
            decidedAt: nowImpl(),
            decidedBy: 'owner',
            source,
            eventId,
        };
        appendAudit(next);
        Object.assign(rec, next);
        pruneHistory();
        await vh('DELETE', `/decisions/${encodeURIComponent(`gate:${id}`)}`, { outcome: 'done', note: `${rec.status} via ${source}` });
        await publishBadge();
        return { status: 200, record: rec };
    }

    function listRequests() {
        return [...requests.values()].sort((a, b) => b.createdAt - a.createdAt);
    }

    async function handleEvent(event) {
        if (event.type === 'decision.responded') {
            const { key, action, choice } = event.data ?? {};
            if (typeof key === 'string' && key.startsWith('gate:')) {
                const id = key.slice(5);
                if (action === 'choose' && (choice === 'approve' || choice === 'reject')) {
                    const out = await decideRequest(id, choice, { source: 'decision_card', eventId: event.id });
                    if (out.status === 404) {
                        await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'superseded', note: 'Approval request no longer in memory.' });
                    }
                } else {
                    await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'dropped' });
                }
            }
        } else if (event.type === 'install.changed') {
            if (ACTIVE_STATES.has(event.data?.state)) await publishBadge();
        }
    }

    function isValidCaller(req) {
        const auth = String(req.headers.authorization ?? '');
        const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        return safeEqual(bearer, callerToken);
    }

    function isAuthorizedReader(req, raw) {
        if (insecureLocal || isValidCaller(req)) return true;
        return verifyRequest({ key: signingKey(), method: req.method ?? 'GET', pathWithQuery: req.url ?? '/', headers: req.headers, body: raw });
    }

    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const path = url.pathname;
            const raw = await readBody(req);

            if (req.method === 'POST' && path === '/vh/callback') {
                if (!verifyEvent({ key: signingKey(), headers: req.headers, rawBody: raw })) {
                    return send(res, 401, { error: 'bad_signature' });
                }
                let event;
                try { event = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(event)) return send(res, 400, { error: 'invalid_json' });
                const eventId = String(req.headers['x-vh-event-id'] || event.id || '');
                if (eventId && !hasSeen(eventId)) {
                    let pending = inFlightEvents.get(eventId);
                    if (!pending) {
                        pending = (async () => {
                            await handleEvent({ ...event, id: event.id || eventId });
                            markSeen(eventId);
                        })();
                        inFlightEvents.set(eventId, pending);
                        pending.finally(() => { inFlightEvents.delete(eventId); }).catch(() => {});
                    }
                    await pending;
                }
                return send(res, 200, { ok: true });
            }

            if (req.method === 'GET' && path === '/') return send(res, 200, PANEL_HTML, 'text/html; charset=utf-8');

            if (req.method === 'POST' && path === '/api/requests') {
                if (!isValidCaller(req)) return send(res, 401, { error: 'caller_token_required' });
                let body;
                try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid_json' }); }
                const { record, delivered, queued } = await submitRequest(body);
                return send(res, 201, { request: record, delivered, queued });
            }

            const decideMatch = req.method === 'POST' ? path.match(/^\/api\/requests\/([^/]+)\/decide$/) : null;
            if (decideMatch) {
                if (!insecureLocal) {
                    const ok = verifyRequest({ key: signingKey(), method: req.method, pathWithQuery: req.url ?? '/', headers: req.headers, body: raw });
                    if (!ok) return send(res, 401, { error: 'unsigned_request' });
                }
                const id = safeDecode(decideMatch[1]);
                if (!id) return send(res, 400, { error: 'invalid_request' });
                let body;
                try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(body)) return send(res, 400, { error: 'invalid_json' });
                const out = await decideRequest(id, body.decision, { source: 'panel' });
                return send(res, out.status, out.record ? { request: out.record } : { error: out.error });
            }

            if (req.method === 'GET' && path === '/api/requests') {
                if (!isAuthorizedReader(req, raw)) return send(res, 401, { error: 'unauthorized' });
                await expireStale();
                return send(res, 200, { requests: listRequests() });
            }

            const getMatch = req.method === 'GET' ? path.match(/^\/api\/requests\/([^/]+)$/) : null;
            if (getMatch) {
                if (!isAuthorizedReader(req, raw)) return send(res, 401, { error: 'unauthorized' });
                const id = safeDecode(getMatch[1]);
                if (!id) return send(res, 400, { error: 'invalid_request' });
                await expireStale();
                const rec = requests.get(id);
                if (!rec) return send(res, 404, { error: 'not_found' });
                return send(res, 200, { request: rec });
            }
            return send(res, 404, { error: 'not_found' });
        } catch (err) {
            if (err?.status === 413) {
                return send(res, 413, { error: 'payload_too_large' }, 'application/json', { connection: 'close' }, () => req.destroy());
            }
            if (err?.status === 400 || err?.status === 409) {
                return send(res, err.status, { error: err.message });
            }
            return send(res, 500, { error: 'internal_error' });
        }
    });

    return { server, submitRequest, decideRequest, expireStale, listRequests, callerToken, handleEvent };
}

function isDirectEntry(argv1) {
    if (!argv1) return false;
    try { return import.meta.url === pathToFileURL(realpathSync(argv1)).href; } catch { return import.meta.url === pathToFileURL(resolve(argv1)).href; }
}

if (isDirectEntry(process.argv[1])) {
    const rawPort = Number(process.env.GATE_PORT ?? 4313);
    const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 4313;
    const app = createApp();
    app.server.listen(port, '127.0.0.1', () => {
        if (process.env.VH_PLUGIN_MANAGED === '1') process.send?.('listening');
        console.log(`Deploy Approval Gate listening on http://127.0.0.1:${port}`);
        console.log('Caller scripts authenticate with Bearer token from GATE_CALLER_TOKEN or ~/.happy/plugin-data/deploy-approval-gate/caller.token');
        const timer = setInterval(() => { app.expireStale().catch((err) => console.warn('[gate] expireStale failed:', err.message)); }, 10_000);
        timer.unref();
    });
}
