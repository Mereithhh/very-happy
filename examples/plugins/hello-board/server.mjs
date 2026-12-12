// Hello Board: a zero-dependency Very Happy plugin (vh-plugin/v1) that uses all
// four extension points. Run: node server.mjs   (Node 20+). See README.md.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDedupe, decodeSecret, verifyEvent, verifyRequest } from './verify.mjs';

const PORT = Number(process.env.HELLO_PORT ?? 4310);
const SESSION_ID = process.env.HELLO_SESSION_ID || null;
const PULL = process.env.HELLO_PULL === '1';
const INSECURE_LOCAL = process.env.HELLO_INSECURE_LOCAL === '1';
const DIR = join(process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy'), 'plugins', 'hello-board');

// Credentials appear only after the owner approves the install; re-read on every call (rotate-safe).
const readText = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
const apiBase = () => process.env.VH_PLUGIN_API || (() => { try { return JSON.parse(readFileSync(join(DIR, 'runtime.json'), 'utf8')).api; } catch { return null; } })();
const token = () => readText(process.env.VH_PLUGIN_TOKEN_FILE || join(DIR, 'token'));
const signingKey = () => { const t = readText(process.env.VH_PLUGIN_SECRET_FILE || join(DIR, 'secret')); try { return t ? decodeSecret(t) : null; } catch { return null; } };

let count = 0;
let label = 'Hello';

async function vh(method, path, body) {
    const base = apiBase(), tok = token();
    if (!base || !tok) return { status: 0, body: { error: 'not_approved_yet' } };
    try {
        const res = await fetch(base + path, {
            method,
            headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const json = await res.json().catch(() => ({}));
        // 503 server_unreachable + queued:true means the daemon will replay it; nothing to do.
        if (!res.ok && !json.queued) console.warn(`[vh] ${method} ${path} → ${res.status} ${json.error ?? ''}`);
        return { status: res.status, body: json };
    } catch (e) {
        console.warn(`[vh] ${method} ${path} failed: ${e.message}`);
        return { status: 0, body: { error: 'daemon_unreachable' } };
    }
}

async function publish() {
    await vh('PUT', '/badge', { count: count || null, tone: count > 0 && count % 5 === 0 ? 'attention' : 'default', label: `${label}: ${count}`.slice(0, 16) });
    if (SESSION_ID) {
        await vh('PUT', `/sessions/${encodeURIComponent(SESSION_ID)}/widget`, {
            status: { label: `count: ${count}`, tone: count % 5 === 0 && count > 0 ? 'warning' : 'info' },
            text: `${label} counter is at ${count}.`,
            actions: [{ id: 'inc', label: '+1', style: 'primary' }, { id: 'reset', label: 'Reset', style: 'danger', confirm: 'Reset the counter to 0?' }],
            panelPath: '/',
        });
    }
    if (count > 0 && count % 5 === 0) {
        await vh('POST', '/decisions', {
            key: `count:${count}`, kind: 'choice', title: `${label} reached ${count}`,
            bodyMd: 'Keep counting, or reset the counter to **0**?',
            options: [{ id: 'continue', label: 'Continue', style: 'primary' }, { id: 'reset', label: 'Reset', style: 'danger' }],
            panelPath: '/',
        });
    }
}

function setCount(n) { count = Math.max(0, n); void publish(); }

// ─── Events (push callback or pull) ───────────────────────────────────────────

const firstTime = createDedupe();
async function handleEvent(event) {
    if (event.type === 'decision.responded') {
        const { key, action, choice, text } = event.data;
        if (key.startsWith('count:') && action === 'choose' && choice === 'reset') setCount(0);
        if (key === 'label' && action === 'submit' && text) { label = text.slice(0, 40); void publish(); }
        await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'done' });
    } else if (event.type === 'widget.action') {
        if (event.data.actionId === 'inc') setCount(count + 1);
        if (event.data.actionId === 'reset') setCount(0);
    } else if (event.type === 'install.changed') {
        console.log(`[vh] install is now ${event.data.state}; grants: ${event.data.grants.join(', ')}`);
        if (event.data.state === 'enabled') void publish();
    }
}

async function pullLoop() {
    let cursor = '';
    for (;;) {
        const r = await vh('GET', `/events?wait=25${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
        if (r.status !== 200) { await new Promise(f => setTimeout(f, 5000)); continue; }
        for (const { rawBody, timestamp, signature, event } of r.body.events) {
            const ok = verifyEvent({ key: signingKey(), rawBody, headers: { 'x-vh-timestamp': String(timestamp), 'x-vh-event-id': event.id, 'x-vh-signature': signature } });
            if (ok && firstTime(event.id)) await handleEvent(event);
        }
        if (r.body.cursor && r.body.cursor !== cursor) { cursor = r.body.cursor; await vh('POST', '/events/ack', { upTo: cursor }); }
    }
}

// ─── HTTP: panel page, panel API, callback ────────────────────────────────────

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hello Board</title><style>
*{box-sizing:border-box}body{font:14px/1.6 "IBM Plex Sans",system-ui,sans-serif;margin:0;padding:clamp(28px,9vw,88px) 16px;background:var(--bg);color:var(--ink);text-align:center;overflow-wrap:anywhere}
:root{--bg:#fcfcfb;--ink:#171715;--tint:#167d70;--soft:#1717150c}
:root[data-theme=dark]{--bg:#151515;--ink:#ecede8;--tint:#56b8a7;--soft:#ffffff12}
h1{font-weight:600;font-size:22px;margin:0}.n{font-size:clamp(64px,17vw,108px);font-variant-numeric:tabular-nums;font-weight:500;letter-spacing:-.055em;line-height:1.3;margin:14px 0;color:var(--tint)}
button{font:inherit;padding:8px 16px;min-height:44px;border-radius:10px;border:0;background:var(--soft);color:inherit;cursor:pointer}
button:hover{opacity:.8}button:focus-visible{outline:2px solid var(--tint);outline-offset:2px}
#inc{background:var(--ink);color:var(--bg);min-width:112px}#ask{background:none;color:var(--tint)}
small{opacity:.72}</style></head><body>
<h1 id="label">Hello</h1><div class="n" id="n" aria-live="polite">…</div>
<button id="inc">+1</button> <button id="reset">Reset</button>
<p><button id="ask">Ask me for a label</button></p>
<p role="status" id="notice"></p><small id="seen"></small>
<script>
const $ = id=>document.getElementById(id);
const last = localStorage.getItem('hello.lastVisit');
localStorage.setItem('hello.lastVisit',String(Date.now()));
let zh=navigator.language.startsWith('zh'),busy=false;
function labels(){
  $('reset').textContent=zh?'重置':'Reset';
  $('ask').textContent=zh?'在「需要我决策」中改名':'Ask me for a label';
  $('seen').textContent=last?(zh?'上次访问 ':'Last visit ')+new Date(Number(last)).toLocaleString():(zh?'首次访问':'First visit');
}
document.documentElement.dataset.theme=matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';
window.addEventListener('message',e=>{
 if(e.source!==window.parent||e.data?.vh!==1)return;
 const theme=e.data.result?.theme||e.data.params?.theme;
 if(theme==='dark'||theme==='light')document.documentElement.dataset.theme=theme;
 if(e.data.result?.locale){zh=e.data.result.locale.startsWith('zh');labels();}
});
if(window.parent!==window)for(const method of ['host.hello','host.theme.subscribe'])window.parent.postMessage({vh:1,id:method,method,params:{}},'*');
async function call(path,body) {
 if(busy)return;
 busy=true;
 try{
  const r=await fetch(path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
  if(!r.ok)throw Error();
  if(path==='/api/ask-label'){$('notice').textContent=zh?'已请求改名，请前往决策列表。':'Check Needs you to rename the counter.';return;}
  const j=await r.json();$('n').textContent=j.count;$('label').textContent=j.label;
  if(body)$('notice').textContent='';
 }catch{$('notice').textContent=zh?'操作失败，请检查连接和权限。':'Check connection and permissions.';}
 finally{busy=false;}
}
$('inc').onclick=()=>call('/api/count',{delta:1});
$('reset').onclick=()=>call('/api/count',{reset:true});
$('ask').onclick=()=>call('/api/ask-label',{});
labels();call('/api/count');setInterval(()=>{if(!document.hidden)call('/api/count')},3000);
</script></body></html>`;

const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
        const raw = Buffer.concat(chunks);
        const path = new URL(req.url, 'http://x').pathname;

        if (req.method === 'POST' && path === '/vh/callback') {
            // Never trust "it came from loopback": any local process can reach this port.
            if (!verifyEvent({ key: signingKey(), headers: req.headers, rawBody: raw })) return send(res, 401, { error: 'bad signature' });
            const event = JSON.parse(raw.toString('utf8'));
            if (firstTime(event.id)) await handleEvent(event);
            return send(res, 200, { ok: true });
        }

        // Writes must come through Very Happy (signed), unless explicitly running without it.
        if (req.method !== 'GET' && req.method !== 'HEAD' && !INSECURE_LOCAL) {
            const ok = verifyRequest({ key: signingKey(), method: req.method, pathWithQuery: req.url, headers: req.headers, body: raw });
            if (!ok) return send(res, 401, { error: 'unsigned request' });
        }
        if (req.method === 'GET' && path === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
        if (req.method === 'GET' && path === '/api/count') return send(res, 200, { count, label });
        if (req.method === 'POST' && path === '/api/count') {
            const body = JSON.parse(raw.toString('utf8') || '{}');
            setCount(body.reset ? 0 : count + (Number(body.delta) || 0));
            return send(res, 200, { count, label });
        }
        if (req.method === 'POST' && path === '/api/ask-label') {
            await vh('POST', '/decisions', {
                key: 'label', kind: 'input', title: 'Name the counter',
                input: { placeholder: 'e.g. Coffees today', maxLength: 40 }, panelPath: '/',
            });
            return send(res, 202, { asked: true });
        }
        send(res, 404, { error: 'not found' });
    });
}).listen(PORT, '127.0.0.1', async () => {
    if (process.env.VH_PLUGIN_MANAGED === '1') process.send?.('listening');
    console.log(`Hello Board on http://127.0.0.1:${PORT} (session widget: ${SESSION_ID ?? 'off'}, events: ${PULL ? 'pull' : 'push'})`);
    const info = await vh('GET', '/info');
    if (info.status === 200) console.log(`[vh] install ${info.body.installId} ${info.body.state}; grants: ${info.body.grants.join(', ')}`);
    else console.log('[vh] not approved yet: run `very-happy plugin add ./vh-plugin.json` and approve it in the web app.');
    void publish();
    if (PULL) void pullLoop();
});
