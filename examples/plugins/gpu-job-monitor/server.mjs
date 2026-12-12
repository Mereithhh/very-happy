// GPU & Job Monitor: zero-dependency Very Happy plugin (vh-plugin/v1).
// Reads `nvidia-smi` (or falls back to host CPU/RAM / GPU_MONITOR_DEMO=1), serves a
// mobile-first telemetry panel with SVG utilization sparklines, and pushes Needs-you
// alert cards on VRAM/temperature spikes or watched PID exit.
// Run: node server.mjs   (Node 20+). See README.md.

import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, freemem, homedir, hostname, loadavg, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { decodeSecret, verifyEvent, verifyRequest } from './verify.mjs';

const execFileAsync = promisify(execFile);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_HISTORY = 30;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const ACTIVE_STATES = new Set(['enabled', 'update_pending']);
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const PANEL_CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'";

export function cleanText(value, maxChars) {
    return String(value ?? '').replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

export function parseNvidiaGpuCsv(csv) {
    return String(csv ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const parts = line.split(',').map((s) => s.trim());
            const memUsedMiB = Math.max(0, Math.round(Number(parts[3]) || 0));
            const memTotalMiB = Math.max(1, Math.round(Number(parts[4]) || 1));
            const utilPct = Math.min(100, Math.max(0, Math.round(Number(parts[2]) || 0)));
            const memPct = Math.min(100, Math.max(0, Math.round((memUsedMiB / memTotalMiB) * 100)));
            return {
                index: Math.max(0, Math.round(Number(parts[0]) || 0)),
                name: cleanText(parts[1], 60) || 'GPU',
                utilPct,
                memUsedMiB,
                memTotalMiB,
                memPct,
                tempC: Math.round(Number(parts[5]) || 0),
                powerW: Number.isFinite(Number(parts[6])) ? Math.round(Number(parts[6])) : null,
            };
        });
}

export function parseNvidiaProcCsv(csv) {
    return String(csv ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const parts = line.split(',').map((s) => s.trim());
            return {
                pid: Math.round(Number(parts[0]) || 0),
                name: cleanText(parts[1], 80) || 'process',
                memUsedMiB: Math.max(0, Math.round(Number(parts[2]) || 0)),
            };
        })
        .filter((p) => p.pid > 0);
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

function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const PANEL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GPU &amp; Job Monitor</title>
<style>
:root{--bg:#fafaf8;--bg1:#f1f1ed;--bg2:#e8e8e2;--ink:#181816;--dim:#55554f;--faint:#76766e;--line:rgba(24,24,22,.12);--ok:#167d70;--warn:#9a6700;--bad:#c93c37;--btn:#181816;--btnInk:#fafaf8}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}}
:root[data-theme=dark]{--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}
*{box-sizing:border-box}
body{margin:0;padding:18px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"IBM Plex Sans",system-ui,sans-serif;background:var(--bg);color:var(--ink)}
.mono{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:880px;margin:0 auto;display:grid;gap:14px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding-bottom:12px;border-bottom:1px solid var(--line)}
h1{margin:0;font-size:18px;letter-spacing:-.02em}
.sub{color:var(--faint);font-size:12px}
.bar{display:flex;flex-wrap:wrap;gap:8px}
button{min-height:40px;padding:0 13px;border-radius:8px;border:1px solid var(--line);background:var(--bg1);color:var(--ink);font:inherit;font-size:13px;cursor:pointer}
button.primary{border-color:transparent;background:var(--btn);color:var(--btnInk);font-weight:600}
@media(pointer:coarse){button{min-height:44px}}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.card{padding:14px;border:1px solid var(--line);border-radius:10px;background:var(--bg1);display:grid;gap:10px}
.row{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.label{font-size:12px;color:var(--dim)}
.val{font-weight:600;font-size:15px}
.track{height:6px;border-radius:999px;background:var(--bg2);overflow:hidden}
.fill{height:100%;background:var(--ok)}
.fill.warn{background:var(--warn)}
.fill.bad{background:var(--bad)}
svg.spark{width:100%;height:42px;display:block}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line)}
th{color:var(--faint);font-weight:600}
.tag{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;border:1px solid var(--line);color:var(--dim)}
.tag.alert{color:var(--bad);border-color:var(--bad)}
.err{padding:12px;border:1px solid var(--bad);border-radius:10px;background:var(--bg1);color:var(--bad);font-size:12px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>GPU &amp; Job Monitor</h1>
      <div id="sub" class="sub mono">Loading…</div>
    </div>
    <div class="bar">
      <button id="snooze" type="button">Snooze alerts 30m</button>
      <button id="refresh" class="primary" type="button">Sample now</button>
    </div>
  </header>
  <div id="banner"></div>
  <div id="gpus" class="grid"></div>
  <section class="card">
    <div class="row"><strong>Host &amp; active compute processes</strong><span id="hostMeta" class="sub mono"></span></div>
    <div id="procs"></div>
  </section>
</div>
<script>
const $ = (id) => document.getElementById(id);
let uiError = '';
function applyTheme(t){if(t==='dark'||t==='light')document.documentElement.dataset.theme=t;}
window.addEventListener('message',(ev)=>{
  if(ev.source !== window.parent) return;
  const m=ev.data; if(!m||m.vh!==1)return;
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
    else if(k==='style') Object.assign(n.style, v);
    else n.setAttribute(k, v);
  }
  if(children) for(const c of children) if(c) n.appendChild(c);
  return n;
}
function sparkSvg(series){
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('viewBox', '0 0 240 42');
  const data = (series && series.length ? series : [0]);
  const vals = data.length === 1 ? [data[0], data[0]] : data;
  const pts = vals.map((v, i, arr) => {
    const x = Math.round((i / (arr.length - 1)) * 236) + 2;
    const y = Math.round(38 - (Math.min(100, Math.max(0, Number(v) || 0)) / 100) * 34);
    return x + ',' + y;
  }).join(' ');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-opacity', '0.75');
  line.setAttribute('stroke-width', '2');
  line.setAttribute('points', pts);
  svg.appendChild(line);
  return svg;
}
function setBanner(msg){
  uiError = msg || '';
  $('banner').replaceChildren();
  if(uiError) $('banner').appendChild(el('div', {className:'err mono', textContent: uiError}));
}
function render(s){
  setBanner(uiError);
  const snoozed = s.snoozedUntil && Date.now() < s.snoozedUntil;
  $('sub').textContent = s.host.name + ' · ' + s.source + ' · sampled ' + (s.updatedAt ? new Date(s.updatedAt).toLocaleTimeString() : 'never') + (snoozed ? ' · snoozed' : '');
  $('hostMeta').textContent = 'load ' + s.host.load1.toFixed(2) + ' / ' + s.host.cpuCount + ' cores · RAM ' + s.host.ramPct + '% (' + s.host.ramUsedGiB + '/' + s.host.ramTotalGiB + ' GiB)';
  const gpus = $('gpus');
  gpus.replaceChildren();
  if(!s.gpus.length){
    gpus.appendChild(el('article', {className:'card'}, [
      el('div', {className:'row'}, [el('strong', {textContent:'Host CPU & Memory'}), el('span', {className:'tag mono', textContent:'no nvidia-smi'})]),
      el('div', {className:'row'}, [el('span', {className:'label', textContent:'RAM utilization'}), el('span', {className:'val mono', textContent: s.host.ramPct + '%'})]),
      el('div', {className:'track'}, [el('div', {className:'fill' + (s.host.ramPct >= 90 ? ' bad' : s.host.ramPct >= 75 ? ' warn' : ''), style:{width: s.host.ramPct + '%'}})]),
      sparkSvg(s.history.host || []),
    ]));
  } else {
    for(const g of s.gpus){
      const hot = g.tempC >= s.thresholds.tempC || g.memPct >= s.thresholds.vramPct;
      gpus.appendChild(el('article', {className:'card'}, [
        el('div', {className:'row'}, [
          el('strong', {textContent: 'GPU ' + g.index + ' · ' + g.name}),
          el('span', {className:'tag mono' + (hot ? ' alert' : ''), textContent: g.tempC + '°C' + (g.powerW !== null ? ' · ' + g.powerW + 'W' : '')}),
        ]),
        el('div', {className:'row'}, [el('span', {className:'label', textContent:'Compute utilization'}), el('span', {className:'val mono', textContent: g.utilPct + '%'})]),
        el('div', {className:'track'}, [el('div', {className:'fill', style:{width: g.utilPct + '%'}})]),
        el('div', {className:'row'}, [el('span', {className:'label', textContent:'VRAM (' + g.memUsedMiB + ' / ' + g.memTotalMiB + ' MiB)'}), el('span', {className:'val mono', textContent: g.memPct + '%'})]),
        el('div', {className:'track'}, [el('div', {className:'fill' + (g.memPct >= s.thresholds.vramPct ? ' bad' : g.memPct >= 75 ? ' warn' : ''), style:{width: g.memPct + '%'}})]),
        sparkSvg(s.history['gpu-' + g.index] || []),
      ]));
    }
  }
  const procs = $('procs');
  procs.replaceChildren();
  if(!s.processes.length){
    procs.appendChild(el('div', {className:'label', textContent: 'No active GPU compute processes reported.'}));
  } else {
    const tbl = el('table', {className:'mono'}, [
      el('thead', null, [el('tr', null, [el('th',{textContent:'PID'}), el('th',{textContent:'Process'}), el('th',{textContent:'VRAM'})])]),
      el('tbody', null, s.processes.map((p) => el('tr', null, [
        el('td', {textContent: String(p.pid)}),
        el('td', {textContent: p.name}),
        el('td', {textContent: p.memUsedMiB + ' MiB'}),
      ]))),
    ]);
    procs.appendChild(tbl);
  }
}
async function load(){
  const r = await fetch('/api/state');
  if(r.ok){ setBanner(''); render(await r.json()); }
  else setBanner('Unable to load telemetry (HTTP ' + r.status + '). Open via Very Happy or set GPU_MONITOR_INSECURE_LOCAL=1 for direct preview.');
}
$('refresh').onclick = async () => {
  const r = await fetch('/api/refresh', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'});
  if(r.ok){ setBanner(''); render(await r.json()); }
  else setBanner('Sample failed (HTTP ' + r.status + ').');
};
$('snooze').onclick = async () => {
  const r = await fetch('/api/snooze', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({minutes:30})});
  if(r.ok){ setBanner(''); render(await r.json()); }
  else setBanner('Snooze failed (HTTP ' + r.status + ').');
};
load();
setInterval(() => { if(!document.hidden) load(); }, 10000);
</script>
</body>
</html>`;

export function createApp(options = {}) {
    const homeDir = options.happyHomeDir ?? process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy');
    const pluginDir = join(homeDir, 'plugins', 'gpu-job-monitor');
    const demo = options.demo ?? process.env.GPU_MONITOR_DEMO === '1';
    const insecureLocal = options.insecureLocal ?? process.env.GPU_MONITOR_INSECURE_LOCAL === '1';
    const rawVram = Number(options.vramAlertPct ?? process.env.GPU_VRAM_ALERT_PCT ?? 92);
    const vramAlertPct = Number.isFinite(rawVram) ? Math.min(100, Math.max(1, rawVram)) : 92;
    const rawTemp = Number(options.tempAlertC ?? process.env.GPU_TEMP_ALERT_C ?? 85);
    const tempAlertC = Number.isFinite(rawTemp) ? Math.min(150, Math.max(20, rawTemp)) : 85;
    const rawPid = options.watchPid !== undefined ? Number(options.watchPid) : (process.env.GPU_WATCH_PID ? Number(process.env.GPU_WATCH_PID) : null);
    const watchPid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    const fetchImpl = options.fetchImpl ?? fetch;
    const execFileImpl = options.execFileImpl ?? execFileAsync;
    const isPidAlive = options.isPidAlive ?? ((pid) => {
        try { process.kill(pid, 0); return true; }
        catch (err) { return err?.code === 'EPERM'; }
    });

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

    const state = {
        source: demo ? 'demo' : 'host',
        gpus: [],
        processes: [],
        host: { name: cleanText(hostname(), 60) || 'host', cpuCount: cpus().length, load1: 0, ramUsedGiB: 0, ramTotalGiB: 0, ramPct: 0 },
        history: {},
        activeAlerts: new Set(),
        ackedAlerts: new Set(),
        snoozedUntil: 0,
        watchPidSeenAlive: false,
        watchPidExited: false,
        updatedAt: null,
        tick: 0,
    };
    const seenEvents = new Map();
    const inFlightEvents = new Map();
    const pruneSeen = (now) => { for (const [k, t] of seenEvents) if (now - t > DEDUPE_TTL_MS) seenEvents.delete(k); };
    const hasSeen = (id) => { const now = Date.now(); pruneSeen(now); return seenEvents.has(id); };
    const markSeen = (id) => { const now = Date.now(); pruneSeen(now); seenEvents.set(id, now); };

    function pushHistory(key, value) {
        const arr = state.history[key] ?? [];
        arr.push(value);
        if (arr.length > MAX_HISTORY) arr.shift();
        state.history[key] = arr;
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

    const deliveredOrQueued = (res) => res.status === 200 || res.status === 201 || (res.status === 503 && res.body?.queued === true);

    async function readTelemetry() {
        const tot = totalmem();
        const free = freemem();
        const used = Math.max(0, tot - free);
        state.host = {
            name: cleanText(hostname(), 60) || 'host',
            cpuCount: Math.max(1, cpus().length),
            load1: loadavg()[0] ?? 0,
            ramUsedGiB: Number((used / (1024 ** 3)).toFixed(1)),
            ramTotalGiB: Number((tot / (1024 ** 3)).toFixed(1)),
            ramPct: Math.min(100, Math.max(0, Math.round((used / Math.max(1, tot)) * 100))),
        };
        pushHistory('host', state.host.ramPct);

        if (demo) {
            state.tick++;
            state.source = 'demo (2× H100)';
            const wave = Math.round(Math.sin(state.tick * 0.7) * 6);
            state.gpus = [
                { index: 0, name: 'NVIDIA H100 80GB HBM3', utilPct: 94 + Math.min(5, wave), memUsedMiB: 75800, memTotalMiB: 81559, memPct: 93, tempC: 74, powerW: 612 },
                { index: 1, name: 'NVIDIA H100 80GB HBM3', utilPct: 86 - Math.min(5, wave), memUsedMiB: 64200, memTotalMiB: 81559, memPct: 79, tempC: 69, powerW: 540 },
            ];
            state.processes = [
                { pid: 41820, name: 'python3 train_sft.py --rank 0', memUsedMiB: 74900 },
                { pid: 41821, name: 'python3 train_sft.py --rank 1', memUsedMiB: 63400 },
            ];
            for (const g of state.gpus) pushHistory(`gpu-${g.index}`, g.utilPct);
            return;
        }

        try {
            const gpuOut = await execFileImpl('nvidia-smi', [
                '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
                '--format=csv,noheader,nounits',
            ], { timeout: 5000 });
            state.gpus = parseNvidiaGpuCsv(gpuOut.stdout);
            state.source = 'nvidia-smi';
            for (const g of state.gpus) pushHistory(`gpu-${g.index}`, g.utilPct);
            try {
                const procOut = await execFileImpl('nvidia-smi', [
                    '--query-compute-apps=pid,process_name,used_memory',
                    '--format=csv,noheader,nounits',
                ], { timeout: 5000 });
                state.processes = parseNvidiaProcCsv(procOut.stdout);
            } catch {
                state.processes = [];
            }
        } catch {
            state.gpus = [];
            state.processes = [];
            state.source = 'host CPU/RAM';
        }
    }

    async function evaluateAndPublish() {
        const now = Date.now();
        const snoozed = now < state.snoozedUntil;
        const currentAlerts = [];

        for (const g of state.gpus) {
            if (g.memPct >= vramAlertPct) {
                currentAlerts.push({ key: `gpu-vram:${g.index}`, title: cleanText(`GPU ${g.index} VRAM at ${g.memPct}% (${g.memUsedMiB}/${g.memTotalMiB} MiB)`, 120), body: `**${g.name}** crossed the ${vramAlertPct}% VRAM threshold on \`${state.host.name}\`.` });
            }
            if (g.tempC >= tempAlertC) {
                currentAlerts.push({ key: `gpu-temp:${g.index}`, title: cleanText(`GPU ${g.index} temperature ${g.tempC}°C`, 120), body: `**${g.name}** crossed ${tempAlertC}°C on \`${state.host.name}\`.` });
            }
        }

        if (watchPid) {
            const alive = isPidAlive(watchPid);
            if (alive) state.watchPidSeenAlive = true;
            else if (state.watchPidSeenAlive) {
                state.watchPidExited = true;
                currentAlerts.push({ key: `pid-exit:${watchPid}`, title: cleanText(`Watched PID ${watchPid} exited on ${state.host.name}`, 120), body: `Process \`${watchPid}\` is no longer running. Inspect logs in Very Happy to verify completion or OOM.` });
            }
        }

        const currentKeys = new Set(currentAlerts.map((a) => a.key));
        // Clear resolved alerts so future spikes alert cleanly.
        for (const key of [...state.activeAlerts]) {
            if (!currentKeys.has(key)) state.activeAlerts.delete(key);
        }
        for (const key of [...state.ackedAlerts]) {
            if (!currentKeys.has(key)) state.ackedAlerts.delete(key);
        }

        const unackedAlerts = currentAlerts.filter((a) => !state.ackedAlerts.has(a.key));
        const peakUtil = state.gpus.length ? Math.round(Math.max(...state.gpus.map((g) => g.utilPct))) : Math.round(state.host.ramPct);
        const hasAttention = !snoozed && unackedAlerts.length > 0;
        await vh('PUT', '/badge', {
            count: hasAttention ? Math.min(9999, unackedAlerts.length) : Math.min(9999, peakUtil),
            tone: hasAttention ? 'attention' : 'default',
            label: cleanText(hasAttention ? `${unackedAlerts.length} GPU alert` : `${state.gpus.length ? 'GPU' : 'RAM'} ${peakUtil}%`, 16),
        });

        if (!snoozed) {
            for (const a of unackedAlerts) {
                if (state.activeAlerts.has(a.key)) continue;
                const res = await vh('POST', '/decisions', {
                    key: a.key,
                    kind: 'choice',
                    title: a.title,
                    bodyMd: a.body,
                    options: [
                        { id: 'ack', label: 'Acknowledge', style: 'primary' },
                        { id: 'snooze', label: 'Snooze 30m', style: 'default' },
                    ],
                    panelPath: '/',
                });
                if (deliveredOrQueued(res)) state.activeAlerts.add(a.key);
            }
        }
    }

    async function sample() {
        await readTelemetry();
        state.updatedAt = new Date().toISOString();
        await evaluateAndPublish();
        return publicState();
    }

    function publicState() {
        return {
            source: state.source,
            gpus: state.gpus,
            processes: state.processes,
            host: state.host,
            history: state.history,
            thresholds: { vramPct: vramAlertPct, tempC: tempAlertC },
            snoozedUntil: state.snoozedUntil,
            updatedAt: state.updatedAt,
        };
    }

    async function handleEvent(event) {
        if (event.type === 'decision.responded') {
            const { key, action, choice } = event.data ?? {};
            if (typeof key === 'string' && key.length > 0) {
                if (action === 'choose' && choice === 'snooze') {
                    state.snoozedUntil = Date.now() + 30 * 60 * 1000;
                    state.activeAlerts.delete(key);
                } else {
                    state.ackedAlerts.add(key);
                }
                await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'done' });
                await evaluateAndPublish();
            }
        } else if (event.type === 'install.changed') {
            if (ACTIVE_STATES.has(event.data?.state)) await sample();
        }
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
                            await handleEvent(event);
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

            if (!insecureLocal) {
                const ok = verifyRequest({ key: signingKey(), method: req.method ?? 'GET', pathWithQuery: req.url ?? '/', headers: req.headers, body: raw });
                if (!ok) return send(res, 401, { error: 'unsigned_request' });
            }

            if (req.method === 'GET' && path === '/api/state') return send(res, 200, publicState());
            if (req.method === 'POST' && path === '/api/refresh') return send(res, 200, await sample());
            if (req.method === 'POST' && path === '/api/snooze') {
                let body;
                try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(body)) return send(res, 400, { error: 'invalid_json' });
                const mins = Number.isFinite(Number(body.minutes)) ? Math.min(240, Math.max(1, Number(body.minutes))) : 30;
                state.snoozedUntil = Date.now() + mins * 60 * 1000;
                await evaluateAndPublish();
                return send(res, 200, publicState());
            }
            return send(res, 404, { error: 'not_found' });
        } catch (err) {
            if (err?.status === 413) {
                return send(res, 413, { error: 'payload_too_large' }, 'application/json', { connection: 'close' }, () => req.destroy());
            }
            return send(res, 500, { error: 'internal_error' });
        }
    });

    return { server, sample, publicState, handleEvent };
}

function isDirectEntry(argv1) {
    if (!argv1) return false;
    try { return import.meta.url === pathToFileURL(realpathSync(argv1)).href; } catch { return import.meta.url === pathToFileURL(resolve(argv1)).href; }
}

if (isDirectEntry(process.argv[1])) {
    const rawPort = Number(process.env.GPU_MONITOR_PORT ?? 4312);
    const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 4312;
    const rawInterval = Number(process.env.GPU_MONITOR_INTERVAL_MS ?? 15_000);
    const intervalMs = Number.isFinite(rawInterval) ? Math.max(5_000, rawInterval) : 15_000;
    const app = createApp();
    app.server.listen(port, '127.0.0.1', () => {
        if (process.env.VH_PLUGIN_MANAGED === '1') process.send?.('listening');
        console.log(`GPU & Job Monitor listening on http://127.0.0.1:${port} (demo: ${process.env.GPU_MONITOR_DEMO === '1' ? 'on' : 'off'})`);
        app.sample().catch((err) => console.warn('[gpu-monitor] sample failed:', err.message));
        const timer = setInterval(() => { app.sample().catch((err) => console.warn('[gpu-monitor] sample failed:', err.message)); }, intervalMs);
        timer.unref();
    });
}
