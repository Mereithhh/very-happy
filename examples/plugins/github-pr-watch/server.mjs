// GitHub PR Watch: zero-dependency Very Happy plugin (vh-plugin/v1).
// Tracks open PRs & CI checks via `gh` (or PR_WATCH_DEMO=1), updates sidebar badge
// and optional session header widget, and pushes mobile decision cards on CI failure.
// Run: node server.mjs   (Node 20+). See README.md.

import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { decodeSecret, verifyEvent, verifyRequest } from './verify.mjs';

const execFileAsync = promisify(execFile);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MUTED_SHAS = 500;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const ACTIVE_STATES = new Set(['enabled', 'update_pending']);
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const PANEL_CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'";

const DEMO_PRS = [
    {
        number: 1088,
        title: 'feat(web): preserve scroll anchor across history prepend',
        headRefName: 'feat/scroll-anchor',
        headRefOid: 'a91f0c3e8b12a91f0c3e8b12a91f0c3e8b12a91f',
        url: 'https://github.com/Mereithhh/very-happy/pull/1088',
        isDraft: false,
        reviewDecision: 'APPROVED',
        updatedAt: '2026-12-10T06:40:00Z',
        statusCheckRollup: [
            { name: 'happy-web-v2 vitest', status: 'COMPLETED', conclusion: 'FAILURE' },
            { name: 'tsc --noEmit', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { name: 'design-lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
    },
    {
        number: 1091,
        title: 'fix(cli): keep Pi RPC busy until final turn settles',
        headRefName: 'fix/pi-rpc-busy',
        headRefOid: 'd42e771b9904d42e771b9904d42e771b9904d42e',
        url: 'https://github.com/Mereithhh/very-happy/pull/1091',
        isDraft: false,
        reviewDecision: 'APPROVED',
        updatedAt: '2026-12-10T07:15:00Z',
        statusCheckRollup: [
            { name: 'cli-smoke-linux', status: 'COMPLETED', conclusion: 'SUCCESS' },
            { name: 'quality gates', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
    },
    {
        number: 1095,
        title: 'docs: refresh launch landing and plugin ecosystem guides',
        headRefName: 'feat/launch-docs',
        headRefOid: '88cc10e2f10088cc10e2f10088cc10e2f10088cc',
        url: 'https://github.com/Mereithhh/very-happy/pull/1095',
        isDraft: true,
        reviewDecision: 'REVIEW_REQUIRED',
        updatedAt: '2026-12-10T08:05:00Z',
        statusCheckRollup: [
            { name: 'server-container-smoke', status: 'IN_PROGRESS', conclusion: null },
        ],
    },
];

export function cleanText(value, maxChars) {
    return String(value ?? '').replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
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

function safeHttpsUrl(value) {
    try {
        const u = new URL(String(value ?? ''));
        if (u.protocol !== 'https:' || u.username || u.password) return '';
        return u.toString();
    } catch {
        return '';
    }
}

function safeBranchName(value) {
    const cleaned = cleanText(value, 120);
    if (!cleaned || cleaned.startsWith('-') || /\s|\.\./.test(cleaned)) return '';
    return cleaned;
}

export function summarizeChecks(rollup) {
    const items = Array.isArray(rollup) ? rollup : [];
    let passed = 0;
    let failed = 0;
    let pending = 0;
    const failedNames = [];
    for (const check of items) {
        const conclusion = String(check?.conclusion ?? '').toUpperCase();
        const state = String(check?.state ?? '').toUpperCase();
        const status = String(check?.status ?? '').toUpperCase();
        const name = cleanText(check?.name ?? check?.context ?? 'check', 60) || 'check';
        if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(conclusion) || ['FAILURE', 'ERROR'].includes(state)) {
            failed++;
            if (failedNames.length < 20) failedNames.push(name);
        } else if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion) || state === 'SUCCESS') {
            passed++;
        } else if (status || state) {
            pending++;
        }
    }
    const overall = failed > 0 ? 'failing' : pending > 0 ? 'pending' : passed > 0 ? 'passing' : 'none';
    return { overall, passed, failed, pending, total: items.length, failedNames };
}

export function normalizePr(raw) {
    const checks = summarizeChecks(raw.statusCheckRollup);
    const number = Number.isInteger(Number(raw.number)) && Number(raw.number) > 0 ? Number(raw.number) : 0;
    const rawOid = String(raw.headRefOid ?? '').trim().toLowerCase();
    const fullSha = /^[0-9a-f]{40}$/.test(rawOid) ? rawOid : '';
    const sha = (fullSha || rawOid.replace(/[^0-9a-f]/g, '')).slice(0, 12);
    const branch = safeBranchName(raw.headRefName);
    const title = cleanText(raw.title, 140) || `PR #${number}`;
    return {
        number,
        title,
        branch,
        sha,
        fullSha,
        url: safeHttpsUrl(raw.url),
        isDraft: Boolean(raw.isDraft),
        reviewDecision: cleanText(raw.reviewDecision, 40),
        updatedAt: cleanText(raw.updatedAt, 40),
        checks,
        fixPrompt: cleanText(`Inspect failing CI checks on PR #${number}${branch ? ` (${branch})` : ''}, fix the root cause, re-run local tests, and push.`, 260),
    };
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
<title>GitHub PR Watch</title>
<style>
:root{--bg:#fafaf8;--bg1:#f1f1ed;--bg2:#e8e8e2;--ink:#181816;--dim:#55554f;--faint:#76766e;--line:rgba(24,24,22,.12);--ok:#167d70;--warn:#9a6700;--bad:#c93c37;--btn:#181816;--btnInk:#fafaf8}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}}
:root[data-theme=dark]{--bg:#151515;--bg1:#1a1a19;--bg2:#222220;--ink:#ecede8;--dim:#b2b4ad;--faint:#858880;--line:rgba(255,255,255,.11);--ok:#56b8a7;--warn:#e6b450;--bad:#f27470;--btn:#ecede8;--btnInk:#151515}
*{box-sizing:border-box}
body{margin:0;padding:24px clamp(16px,3vw,40px);font:14px/1.55 "IBM Plex Sans",system-ui,sans-serif;background:var(--bg);color:var(--ink);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.wrap{max-width:1040px;margin:auto}
header,.row,.top,.actions,.bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
header,.row,.top{justify-content:space-between}
header{margin-bottom:20px}
h1,h2{font-weight:600;margin:0;letter-spacing:-.025em;font-size:21px}
h2{font-size:15px;margin-top:24px;padding-bottom:10px;border-bottom:1px solid var(--line)}
.sub,.meta{color:var(--dim);font-size:12px}
.title{font-size:15px;font-weight:600;flex:1;min-width:min(100%,200px)}
.summary{white-space:pre-wrap}
.card{padding:16px 0;display:grid;gap:7px;border-bottom:1px solid var(--line)}
.pill{display:flex;gap:6px;align-items:center;font-weight:500;font-size:12px;color:var(--dim)}
.pill::before{content:"";width:7px;height:7px;background:currentColor;border-radius:50%}
.pill.high,.pill.rejected,.pill.failing,.err,button.danger{color:var(--bad)}
.pill.medium,.pill.pending{color:var(--warn)}
.pill.low,.pill.approved,.pill.passing{color:var(--ok)}
button{min-height:32px;border:0;border-radius:7px;padding:5px 12px;font-family:inherit;font-size:13px;font-weight:500;background:var(--bg1);color:var(--ink);cursor:pointer}
button:hover{background:var(--bg2)}
button:disabled{opacity:.6}
button.primary{background:var(--btn);color:var(--btnInk);font-weight:600}
:is(button,input):focus-visible{outline:2px solid var(--ok);outline-offset:2px}
#filters{gap:14px;border-bottom:1px solid var(--line)}
.tab{padding:8px 1px;border-radius:0;background:none;border-bottom:2px solid transparent;color:var(--dim)}
.tab.active{color:var(--ink);border-color:var(--ok);font-weight:600}
.empty{padding:32px 8px;text-align:center;color:var(--dim);line-height:1.8}
.err{padding:12px 0}
.promptBox{width:100%;padding:8px;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:6px}
@media(pointer:coarse){button{min-height:44px;min-width:44px}input{font-size:16px}}
@media(max-width:520px){header{align-items:flex-start}body{padding-top:16px}.actions{gap:6px}#filters{gap:8px}button{padding-inline:9px}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>GitHub PR Watch</h1>
      <div id="sub" class="sub mono">Loading…</div>
    </div>
    <div class="bar">
      <button id="refresh" class="primary" type="button">Refresh</button>
    </div>
  </header>
  <div class="bar" id="filters">
    <button class="tab active" data-filter="all" type="button">All</button>
    <button class="tab" data-filter="failing" type="button">Failing</button>
    <button class="tab" data-filter="pending" type="button">Running</button>
    <button class="tab" data-filter="passing" type="button">Passing</button>
  </div>
  <div id="banner" role="status"></div>
  <div id="list" class="list"></div>
</div>
<script>
const $ = (id) => document.getElementById(id);
let zh=navigator.language.startsWith('zh');
const tr=(en,cn)=>zh?cn:en;
let state = { prs: [], mutedShas: [], error: null, updatedAt: null, demo: false, repoDir: '' };
let filter = 'all';
let uiError = '';
let hostOrigin = '*';

function applyTheme(theme) {
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
}
window.addEventListener('message', (ev) => {
  if (ev.source !== window.parent) return;
  const m = ev.data;
  if (!m || m.vh !== 1) return;
  if (ev.origin && ev.origin !== 'null') hostOrigin = ev.origin;
  if (m.result?.locale) {zh=m.result.locale.startsWith('zh');render();}
  if (m.ok && m.result && m.result.theme) applyTheme(m.result.theme);
  if (m.event === 'host.themeChanged' && m.params && m.params.theme) applyTheme(m.params.theme);
});
if (window.parent && window.parent !== window) {
  window.parent.postMessage({ vh: 1, id: 'hello', method: 'host.hello', params: {} }, '*');
  window.parent.postMessage({ vh: 1, id: 'theme', method: 'host.theme.subscribe', params: {} }, '*');
}
function openExternal(url) {
  if (!url || !url.startsWith('https://')) return;
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ vh: 1, id: 'ext-' + Date.now(), method: 'host.openExternal', params: { url } }, hostOrigin);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function el(tag, props, children) {
  const node = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v);
  }
  if (children) for (const c of children) if (c) node.appendChild(c);
  return node;
}

function render() {
  const mode = state.demo ? tr('Demo','演示数据') : state.repoDir;
  const ts = state.updatedAt ? new Date(state.updatedAt).toLocaleTimeString() : '—';
  $('sub').textContent = mode + ' · ' + tr('Updated ','更新于 ') + ts;
  $('refresh').textContent=tr('Refresh','刷新');
  const filters={all:tr('Open','全部'),failing:tr('Failed','失败'),pending:tr('Running','运行中'),passing:tr('Passed','通过')};
  for(const b of $('filters').querySelectorAll('button')){
    const key=b.dataset.filter;
    b.textContent=filters[key]+' '+state.prs.filter(pr=>key==='all'||pr.checks.overall===key).length;
    b.setAttribute('aria-pressed',String(key===filter));
  }
  $('banner').replaceChildren();
  const msg = uiError || state.error;
  if (msg) $('banner').appendChild(el('div', { className: 'err mono', textContent: msg }));

  const muted = new Set(state.mutedShas || []);
  const shown = state.prs.filter((pr) => filter === 'all' || pr.checks.overall === filter);
  const list = $('list');
  list.replaceChildren();
  if (!shown.length) {
    list.appendChild(el('div', { className: 'empty', textContent: !state.updatedAt ? tr('Loading…','正在同步…') : state.prs.length ? tr('No pull requests match this filter.','当前筛选下没有拉取请求。') : tr('No open pull requests. New ones will appear here.','暂无打开的拉取请求。有新 PR 时会自动显示。') }));
    return;
  }
  for (const pr of shown) {
    const label = pr.checks.overall === 'failing'
      ? pr.checks.failed + tr(' failing',' 项失败')
      : pr.checks.overall === 'pending'
        ? pr.checks.pending + tr(' running',' 项运行中')
        : pr.checks.overall === 'passing'
          ? pr.checks.passed + tr(' passing',' 项通过')
          : tr('no checks','暂无检查');
    const isMuted = muted.has(pr.number + ':' + pr.sha);
    const meta = [
      '#' + pr.number,
      pr.branch,
      pr.sha,
      pr.isDraft ? 'draft' : (pr.reviewDecision || 'open').toLowerCase(),
      pr.checks.failedNames.length ? 'failed: ' + pr.checks.failedNames.join(', ') : '',
    ].filter(Boolean).join(' · ');

    let promptBox = null;
    const cardChildren = [
      el('div', { className: 'top' }, [
        el('div', { className: 'title', textContent: pr.title }),
        el('span', { className: 'pill mono ' + pr.checks.overall, textContent: label }),
      ]),
      el('div', { className: 'meta mono', textContent: meta }),
    ];
    const card = el('article', { className: 'card' }, cardChildren);

    const copyBtn = el('button', {
      type: 'button',
      textContent: tr('Copy agent fix prompt','复制修复提示词'),
      onClick: async () => {
        const ok = await copyText(pr.fixPrompt);
        if (ok) {
          copyBtn.textContent = tr('Copied prompt','已复制');
          setTimeout(() => { copyBtn.textContent = tr('Copy agent fix prompt','复制修复提示词'); }, 1600);
        } else if (!promptBox) {
          promptBox = el('input', { className: 'promptBox mono', type: 'text', readonly: 'readonly', value: pr.fixPrompt });
          card.appendChild(promptBox);
          promptBox.focus();
          promptBox.select();
          copyBtn.textContent = tr('Select & copy below','请选择下方文本复制');
        }
      },
    });
    const muteBtn = pr.checks.overall === 'failing' ? el('button', {
      type: 'button',
      textContent: isMuted ? tr('Unmute SHA','取消静音') : tr('Mute this SHA','静音此提交'),
      onClick: async () => {
        const res = await fetch('/api/mute', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ number: pr.number, sha: pr.sha, muted: !isMuted }),
        });
        if (!res.ok) { uiError = 'Action failed (HTTP ' + res.status + '). Open via Very Happy or set PR_WATCH_INSECURE_LOCAL=1 for direct preview.'; render(); return; }
        uiError = '';
        await load();
      },
    }) : null;
    const openBtn = pr.url ? el('button', {
      type: 'button',
      textContent: tr('Open on GitHub ↗','在 GitHub 打开 ↗'),
      onClick: () => openExternal(pr.url),
    }) : null;

    card.appendChild(el('div', { className: 'actions' }, [copyBtn, muteBtn, openBtn]));
    list.appendChild(card);
  }
}

async function load() {
  let res;
  try { res=await fetch('/api/state'); } catch { uiError=tr('Offline. Refresh to try again.','网络中断，请刷新重试。');render();return; }
  if (res.ok) { uiError = ''; state = await res.json(); render(); }
  else { uiError = 'Unable to load state (HTTP ' + res.status + '). Open via Very Happy or set PR_WATCH_INSECURE_LOCAL=1 for direct preview.'; render(); }
}

$('refresh').onclick = async () => {
  $('refresh').disabled = true;
  try {
    const res = await fetch('/api/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (res.ok) { uiError = ''; state = await res.json(); render(); }
    else { uiError = 'Refresh failed (HTTP ' + res.status + ').'; render(); }
  } catch { uiError=tr('Refresh failed','刷新失败');render(); } finally { $('refresh').disabled = false; }
};
for (const btn of $('filters').querySelectorAll('button')) {
  btn.onclick = () => {
    filter = btn.dataset.filter;
    for (const b of $('filters').querySelectorAll('button')) b.classList.toggle('active', b === btn);
    render();
  };
}
load();
setInterval(() => { if (!document.hidden) load(); }, 15000);
</script>
</body>
</html>`;

export function createApp(options = {}) {
    const homeDir = options.happyHomeDir ?? process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy');
    const pluginDir = join(homeDir, 'plugins', 'github-pr-watch');
    const repoDir = resolve(options.repoDir ?? process.env.PR_WATCH_DIR ?? process.cwd());
    const sessionId = options.sessionId ?? process.env.PR_WATCH_SESSION_ID ?? null;
    const demo = options.demo ?? process.env.PR_WATCH_DEMO === '1';
    const allowRerun = options.allowRerun ?? process.env.PR_WATCH_ALLOW_RERUN === '1';
    const insecureLocal = options.insecureLocal ?? process.env.PR_WATCH_INSECURE_LOCAL === '1';
    const fetchImpl = options.fetchImpl ?? fetch;
    const execFileImpl = options.execFileImpl ?? execFileAsync;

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
        prs: [],
        mutedShas: new Set(),
        alertedKeys: new Set(),
        error: null,
        updatedAt: null,
    };
    const seenEvents = new Map();
    const inFlightEvents = new Map();
    const pruneSeen = (now) => { for (const [k, t] of seenEvents) if (now - t > DEDUPE_TTL_MS) seenEvents.delete(k); };
    const hasSeen = (id) => { const now = Date.now(); pruneSeen(now); return seenEvents.has(id); };
    const markSeen = (id) => { const now = Date.now(); pruneSeen(now); seenEvents.set(id, now); };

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

    async function loadPrsFromSource() {
        if (demo) return DEMO_PRS.map(normalizePr);
        const { stdout } = await execFileImpl('gh', [
            'pr', 'list', '--state', 'open', '--limit', '20', '--json',
            'number,title,headRefName,headRefOid,url,isDraft,reviewDecision,statusCheckRollup,updatedAt',
        ], { cwd: repoDir, timeout: 10_000, maxBuffer: 2 * 1024 * 1024 });
        const parsed = JSON.parse(stdout || '[]');
        return Array.isArray(parsed) ? parsed.map(normalizePr) : [];
    }

    async function rerunFailedChecks(pr) {
        if (!allowRerun || demo || !pr) return false;
        const selector = /^[0-9a-f]{40}$/.test(pr.fullSha)
            ? `--commit=${pr.fullSha}`
            : pr.branch ? `--branch=${pr.branch}` : null;
        if (!selector) return false;
        const { stdout } = await execFileImpl('gh', [
            'run', 'list', selector, '--status=failure', '--limit=1', '--json=databaseId',
        ], { cwd: repoDir, timeout: 10_000 });
        const runs = JSON.parse(stdout || '[]');
        const id = String(runs?.[0]?.databaseId ?? '');
        if (!/^\d+$/.test(id)) return false;
        await execFileImpl('gh', ['run', 'rerun', id, '--failed'], { cwd: repoDir, timeout: 15_000 });
        return true;
    }

    async function publishState() {
        const failing = state.prs.filter((p) => p.checks.overall === 'failing' && !state.mutedShas.has(`${p.number}:${p.sha}`));
        const pendingCount = state.prs.filter((p) => p.checks.overall === 'pending').length;
        const mutedFailCount = state.prs.filter((p) => p.checks.overall === 'failing' && state.mutedShas.has(`${p.number}:${p.sha}`)).length;
        const passingCount = state.prs.filter((p) => p.checks.overall === 'passing').length;
        const rawCount = failing.length > 0 ? failing.length : state.prs.length;
        const count = rawCount > 0 ? Math.min(9999, rawCount) : null;
        await vh('PUT', '/badge', {
            count,
            tone: failing.length > 0 ? 'attention' : 'default',
            label: cleanText(failing.length > 0 ? `${failing.length} PR fail` : `${state.prs.length} open PRs`, 16),
        });

        if (sessionId) {
            const firstFail = failing[0];
            let status;
            if (firstFail) status = { label: cleanText(`PR #${firstFail.number} failing`, 24), tone: 'danger' };
            else if (pendingCount > 0) status = { label: cleanText(`${pendingCount} PR checks running`, 24), tone: 'warning' };
            else if (mutedFailCount > 0) status = { label: cleanText(`${mutedFailCount} PR fail (muted)`, 24), tone: 'neutral' };
            else if (passingCount > 0 && passingCount === state.prs.length) status = { label: cleanText(`${passingCount} PRs · green`, 24), tone: 'success' };
            else if (state.prs.length > 0) status = { label: cleanText(`${state.prs.length} open PRs`, 24), tone: 'info' };
            else status = { label: 'No open PRs', tone: 'neutral' };

            await vh('PUT', `/sessions/${encodeURIComponent(sessionId)}/widget`, {
                status,
                text: cleanText(firstFail ? `${firstFail.title} (${firstFail.checks.failedNames.join(', ') || 'CI failed'})` : `Watching ${state.prs.length} open pull request(s).`, 280),
                actions: [
                    { id: 'refresh', label: 'Refresh', style: 'primary' },
                    ...(firstFail ? [{ id: 'mute_top', label: 'Mute SHA', style: 'default' }] : []),
                ],
                panelPath: '/',
            });
        }

        for (const pr of failing) {
            const key = `pr-fail:${pr.number}:${pr.sha}`;
            if (state.alertedKeys.has(key)) continue;
            const optionsList = [
                ...(allowRerun ? [{ id: 'rerun', label: 'Rerun failed checks', style: 'primary' }] : []),
                { id: 'mute', label: 'Mute this SHA', style: 'default' },
                { id: 'ack', label: 'Got it', style: allowRerun ? 'default' : 'primary' },
            ];
            const bodyMd = trimUtf8Bytes([
                `**Branch:** \`${pr.branch || 'unknown'}\` (\`${pr.sha || 'unknown'}\`)`,
                pr.checks.failedNames.length ? `**Failing checks:** ${pr.checks.failedNames.join(', ')}` : '',
                `**Suggested agent prompt:** \`${pr.fixPrompt}\``,
            ].filter(Boolean).join('\n\n'), 7800);
            const res = await vh('POST', '/decisions', {
                key,
                kind: 'choice',
                title: cleanText(`CI failed on PR #${pr.number}: ${pr.title}`, 120) || `CI failed on PR #${pr.number}`,
                bodyMd,
                options: optionsList,
                ...(sessionId ? { sessionId } : {}),
                panelPath: '/',
            });
            if (deliveredOrQueued(res)) state.alertedKeys.add(key);
        }
    }

    async function refresh() {
        try {
            state.prs = await loadPrsFromSource();
            state.error = null;
            state.updatedAt = new Date().toISOString();
        } catch (err) {
            state.error = `gh failed: ${cleanText(err.message, 160)}`;
            state.updatedAt = new Date().toISOString();
        }
        await publishState();
        return publicState();
    }

    function publicState() {
        return {
            prs: state.prs,
            mutedShas: [...state.mutedShas],
            error: state.error,
            updatedAt: state.updatedAt,
            demo,
            repoDir: process.env.VH_PLUGIN_MANAGED === '1' ? process.env.GH_REPO : repoDir,
        };
    }

    async function handleEvent(event) {
        if (event.type === 'decision.responded') {
            const { key, action, choice } = event.data ?? {};
            if (typeof key === 'string' && key.startsWith('pr-fail:')) {
                const [, numStr, sha] = key.split(':');
                const num = Number(numStr);
                if (action === 'choose' && choice === 'mute' && num > 0 && sha) {
                    if (state.mutedShas.size >= MAX_MUTED_SHAS) state.mutedShas.delete(state.mutedShas.values().next().value);
                    state.mutedShas.add(`${num}:${sha.slice(0, 12)}`);
                    await publishState();
                } else if (action === 'choose' && choice === 'rerun' && num > 0) {
                    const pr = state.prs.find((p) => p.number === num);
                    if (pr) await rerunFailedChecks(pr).catch(() => false);
                }
                await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'done' });
            }
        } else if (event.type === 'widget.action') {
            if (event.data?.actionId === 'refresh') await refresh();
            if (event.data?.actionId === 'mute_top') {
                const top = state.prs.find((p) => p.checks.overall === 'failing' && !state.mutedShas.has(`${p.number}:${p.sha}`));
                if (top) {
                    if (state.mutedShas.size >= MAX_MUTED_SHAS) state.mutedShas.delete(state.mutedShas.values().next().value);
                    state.mutedShas.add(`${top.number}:${top.sha}`);
                    await publishState();
                }
            }
        } else if (event.type === 'install.changed') {
            if (ACTIVE_STATES.has(event.data?.state)) await refresh();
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
            if (req.method === 'POST' && path === '/api/refresh') return send(res, 200, await refresh());
            if (req.method === 'POST' && path === '/api/mute') {
                let body;
                try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(body)) return send(res, 400, { error: 'invalid_json' });
                const num = Number(body.number);
                const sha = String(body.sha ?? '').replace(/[^0-9a-fA-F]/g, '').toLowerCase().slice(0, 12);
                if (!Number.isInteger(num) || num <= 0 || !sha) return send(res, 400, { error: 'invalid_request' });
                const key = `${num}:${sha}`;
                if (body.muted) {
                    if (state.mutedShas.size >= MAX_MUTED_SHAS) state.mutedShas.delete(state.mutedShas.values().next().value);
                    state.mutedShas.add(key);
                } else {
                    state.mutedShas.delete(key);
                }
                await publishState();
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

    return { server, refresh, publishState, handleEvent, publicState };
}

function isDirectEntry(argv1) {
    if (!argv1) return false;
    try { return import.meta.url === pathToFileURL(realpathSync(argv1)).href; } catch { return import.meta.url === pathToFileURL(resolve(argv1)).href; }
}

if (isDirectEntry(process.argv[1])) {
    const rawPort = Number(process.env.PR_WATCH_PORT ?? 4311);
    const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 4311;
    const rawInterval = Number(process.env.PR_WATCH_INTERVAL_MS ?? 60_000);
    const intervalMs = Number.isFinite(rawInterval) ? Math.max(15_000, rawInterval) : 60_000;
    const app = createApp();
    app.server.listen(port, '127.0.0.1', () => {
        if (process.env.VH_PLUGIN_MANAGED === '1') process.send?.('listening');
        console.log(`GitHub PR Watch listening on http://127.0.0.1:${port} (demo: ${process.env.PR_WATCH_DEMO === '1' ? 'on' : 'off'})`);
        app.refresh().catch((err) => console.warn('[pr-watch] refresh failed:', err.message));
        const timer = setInterval(() => { app.refresh().catch((err) => console.warn('[pr-watch] refresh failed:', err.message)); }, intervalMs);
        timer.unref();
    });
}
