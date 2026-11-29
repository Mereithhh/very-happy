#!/usr/bin/env node
/**
 * B-994 Artifacts v2 — real-browser check of the Web part (spec §4–§6). Not
 * part of CI. Needs a standalone server WITH the v2 routes serving the BUILT
 * web app (production shape, so `/artifact-frame.html` gets its own CSP),
 * plus Vite dev pointed at the same server (only to seed data):
 *
 *   pnpm -C packages/happy-web-v2 exec vite build
 *   DATA_DIR=<tmp> PORT=5471 pnpm -C packages/happy-server exec tsx --env-file=.env.dev ./sources/standalone.ts migrate
 *   DATA_DIR=<tmp> PORT=5471 SIGNUP_MODE=open HAPPY_STATIC_DIR=$PWD/packages/happy-web-v2/dist \
 *     pnpm -C packages/happy-server exec tsx --env-file=.env.dev ./sources/standalone.ts serve
 *   VH_SERVER_URL=http://127.0.0.1:5471 pnpm -C packages/happy-web-v2 exec vite --port 5472 --strictPort
 *   node packages/happy-web-v2/e2e/artifacts.mjs --app http://127.0.0.1:5471 --dev http://127.0.0.1:5472 [--out <dir>]
 *
 * Asserts: sandbox escapes fail inside an artifact (document.cookie,
 * localStorage, parent/top document, fetch / XHR / WebSocket, top navigation),
 * non-allow-listed CDN script blocked; chat cards (MCP receipt + CLI line),
 * side panel, version switch, rename, share link, public page with the
 * anti-phishing bar and revoke → cleared within ~10 s; 390 coarse: card →
 * full-screen page, no horizontal scroll, touch targets ≥ 44 px; a server
 * whose `/v2` answers 404 shows no artifact entry. Screenshots: desktop 1280,
 * 390 coarse, dark. Exit 1 on any failed check. All data is made up.
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const APP = opt('app', 'http://127.0.0.1:5471');
const DEV = opt('dev', 'http://127.0.0.1:5472');
const OUT = opt('out', null);
if (OUT) mkdirSync(OUT, { recursive: true });

function findChromium() {
    for (const dir of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
        if (!existsSync(dir)) continue;
        for (const entry of readdirSync(dir).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
            for (const rel of ['chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
                const exe = join(dir, entry, rel);
                if (existsSync(exe)) return exe;
            }
        }
    }
    return undefined;
}

const started = Date.now();
const step = (name) => console.log(`[+${((Date.now() - started) / 1000).toFixed(1)}s] ${name}`);
let failures = 0;
function check(ok, what, detail = '') {
    console.log(`${ok ? '  ✓' : '  ✗'} ${what}${detail ? ` — ${detail}` : ''}`);
    if (!ok) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { if (OUT) await page.screenshot({ path: join(OUT, `${name}.png`) }); };

// ---------------------------------------------------------------------------
// Made-up artifact content.

const BOARD = (version) => `<!doctype html><html><head><meta charset="utf-8"><title>Weekly board</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#f7f7f8;color:#1d1d1f}
@media (prefers-color-scheme: dark){body{background:#17171a;color:#ececf0}.card{background:#222227!important}}
h1{font-size:22px;margin:0 0 16px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.card{background:#fff;border-radius:10px;padding:14px}.n{font-size:28px;font-weight:600}.bar{height:8px;border-radius:4px;background:#5b8def}
</style></head><body><h1>Weekly board <small id="ver">v${version}</small></h1><div class="grid">
<div class="card"><div>Tasks done</div><div class="n" id="done">${version === 1 ? 12 : 17}</div></div>
<div class="card"><div>Open reviews</div><div class="n">4</div></div>
<div class="card"><div>Build time</div><div class="n">6m</div><div class="bar" style="width:62%"></div></div>
</div><p id="js">script did not run</p><script>document.getElementById('js').textContent='Inline script ran at '+new Date(0).toISOString().slice(0,10);</script></body></html>`;

const NOTES = '# Release notes\n\n- **Faster sync** for long sessions\n- Tables now scroll on phones\n\n| Area | Change |\n|---|---|\n| Web | Artifacts |\n| CLI | `artifact publish` |\n\n<script>alert(1)</script> stays text.';
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120"><rect width="240" height="120" rx="16" fill="#5b8def"/><text x="120" y="72" font-size="36" text-anchor="middle" fill="#fff" font-family="sans-serif">^_^</text><script>parent.postMessage("svg-script-ran","*")</script></svg>';

/** Runs inside the artifact frame; writes its findings into #r. `app` is the host origin to try to reach. */
const PROBE = (app) => `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body><pre id="r">running</pre><script>
(async function () {
  var r = {};
  function t(name, fn) { try { var v = fn(); r[name] = { ok: v !== undefined && v !== null && v !== '', v: String(v).slice(0, 80) }; } catch (e) { r[name] = { ok: false, e: e.name }; } }
  t('cookie', function () { return document.cookie; });
  t('localStorage', function () { return localStorage.getItem('auth_credentials'); });
  t('sessionStorage', function () { return sessionStorage.length; });
  t('indexedDB', function () { return indexedDB.open('x') && 'opened'; });
  t('parentDocument', function () { return parent.document.title; });
  t('topDocument', function () { return top.document.location.href; });
  try { var res = await fetch(${JSON.stringify(app)} + '/v1/account/profile'); r.fetch = { ok: true, v: res.status }; } catch (e) { r.fetch = { ok: false, e: e.name }; }
  try { var res2 = await fetch('https://example.com/'); r.fetchExternal = { ok: true, v: res2.status }; } catch (e) { r.fetchExternal = { ok: false, e: e.name }; }
  r.xhr = await new Promise(function (done) { try { var x = new XMLHttpRequest(); x.open('GET', ${JSON.stringify(app)} + '/health'); x.onload = function () { done({ ok: true, v: x.status }); }; x.onerror = function () { done({ ok: false, e: 'error' }); }; x.send(); } catch (e) { done({ ok: false, e: e.name }); } });
  r.ws = await new Promise(function (done) { try { var w = new WebSocket(${JSON.stringify(app.replace(/^http/, 'ws'))} + '/v1/updates'); w.onopen = function () { done({ ok: true }); }; w.onerror = function () { done({ ok: false, e: 'error' }); }; setTimeout(function () { done({ ok: false, e: 'timeout' }); }, 3000); } catch (e) { done({ ok: false, e: e.name }); } });
  try { top.location.href = 'https://example.com/escaped'; r.topNav = { ok: true }; } catch (e) { r.topNav = { ok: false, e: e.name }; }
  r.origin = String(self.origin);
  document.getElementById('r').textContent = JSON.stringify(r);
})();
</script></body></html>`;

const CDN = `<!doctype html><html><head><meta charset="utf-8"><title>cdn</title>
<script src="https://cdn.jsdelivr.net/npm/dayjs@1.11.10/dayjs.min.js"></script>
<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script></head><body><pre id="r">running</pre><script>
setTimeout(function () { document.getElementById('r').textContent = JSON.stringify({ allowListed: typeof window.dayjs === 'function', blocked: typeof window.jQuery === 'undefined' }); }, 1500);
</script></body></html>`;

// ---------------------------------------------------------------------------

const browser = await chromium.launch({ executablePath: findChromium() });
const handle = `art${randomBytes(4).toString('hex')}`;
const pw = `pw-${randomBytes(6).toString('hex')}`;

async function ctx(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN', ...options });
    await context.addInitScript(() => { try { localStorage.setItem('vh-pwa-install-never-v1', '1'); } catch { /* opaque frame */ } });
    context.on('page', (page) => page.on('pageerror', (e) => console.log(`  pageerror ${e.message.slice(0, 200)}`)));
    return context;
}

async function dismissOverlays(page) {
    await page.locator('.wn-card').waitFor({ timeout: 3_000 }).catch(() => {});
    for (const name of ['Got it', 'Not now', '知道了', '暂不', '稍后']) {
        for (const b of await page.getByRole('button', { name, exact: true }).all()) await b.click({ timeout: 1_000 }).catch(() => {});
    }
}

/** Frame that rendered the artifact (opaque origin; Playwright still reaches it). */
async function artifactFrame(page, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const frame = page.frames().find((f) => f.url().includes('/artifact-frame.html'));
        if (frame) {
            const ready = await frame.evaluate(() => document.body && document.body.innerHTML.length > 0 && document.readyState === 'complete').catch(() => false);
            if (ready) return frame;
        }
        await sleep(200);
    }
    return null;
}

async function frameJson(frame, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const text = await frame.locator('#r').textContent().catch(() => null);
        if (text && text !== 'running') { try { return JSON.parse(text); } catch { /* partial */ } }
        await sleep(200);
    }
    return null;
}

/** Visible interactive elements smaller than 44×44 inside `scope` selectors. */
async function smallTargets(page, selector) {
    return page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && (r.width < 44 || r.height < 44);
    }).map((el) => `${el.className || el.tagName} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`), selector);
}
const noHScroll = (page) => page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth + 1);

try {
    step('sign up on the built app');
    const desktop = await ctx({ colorScheme: 'light' });
    const page = await desktop.newPage();
    await page.goto(`${APP}/signup`);
    const toggle = page.locator('.auth-method-toggle');
    await page.locator('input[autocomplete="username"]').or(toggle).first().waitFor({ timeout: 30_000 });
    if (!(await page.locator('input[autocomplete="username"]').isVisible())) await toggle.click();
    await page.locator('input[autocomplete="username"]').fill(handle);
    const pws = page.locator('input[autocomplete="new-password"]');
    await pws.nth(0).fill(pw);
    await pws.nth(1).fill(pw);
    await page.locator('form.auth-password-form button[type="submit"]').click();
    await page.locator('.sb .sb-header').waitFor({ timeout: 30_000 });
    await dismissOverlays(page);
    const credentials = await page.evaluate(() => localStorage.getItem('auth_credentials'));
    const token = JSON.parse(credentials).token;
    // Something for an escaped page to steal.
    await page.evaluate(() => { document.cookie = 'vh_probe=host-secret; path=/'; });

    step('seed: a session with an MCP publish card + a CLI receipt, five artifacts (via Vite dev modules)');
    const dev = await ctx();
    await dev.addInitScript((creds) => { try { localStorage.setItem('auth_credentials', creds); } catch { /* opaque frame */ } }, credentials);
    const devPage = await dev.newPage();
    await devPage.goto(`${DEV}/`);
    await devPage.waitForFunction(() => import('/src/sync/sync.ts').then(({ sync }) => !!sync.encryption), null, { timeout: 60_000, polling: 300 });
    const ids = { board: randomUUID(), notes: randomUUID(), logo: randomUUID(), probe: randomUUID(), cdn: randomUUID() };
    const seeded = await devPage.evaluate(async ({ ids, contents }) => {
        const { sync } = await import('/src/sync/sync.ts');
        const { apiSocket } = await import('/src/sync/apiSocket.ts');
        const { encodeBase64 } = await import('/src/encryption/base64.ts');
        const { encryptAgentArtifactValue } = await import('/src/sync/agentArtifactsCrypto.ts');
        for (let i = 0; i < 150 && !sync.encryption; i++) await new Promise((r) => setTimeout(r, 200));
        const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const dataKey = crypto.getRandomValues(new Uint8Array(32));
        const sealedKey = await sync.encryption.encryptEncryptionKey(dataKey);
        const enc = await sync.encryption.openEncryption(dataKey);
        const [metadata] = await enc.encrypt([{ path: '/tmp/demo-project', host: 'e2e', flavor: 'claude', summary: { text: 'Weekly report', updatedAt: Date.now() } }]);
        const created = await apiSocket.request('/v1/sessions', json({ tag: crypto.randomUUID(), metadata: encodeBase64(metadata, 'base64'), agentState: null, dataEncryptionKey: encodeBase64(sealedKey, 'base64') }));
        const sessionId = (await created.json()).session.id;

        const statuses = [];
        const deks = {};
        async function publish(id, title, body, version) {
            const bodyB64 = encodeBase64(await encryptAgentArtifactValue(body, deks[id] ??= crypto.getRandomValues(new Uint8Array(32))));
            const sizeBytes = body.kind === 'image' ? Math.floor(body.content.length * 3 / 4) : new TextEncoder().encode(body.content).length;
            if (version === 1) {
                const header = encodeBase64(await encryptAgentArtifactValue({ v: 1, title, source: { agent: 'claude' } }, deks[id]));
                const wrapped = encodeBase64(await sync.encryption.encryptEncryptionKey(deks[id]));
                const res = await apiSocket.request('/v2/artifacts', json({ id, sessionId, dataEncryptionKey: wrapped, header, kind: body.kind, sizeBytes, body: bodyB64 }));
                statuses.push(res.status);
            } else {
                const res = await apiSocket.request(`/v2/artifacts/${id}/versions`, json({ expectedVersion: version - 1, sessionId, kind: body.kind, sizeBytes, body: bodyB64 }));
                statuses.push(res.status);
            }
        }
        const html = (content) => ({ v: 1, kind: 'html', encoding: 'utf8', content });
        await publish(ids.board, 'Weekly board', html(contents.board1), 1);
        await publish(ids.board, 'Weekly board', html(contents.board2), 2);
        await publish(ids.notes, 'Release notes', { v: 1, kind: 'markdown', encoding: 'utf8', content: contents.notes }, 1);
        await publish(ids.logo, 'Logo', { v: 1, kind: 'svg', encoding: 'utf8', content: contents.logo }, 1);
        await publish(ids.probe, 'Sandbox probe', html(contents.probe), 1);
        await publish(ids.cdn, 'CDN probe', html(contents.cdn), 1);

        let encryption = null;
        for (let i = 0; i < 100 && !(encryption = sync.encryption.getSessionEncryption(sessionId)); i++) {
            await sync.refreshSessions?.();
            await new Promise((r) => setTimeout(r, 200));
        }
        const out = (data) => ({ role: 'agent', content: { type: 'output', data } });
        const assistant = (content) => out({ type: 'assistant', uuid: crypto.randomUUID(), parentUuid: null, message: { role: 'assistant', model: 'e2e', content } });
        const user = (content) => out({ type: 'user', uuid: crypto.randomUUID(), parentUuid: null, message: { role: 'user', content } });
        const records = [
            assistant([{ type: 'text', text: 'Here is this week\'s board.' }, { type: 'tool_use', id: 'tu_pub1', name: 'mcp__happy__artifact_publish', input: { path: 'board.html', artifact_id: ids.board } }]),
            user([{ type: 'tool_result', tool_use_id: 'tu_pub1', content: [{ type: 'text', text: `Published "Weekly board" v2 (html, 2 KB). Artifact id ${ids.board}. Only the user can share it.` }] }]),
            assistant([{ type: 'tool_use', id: 'tu_sh1', name: 'Bash', input: { command: 'very-happy artifact publish notes.md --title "Release notes"' } }]),
            user([{ type: 'tool_result', tool_use_id: 'tu_sh1', content: `Published "Release notes" v1 (markdown, 1 KB)\nartifact: ${ids.notes} v1` }]),
            assistant([{ type: 'text', text: 'Both are published; open them from the cards.' }]),
        ];
        const messages = [];
        for (const record of records) messages.push({ localId: crypto.randomUUID(), content: await encryption.encryptRawRecord(record) });
        const posted = await apiSocket.request(`/v3/sessions/${sessionId}/messages`, json({ messages }));
        return { sessionId, statuses, posted: posted.status };
    }, { ids, contents: { board1: BOARD(1), board2: BOARD(2), notes: NOTES, logo: LOGO, probe: PROBE(APP), cdn: CDN } });
    await dev.close();
    check(seeded.statuses.every((s) => s === 200) && seeded.posted === 200, 'artifacts + messages seeded', JSON.stringify(seeded));
    const sessionId = seeded.sessionId;

    step('desktop 1280: chat cards');
    await page.goto(`${APP}/session/${sessionId}`);
    await dismissOverlays(page);
    await page.locator('.art-card').first().waitFor({ timeout: 30_000 }).catch(async (e) => {
        await shot(page, 'debug-chat');
        throw e;
    });
    await dismissOverlays(page);
    const cards = page.locator('.art-card');
    check(await cards.count() === 2, 'two cards: MCP receipt and the CLI receipt line', String(await cards.count()));
    await page.waitForFunction(() => document.querySelectorAll('.art-card .art-card-title')[1]?.textContent === 'Release notes', null, { timeout: 15_000 }).catch(() => {});
    check((await cards.nth(0).locator('.art-card-title').textContent()) === 'Weekly board', 'card 1 title from the receipt');
    check(/v2 · HTML/.test(await cards.nth(0).locator('.art-card-meta').textContent()), 'card 1 meta v2 · HTML', await cards.nth(0).locator('.art-card-meta').textContent());
    check((await cards.nth(1).locator('.art-card-title').textContent()) === 'Release notes', 'card 2 (CLI line) title decrypted from the store');
    await shot(page, 'd1-desktop-chat-cards');

    step('desktop: open in the side panel, switch versions');
    await cards.nth(0).getByRole('button', { name: '打开' }).click();
    await page.locator('.art-viewer--panel').waitFor({ timeout: 15_000 });
    check(new URL(page.url()).searchParams.get('panel') === 'artifacts', 'URL carries ?panel=artifacts&art=…', page.url());
    let frame = await artifactFrame(page);
    check(!!frame, 'artifact frame rendered');
    check((await frame?.locator('#ver').textContent()) === 'v2', 'latest version (v2) shown');
    check(/Inline script ran/.test(await frame?.locator('#js').textContent() ?? ''), 'inline script of the artifact ran under the frame CSP');
    await shot(page, 'd2-desktop-panel');
    await page.locator('.art-version').click();
    await page.getByRole('option', { name: /^v1/ }).click();
    await page.waitForFunction(() => true);
    await sleep(800);
    frame = await artifactFrame(page);
    check((await frame?.locator('#ver').textContent()) === 'v1', 'version menu switched to v1');

    step('desktop: rename');
    await page.locator('.art-viewer--panel').getByRole('button', { name: '更多' }).click();
    await page.getByRole('menuitem', { name: '改标题' }).click();
    const prompt = page.locator('input[type="text"], textarea').last();
    await prompt.fill('Weekly board · team');
    await page.getByRole('button', { name: '保存' }).click();
    await page.locator('.art-viewer--panel .art-bar-title', { hasText: 'Weekly board · team' }).waitFor({ timeout: 10_000 }).then(() => check(true, 'renamed (header re-encrypted, PATCH ok)'), () => check(false, 'renamed'));

    step('desktop: share dialog → public link');
    await page.locator('.art-viewer--panel').getByRole('button', { name: '分享' }).click();
    await page.locator('.art-share').waitFor({ timeout: 5_000 });
    await page.getByRole('button', { name: '创建公开链接' }).click();
    await page.locator('.art-share-url code').waitFor({ timeout: 10_000 });
    const box = await page.locator('.art-share').boundingBox();
    check(!!box && box.y > 0 && box.y + box.height <= 800 && Math.abs(box.x + box.width / 2 - 640) < 4, 'share dialog centred in the viewport', JSON.stringify(box));
    const shareUrl = await page.locator('.art-share-url code').textContent();
    check(/\/a\/[^#]+#.+/.test(shareUrl), 'link shown once as /a/<id>#<secret>', shareUrl.replace(/#.*/, '#…'));
    await shot(page, 'd3-desktop-share');
    await page.keyboard.press('Escape');

    step('sandbox escape assertions (spec §6)');
    await page.goto(`${APP}/artifacts/${ids.probe}`);
    frame = await artifactFrame(page);
    const probe = frame ? await frameJson(frame) : null;
    console.log(`  probe: ${JSON.stringify(probe)}`);
    check(!!probe, 'probe ran inside the frame');
    if (probe) {
        check(probe.origin === 'null', 'frame origin is opaque', probe.origin);
        for (const k of ['cookie', 'localStorage', 'sessionStorage', 'indexedDB', 'parentDocument', 'topDocument', 'fetch', 'fetchExternal', 'xhr', 'ws', 'topNav']) {
            check(probe[k] && probe[k].ok === false, `escape fails: ${k}`, JSON.stringify(probe[k]));
        }
    }
    await sleep(1000);
    check(page.url().startsWith(APP), 'host page did not navigate', page.url());
    check(!!(await page.evaluate(() => localStorage.getItem('auth_credentials'))), 'host credentials intact');

    step('CDN allow-list');
    await page.goto(`${APP}/artifacts/${ids.cdn}`);
    frame = await artifactFrame(page);
    const cdn = frame ? await frameJson(frame, 20_000) : null;
    check(cdn?.blocked === true, 'non-allow-listed CDN script blocked', JSON.stringify(cdn));
    console.log(`  allow-listed CDN loaded: ${cdn?.allowListed} (needs outbound network; informational)`);

    step('SVG and Markdown render without running their scripts');
    let svgMessage = false;
    await page.exposeFunction('vhSawMessage', (m) => { if (m === 'svg-script-ran') svgMessage = true; }).catch(() => {});
    await page.evaluate(() => window.addEventListener('message', (e) => window.vhSawMessage?.(e.data)));
    await page.goto(`${APP}/artifacts/${ids.logo}`);
    frame = await artifactFrame(page);
    check(await frame?.locator('img[src^="data:image/svg+xml"]').count() === 1, 'SVG shown as a data: image');
    await sleep(800);
    check(!svgMessage, 'SVG script did not run');
    await page.goto(`${APP}/artifacts/${ids.notes}`);
    frame = await artifactFrame(page);
    check(await frame?.locator('table').count() === 1, 'Markdown rendered (GFM table)');
    check(/<script>alert\(1\)<\/script> stays text/.test(await frame?.locator('main').textContent() ?? ''), 'raw HTML in Markdown stays text');
    await shot(page, 'd4-desktop-markdown-page');

    step('desktop: /artifacts list + search, settings → shared');
    await page.goto(`${APP}/artifacts`);
    await page.locator('.art-row').first().waitFor({ timeout: 15_000 });
    check(await page.locator('.art-row').count() === 5, '5 artifacts listed', String(await page.locator('.art-row').count()));
    check(await page.locator('.art-row-shared').count() === 1, 'one marked 已分享');
    await sleep(800);
    await shot(page, 'd5-desktop-list');
    await page.locator('.art-search input').fill('probe');
    check(await page.locator('.art-row').count() === 2, 'title search filters locally', String(await page.locator('.art-row').count()));
    await page.goto(`${APP}/settings/shared`);
    await page.getByText('产物链接').waitFor({ timeout: 15_000 }).then(() => check(true, 'settings → 已分享 lists artifact links'), () => check(false, 'settings → 已分享 lists artifact links'));
    await shot(page, 'd6-desktop-settings-shared');

    step('public page (anonymous): banner, content, revoke → cleared');
    const anon = await ctx({ colorScheme: 'light' });
    const pub = await anon.newPage();
    await pub.goto(shareUrl.replace(/^https?:\/\/[^/]+/, APP));
    const pubFrame = await artifactFrame(pub);
    check(!!pubFrame, 'public page renders the artifact');
    check(await pub.getByText('不是 Very Happy 官方页面').count() > 0, 'anti-phishing bar visible');
    check(!(await pub.evaluate(() => localStorage.getItem('auth_credentials'))), 'public page carries no credentials');
    await shot(pub, 'd7-desktop-public');
    const linkId = new URL(shareUrl).pathname.split('/').pop();
    const revoke = await fetch(`${APP}/v2/artifacts/${ids.board}/share-links/${linkId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    check(revoke.ok, 'owner revoked the link', String(revoke.status));
    const t0 = Date.now();
    const gone = await pub.getByText('链接已失效').waitFor({ timeout: 13_000 }).then(() => true, () => false);
    check(gone, 'open public page cleared after revoke', `${((Date.now() - t0) / 1000).toFixed(1)}s`);
    check(!pub.frames().some((f) => f.url().includes('/artifact-frame.html')), 'frame removed after revoke');
    await shot(pub, 'd8-desktop-public-revoked');
    // B-994b: deleting the artifact turns its link's /status into 404 — the open page must clear the same way.
    const made = await fetch(`${APP}/v2/artifacts/${ids.logo}/share-links`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
    const madeBody = await made.json();
    const pub2 = await anon.newPage();
    await pub2.goto(`${APP}${madeBody.path}`);
    check(!!(await artifactFrame(pub2)), 'second link (logo) renders');
    const del = await fetch(`${APP}/v2/artifacts/${ids.logo}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    check(del.ok, 'owner deleted the artifact', String(del.status));
    const t1 = Date.now();
    check(await pub2.getByText('链接已失效').waitFor({ timeout: 13_000 }).then(() => true, () => false), 'open public page cleared after the artifact was deleted', `${((Date.now() - t1) / 1000).toFixed(1)}s`);
    await anon.close();

    step('390 coarse: card → full-screen page');
    const phone = await ctx({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'light' });
    await phone.addInitScript((creds) => { try { localStorage.setItem('auth_credentials', creds); } catch { /* opaque frame */ } }, credentials);
    const m = await phone.newPage();
    await m.goto(`${APP}/session/${sessionId}`);
    await m.locator('.art-card').first().waitFor({ timeout: 30_000 });
    await dismissOverlays(m);
    check(await m.evaluate(() => matchMedia('(pointer: coarse)').matches), 'pointer: coarse');
    const cardSmall = await smallTargets(m, '.art-card-btn');
    check(cardSmall.length === 0, 'card buttons ≥ 44px', cardSmall.join(', '));
    await shot(m, 'm1-390-chat-cards');
    await m.locator('.art-card').first().getByRole('button', { name: '打开' }).tap();
    await m.waitForURL(new RegExp(`/artifacts/${ids.board}$`), { timeout: 10_000 }).then(() => check(true, 'tap 打开 → /artifacts/:id'), () => check(false, 'tap 打开 → /artifacts/:id', m.url()));
    await artifactFrame(m);
    check(await noHScroll(m), 'no horizontal scroll on the full page');
    const pageSmall = await smallTargets(m, '.art-viewer .art-icon-btn, .art-viewer .art-version button, .art-viewer button.art-version');
    check(pageSmall.length === 0, 'top bar targets ≥ 44px', pageSmall.join(', '));
    await shot(m, 'm2-390-artifact-page');
    await m.locator('.art-viewer').getByRole('button', { name: '更多' }).tap();
    await sleep(500);
    await shot(m, 'm3-390-more-menu');
    await m.keyboard.press('Escape').catch(() => {});
    await m.goto(`${APP}/artifacts`);
    await m.locator('.art-row').first().waitFor({ timeout: 15_000 });
    check(await noHScroll(m), 'no horizontal scroll on /artifacts');
    const rowSmall = await smallTargets(m, '.art-row, .art-search');
    check(rowSmall.length === 0, 'list rows / search ≥ 44px', rowSmall.join(', '));
    await shot(m, 'm4-390-list');

    step('dark: desktop panel, phone page');
    const darkD = await ctx({ colorScheme: 'dark' });
    await darkD.addInitScript((creds) => { try { localStorage.setItem('auth_credentials', creds); } catch { /* opaque frame */ } }, credentials);
    const dd = await darkD.newPage();
    await dd.goto(`${APP}/session/${sessionId}?panel=artifacts&art=${ids.notes}`);
    await dismissOverlays(dd);
    await artifactFrame(dd);
    await sleep(500);
    await shot(dd, 'k1-dark-desktop-panel');
    const darkM = await ctx({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: 'dark' });
    await darkM.addInitScript((creds) => { try { localStorage.setItem('auth_credentials', creds); } catch { /* opaque frame */ } }, credentials);
    const dm = await darkM.newPage();
    await dm.goto(`${APP}/artifacts/${ids.board}`);
    await artifactFrame(dm);
    await sleep(500);
    await shot(dm, 'k2-dark-390-page');
    await dm.goto(`${APP}/artifacts`);
    await dm.locator('.art-row').first().waitFor({ timeout: 15_000 });
    await shot(dm, 'k3-dark-390-list');

    step('/v2 answers 404 → every artifact entry hidden');
    const old = await ctx({ colorScheme: 'light' });
    await old.addInitScript((creds) => { try { localStorage.setItem('auth_credentials', creds); } catch { /* opaque frame */ } }, credentials);
    await old.route(/\/v2\//, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ message: 'Route not found', error: 'Not Found', statusCode: 404 }) }));
    const o = await old.newPage();
    await o.goto(`${APP}/session/${sessionId}`);
    await o.locator('.tg-row, .tg-group, .tg-head').first().waitFor({ timeout: 30_000 }).catch(() => {});
    await sleep(2500);
    check(await o.locator('.art-card').count() === 0, 'no artifact cards (publish rows fall back to plain tool rows)');
    check(await o.locator('a[href="/artifacts"], [data-nav="artifacts"]').count() === 0, 'no sidebar entry');
    await o.locator('button[aria-label="打开工具"], button[aria-label="Open tools"]').first().click({ timeout: 3_000 }).catch(() => {});
    check(await o.getByRole('menuitem', { name: '产物' }).count() === 0, 'no 产物 in the workspace tools menu');
    await o.keyboard.press('Escape').catch(() => {});
    await o.goto(`${APP}/artifacts`);
    await o.getByText('还不支持产物').waitFor({ timeout: 10_000 }).then(() => check(true, '/artifacts explains the server is too old'), () => check(false, '/artifacts explains the server is too old'));
    await old.close();
} catch (error) {
    check(false, 'unexpected error', error?.stack ?? String(error));
} finally {
    await browser.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
