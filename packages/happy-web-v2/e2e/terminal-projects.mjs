#!/usr/bin/env node
/**
 * B-868: web terminals in projects, end to end on the real stack — a standalone
 * server serving the BUILT web app, a real daemon (this branch's CLI) on a
 * private tmux socket, and Chromium. Not part of CI; set up like `csp.mjs`:
 *
 *   pnpm -C packages/happy-web-v2 exec vite build
 *   pnpm -C packages/happy-cli build
 *   DATA_DIR=<tmp> PORT=3868 tsx --env-file=.env.dev ./sources/standalone.ts migrate   (in packages/happy-server)
 *   DATA_DIR=<tmp> PORT=3868 SIGNUP_MODE=open HAPPY_STATIC_DIR=$PWD/packages/happy-web-v2/dist tsx --env-file=.env.dev ./sources/standalone.ts serve
 *   node packages/happy-web-v2/e2e/terminal-projects.mjs --app http://127.0.0.1:3868 --work <empty tmp dir> [--out <dir>]
 *
 * Use --attach instead for B-1076 (real second CLI pairing, PTY, desktop
 * and coarse 320/390px layouts). Only run against a disposable local stack.
 *
 * Per device (desktop, phone with pointer: coarse) × language (zh-CN, en-US):
 *   1. 「新建终端」 on the project page creates a terminal that belongs to the
 *      project (tmux `@vh_project` = the project id) and is listed there;
 *   2. a plain terminal is NOT in the project, nor under the ⌘K project chip;
 *   3. its row ⋯ 「移到项目…」 moves it: it sits under the project's sidebar
 *      group, on the project page and under the ⌘K project chip;
 *   4. a reload keeps all of that;
 *   5. 「从「X」移出」 (row menu) and the project page's leave button take them
 *      out again — gone from the page, the group and the chip; tmux option unset;
 *   6. nothing is ever typed into a terminal (pane text unchanged by the moves);
 *   7. B-868b: a project terminal closed from its row ⋯ 「关闭」 keeps the project
 *      in closed-terminals.json, and the 归档 ↻ restore brings it back into the
 *      project (tmux `@vh_project`, sidebar group) — not 「不在项目中」.
 * Exit code 1 on any failed check.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const APP = opt('app', 'http://127.0.0.1:3868');
const WORK = opt('work', null);
const OUT = opt('out', null);
const DEVICES = {
    desktop: { width: 1440, height: 900, dpr: 1, coarse: false },
    phone: { width: 390, height: 844, dpr: 3, coarse: true },
};
const LANGS = opt('langs', 'zh-CN,en-US').split(',');
const ONLY_DEVICES = opt('devices', 'desktop,phone').split(',');
if (!WORK) {
    console.error('--work <empty tmp dir> is required (CLI home, tmux socket)');
    process.exit(2);
}
mkdirSync(WORK, { recursive: true });
if (OUT) mkdirSync(OUT, { recursive: true });
const CLI = resolve(import.meta.dirname, '../../happy-cli/dist/index.mjs');
const SOCK = join(WORK, 'tmux.sock');
const PROJECT_NAME = 'B868 Proj';
const COPY = {
    'zh-CN': { newTerminal: '新建终端', move: '移到项目…', moveBtn: '移动', leave: `从「${PROJECT_NAME}」移出`, removeFromProject: '从项目移出', search: '搜索', more: '更多操作', close: '关闭', archived: '归档', restore: '恢复这个终端（同 id、标题、标签）' },
    'en-US': { newTerminal: 'New terminal', move: 'Move to project…', moveBtn: 'Move', leave: `Remove from "${PROJECT_NAME}"`, removeFromProject: 'Remove from project', search: 'Search', more: 'More actions', close: 'Close', archived: 'Archived', restore: 'Restore this terminal (same id, title and tags)' },
};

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
    return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeoutMs = 15_000, every = 250) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const v = await fn();
        if (v || Date.now() > end) return v;
        await sleep(every);
    }
}

const cliEnv = { ...process.env, HAPPY_HOME_DIR: join(WORK, 'cli-home'), HAPPY_SERVER_URL: APP, HAPPY_WEBAPP_URL: APP };
for (const name of Object.keys(cliEnv)) {
    if (/^(VH_|CLAUDE_CODE_)/.test(name) || ['HAPPY_MANAGED', 'HAPPY_SPAWNED_BY', 'HAPPY_DAEMON_SUPERVISOR', 'HAPPY_SESSION_ID', 'HAPPY_MCP_URL', 'TMUX', 'TMUX_PANE', 'CLAUDE_AGENT_SDK_VERSION'].includes(name)) delete cliEnv[name];
}
cliEnv.VH_TMUX_SOCKET = SOCK;
const tmux = (...a) => spawnSync('tmux', ['-S', SOCK, ...a], { encoding: 'utf8', timeout: 5_000 });
const closedRecord = (tid) => {
    try { return JSON.parse(readFileSync(join(WORK, 'cli-home', 'closed-terminals.json'), 'utf8')).find((r) => r.id === tid) ?? null; } catch { return null; }
};
const tmuxProject = (tid) => tmux('show-options', '-v', '-t', `=vh-${tid}:`, '@vh_project').stdout.trim();
const paneText = (tid) => tmux('capture-pane', '-p', '-t', `=vh-${tid}:`).stdout.trim();
/** A unique title so rows / palette items can be found by text (test setup, not the feature). */
function titleTerminal(tid, title) {
    tmux('set-option', '-t', `=vh-${tid}:`, '@vh_title', title);
    tmux('set-option', '-t', `=vh-${tid}:`, '@vh_title_manual', '1');
}

const browser = await chromium.launch({ executablePath: findChromium() });
let daemonStarted = false;
try {
    step('sign up, pair and start a real daemon');
    async function signup() {
        const setup = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' });
        await setup.addInitScript(() => { try { localStorage.setItem('vh-pwa-install-never-v1', '1'); } catch { /* */ } });
        const page0 = await setup.newPage();
        const handle = `tp${randomBytes(3).toString('hex')}`;
        const pw = `pw-${randomBytes(6).toString('hex')}`;
        await page0.goto(`${APP}/signup`);
        const toggle = page0.locator('.auth-method-toggle');
        await page0.locator('input[autocomplete="username"]').or(toggle).first().waitFor({ timeout: 30_000 });
        if (!(await page0.locator('input[autocomplete="username"]').isVisible())) await toggle.click();
        await page0.locator('input[autocomplete="username"]').fill(handle);
        const pws = page0.locator('input[autocomplete="new-password"]');
        await pws.nth(0).fill(pw);
        await pws.nth(1).fill(pw);
        await page0.locator('form.auth-password-form button[type="submit"]').click();
        await page0.locator('.sb .sb-header').waitFor({ timeout: 30_000 });
        const credentials = await page0.evaluate(() => localStorage.getItem('auth_credentials'));
        return { setup, credentials };
    }
    const { setup, credentials } = await signup();
    const token = JSON.parse(credentials).token;
    const api = async (path, init = {}) => {
        const res = await fetch(`${APP}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
        return { status: res.status, body: await res.json().catch(() => null) };
    };

    async function pair(env, context = setup) {
        const login = spawn(process.execPath, [CLI, 'auth', 'login'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let loginOut = '';
        login.stdout.on('data', (d) => { loginOut += d; });
        login.stderr.on('data', (d) => { loginOut += d; });
        const connectUrl = await until(() => /(https?:\/\/\S+\/terminal\/connect#key=\S+)/.exec(loginOut)?.[1], 20_000, 200);
        if (!connectUrl) {
            login.kill();
            throw new Error('No CLI pairing URL');
        }
        const pairing = await context.newPage();
        await pairing.goto(connectUrl);
        await pairing.getByRole('button', { name: /approve|connect|批准|连接/i }).first().click();
        if (!(await until(() => login.exitCode !== null, 15_000))) {
            login.kill();
            throw new Error('Pairing timed out');
        }
        check(login.exitCode === 0, 'CLI paired');
        await pairing.close();
    }
    await pair(cliEnv);
    const peerEnv = { ...cliEnv, HAPPY_HOME_DIR: join(WORK, 'peer-home') };
    if (args.includes('--attach')) await pair(peerEnv);
    const daemon = spawnSync(process.execPath, [CLI, 'daemon', 'start'], { env: cliEnv, encoding: 'utf8', timeout: 60_000 });
    daemonStarted = true;
    check(daemon.status === 0, 'daemon started', (daemon.stdout + daemon.stderr).trim().split('\n').slice(-1)[0]);
    const machineId = await until(async () => {
        const { body } = await api('/v1/machines');
        return (Array.isArray(body) ? body : body?.machines ?? []).find((m) => m.active)?.id ?? null;
    }, 30_000, 300);
    check(!!machineId, 'the machine is online');
    await setup.close();

    async function checkAttach() {
        const { spawn: pty } = (await import('node-pty')).default;
        const tid = randomBytes(6).toString('hex');
        const target = machineId + '/' + tid;
        const stranger = await signup();
        const otherEnv = { ...cliEnv, HAPPY_HOME_DIR: join(WORK, 'other-home') };
        await pair(otherEnv, stranger.setup);
        await stranger.setup.close();
        const url = APP + '/terminal/' + machineId + '?tid=' + tid;
        for (const width of [1280, 390, 320]) {
            const phone = width < 500;
            const ctx = await browser.newContext({
                viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
                permissions: ['clipboard-read', 'clipboard-write'], locale: 'en-US',
                colorScheme: width === 390 ? 'light' : 'dark', serviceWorkers: 'block',
            });
            await ctx.addInitScript(creds => {
                localStorage.setItem('auth_credentials', creds);
                localStorage.setItem('vh-pwa-install-never-v1', '1');
            }, credentials);
            const page = await ctx.newPage();
            page.setDefaultTimeout(10_000);
            page.on('pageerror', e => console.warn(e.message.slice(0, 80)));
            await page.goto(url + (phone ? '' : '&fresh=1'));
            const host = page.locator('.term-host:not(.term-host--settling)');
            await host.waitFor({ timeout: 25_000 });
            const measure = () => host.evaluate(el => [el.clientHeight, el.scrollWidth - el.clientWidth]);
            const shot = async name => { if (OUT) await page.screenshot({ path: join(OUT, width + '-' + name + '.png') }); };
            const action = async label => {
                if (phone) await page.locator('.term-header .sb-icon-btn:has(svg.lucide-ellipsis),.term-header .sb-icon-btn:has(svg.lucide-more-horizontal)').first().click();
                await page.getByRole(phone ? 'menuitem' : 'button', { name: label, exact: true }).click();
            };
            const [normal] = await measure();
            await shot('normal');
            // B-1080: the temporary panel never changes the route or the PTY.
            const mod = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control');
            const press = key => page.keyboard.press(mod + '+Shift+' + key);
            await press('Enter');
            const bar = page.locator('.flow-bar');
            await bar.waitFor();
            check(await bar.evaluate(el => el.scrollWidth <= el.clientWidth), width + ' flow bar fits');
            check(await page.locator('.term-header').isHidden(), width + ' terminal fills flow');
            check(await page.locator('.wn-hint').isHidden(), width + ' defers the release hint');
            await shot('flow');
            const beforePanel = paneText(tid);
            await press('k');
            await page.locator('.flow-modal[open]').waitFor();
            await page.keyboard.press('j');
            await page.keyboard.press('k');
            await press('k');
            await page.locator('.flow-modal').waitFor({ state: 'hidden' });
            check(paneText(tid) === beforePanel, width + ' panel keys stay out of the terminal');
            await press('Enter');
            await bar.waitFor({ state: 'hidden' });
            await page.locator('.term-header').waitFor();
            await action('Copy CLI attach command');
            check(await until(() => page.evaluate(() => navigator.clipboard.readText()).then(s => s === 'very-happy terminal attach ' + target), 3000), width + ' copy command');
            await action('Enter immersive mode');
            const restore = page.getByRole('button', { name: 'Exit immersive mode' });
            await restore.waitFor();
            await shot('focus');
            const [expanded, overflow] = await measure();
            check(expanded > normal && overflow === 0 && await page.locator('.tool-history').isHidden(), width + ' gain (px)', String(expanded - normal));
            await restore.click();
            check((await measure())[0] === normal && await page.locator('.term-header').isVisible(), width + ' restored');
            if (!phone) {
                const denied = spawnSync(process.execPath, [CLI, 'terminal', 'attach', target], { env: otherEnv, encoding: 'utf8', timeout: 25000 });
                check(denied.status === 1 && denied.stderr.includes('not online under this account'), 'other account denied copied target');
                const row = spawnSync(process.execPath, [CLI, 'terminal', 'list'], { env: peerEnv, encoding: 'utf8', timeout: 25000 });
                check(row.status === 0 && row.stdout.includes(target), 'CLI list', row.stderr.slice(0, 140));
                tmux('send-keys', '-t', '=vh-' + tid + ':', "printf 'vh-%s\\n' BEFORE", 'Enter');
                check(await until(() => paneText(tid).includes('vh-BEFORE')), 'existing terminal has output');
                const peer = pty(process.execPath, [CLI, 'terminal', 'attach', target], { env: peerEnv, cols: 90, rows: 30, name: 'xterm-256color' });
                let output = '';
                let exited;
                peer.onData(data => { output += data; });
                peer.onExit(e => { exited = e; });
                try {
                    await until(() => output.includes('Attached.') || exited);
                    if (!check(output.includes('Attached.'), 'CLI attached', exited ? output.slice(0, 120) : '')) throw new Error('attach failed');
                    check(await until(() => output.includes('vh-BEFORE')), 'existing screen in CLI');
                    peer.write("printf 'vh-%s\\n' CLI-OUTPUT\r");
                    check(await until(() => output.includes('vh-CLI-OUTPUT') && paneText(tid).includes('vh-CLI-OUTPUT')), 'CLI input and output');
                    check(await until(() => page.locator('.xterm-rows').innerText().then(s => s.includes('vh-CLI-OUTPUT'))), 'CLI output in browser');
                    peer.resize(97, 33);
                    check(await until(() => tmux('display-message', '-p', '-t', '=vh-' + tid + ':', '#{pane_width}').stdout.trim() === '97'), 'resize');
                    peer.write('\x1d');
                    check((await until(() => exited))?.exitCode === 0 && paneText(tid).includes('vh-CLI-OUTPUT'), 'detach preserves process');
                } finally { if (!exited) peer.kill(); }
            }
            if (width === 320) {
                const peer = pty(process.execPath, [CLI, 'terminal', 'attach', target], { env: peerEnv, cols: 90, rows: 30, name: 'xterm-256color' });
                let output = '', ended = false;
                peer.onData(data => { output += data; });
                peer.onExit(() => { ended = true; });
                try {
                    check(await until(() => output.includes('Attached.')), 'reattach after detach');
                    await action('Close terminal');
                    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
                    check(await until(() => ended, 5000), 'Web close ends CLI lease immediately');
                } finally { if (!ended) peer.kill(); }
            }
            await ctx.close();
        }
    }
    if (args.includes('--attach')) await checkAttach();
    else {
    step('create the project (primary folder on the daemon machine)');
    const created = await api('/v1/projects', { method: 'POST', body: JSON.stringify({ name: PROJECT_NAME, folders: [{ machineId, path: WORK, primary: true }] }) });
    const projectId = created.body?.project?.id;
    check(created.status === 200 && !!projectId, 'project created', `${created.status}`);

    for (const [deviceName, d] of Object.entries(DEVICES).filter(([n]) => ONLY_DEVICES.includes(n))) {
        for (const lang of LANGS) {
            const c = COPY[lang];
            const tag = `${deviceName}-${lang}`;
            console.log(`\n${deviceName} · ${lang}`);
            const context = await browser.newContext({
                viewport: { width: d.width, height: d.height }, deviceScaleFactor: d.dpr,
                hasTouch: d.coarse, isMobile: d.coarse, locale: lang, serviceWorkers: 'block',
            });
            await context.addInitScript((creds) => {
                try {
                    localStorage.setItem('auth_credentials', creds);
                    localStorage.setItem('vh-pwa-install-never-v1', '1');
                } catch { /* */ }
            }, credentials);
            const page = await context.newPage();
            page.on('pageerror', (e) => console.log('  pageerror', e.message));
            const shot = async (name) => { if (OUT) await page.screenshot({ path: join(OUT, `${tag}-${name}.png`) }); };
            const dismiss = async () => {
                await sleep(600);
                for (const name of ['Got it', 'Not now', '知道了', '暂不', '以后再说', 'Later']) {
                    for (const b of await page.getByRole('button', { name, exact: true }).all()) await b.click({ timeout: 800 }).catch(() => {});
                }
            };
            const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
            check(coarse === d.coarse, `pointer: coarse = ${d.coarse}`);
            const projectPage = `${APP}/projects/${encodeURIComponent(projectId)}`;
            const terminalsSection = page.locator('[data-testid="project-terminals"]');

            // 1. 新建终端 on the project page → the terminal belongs to the project.
            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            await dismiss();
            await terminalsSection.getByRole('button', { name: c.newTerminal }).click();
            await page.waitForURL(/\/terminal\//, { timeout: 15_000 });
            const tidA = new URL(page.url()).searchParams.get('tid');
            check(!!(await until(() => tmuxProject(tidA) === projectId, 20_000)), '1. created from the project page → tmux @vh_project = project', tmuxProject(tidA) || '(unset)');
            const titleA = `B868-A-${tag}`;
            titleTerminal(tidA, titleA);

            // 2. a plain terminal (the app's own fresh-create URL) is not in it.
            const tidB = randomBytes(6).toString('hex');
            await page.goto(`${APP}/terminal/${machineId}?tid=${tidB}&fresh=1`);
            check(!!(await until(() => tmux('has-session', '-t', `=vh-${tidB}:`).status === 0, 20_000)), '2. plain terminal created');
            check(tmuxProject(tidB) === '', '2. plain terminal has no project');
            const titleB = `B868-B-${tag}`;
            titleTerminal(tidB, titleB);
            await sleep(800);
            const paneB = paneText(tidB);

            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            check(await until(() => terminalsSection.getByText(titleA).isVisible(), 15_000), '1. project page lists the terminal created there');
            check((await terminalsSection.getByText(titleB).count()) === 0, '2. project page does not list the plain terminal');
            await shot('project-page-one');

            const openPalette = async () => {
                if (d.coarse) await page.goto(`${APP}/`);
                if (!d.coarse) await page.keyboard.press('Control+k');
                else await page.locator(`.sb-icon-btn[aria-label="${c.search}"]`).first().click();
                await page.locator('.cp-panel').waitFor({ timeout: 8_000 });
            };
            const paletteWithProject = async () => {
                await openPalette();
                await page.locator('.cp-filters .cp-filter').nth(1).click();
                await page.getByRole('option', { name: PROJECT_NAME }).click();
                await sleep(400);
            };
            const closePalette = async () => {
                for (let i = 0; i < 3 && await page.locator('.cp-panel').isVisible(); i++) { await page.keyboard.press('Escape'); await sleep(200); }
            };
            const paletteHas = async (title) => (await page.locator('.cp-item-title', { hasText: title }).count()) > 0;

            await paletteWithProject();
            check(await until(() => paletteHas(titleA), 5_000), '2. ⌘K project chip finds the project terminal');
            check(!(await paletteHas(titleB)), '2. ⌘K project chip leaves the plain terminal out');
            await shot('palette-before');
            await closePalette();

            // 3. row ⋯ → 移到项目… → the project.
            await page.goto(`${APP}/`);
            const rowB = page.locator(`[data-dragkey="t:${tidB}"]`);
            await rowB.waitFor({ timeout: 20_000 });
            await dismiss();
            const groupOf = (row) => row.evaluate((el) => el.closest('.sb-section')?.classList.contains('sb-section--project') ? el.closest('.sb-section').querySelector('.sb-tree-project-name')?.textContent : null);
            check((await groupOf(rowB)) === null, '3. before: the plain terminal is not under a project group');
            check((await groupOf(page.locator(`[data-dragkey="t:${tidA}"]`))) === PROJECT_NAME, '1. sidebar files the project terminal under its project group');
            const openRowMenu = async (row) => {
                await row.hover().catch(() => {});
                await row.locator('.sb-row-menu').click({ force: true });
            };
            await openRowMenu(rowB);
            const moveItem = page.getByRole('menuitem', { name: c.move });
            await moveItem.waitFor({ timeout: 5_000 });
            if (d.coarse) {
                const box = await moveItem.boundingBox();
                check(!!box && box.height >= 43.5, 'phone: 移到项目 menu row ≥44px', JSON.stringify(box));
            }
            await shot('row-menu');
            await moveItem.click();
            await page.locator('#mtp-project').click();
            await page.getByRole('option', { name: PROJECT_NAME }).click();
            await shot('move-modal');
            await page.getByRole('dialog').getByRole('button', { name: c.moveBtn, exact: true }).click();
            check(!!(await until(() => tmuxProject(tidB) === projectId, 15_000)), '3. moved → tmux @vh_project = project', tmuxProject(tidB) || '(unset)');
            check(await until(async () => (await groupOf(rowB)) === PROJECT_NAME, 10_000), '3. sidebar: the terminal now sits under the project group');
            await shot('sidebar-after-move');

            // 4. reload keeps it (state lives on the machine and comes back in the push).
            await page.reload();
            await rowB.waitFor({ timeout: 30_000 });
            check(await until(async () => (await groupOf(rowB)) === PROJECT_NAME, 15_000), '4. after reload: still under the project group');
            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            check(await until(() => terminalsSection.getByText(titleB).isVisible(), 15_000), '4. after reload: project page lists the moved terminal');
            await shot('project-page-both');
            await paletteWithProject();
            check(await until(() => paletteHas(titleB), 5_000), '3. ⌘K project chip now finds the moved terminal');
            await shot('palette-after');
            await closePalette();

            // 5a. row menu 从「X」移出.
            await page.goto(`${APP}/`);
            await rowB.waitFor({ timeout: 20_000 });
            await openRowMenu(rowB);
            await page.getByRole('menuitem', { name: c.leave }).click();
            check(!!(await until(() => tmuxProject(tidB) === '', 15_000)), '5. 移出 (row menu) → tmux option unset');
            check(await until(async () => (await groupOf(rowB)) === null, 10_000), '5. sidebar: back under 不在项目中');
            // 5b. project page leave button.
            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            const leaveA = terminalsSection.getByRole('button', { name: `${c.removeFromProject}: ${titleA}` });
            await leaveA.waitFor({ timeout: 10_000 });
            if (d.coarse) {
                const box = await leaveA.boundingBox();
                check(!!box && box.height >= 31.5, 'phone: leave button is a touch-sized icon button', JSON.stringify(box));
            }
            await leaveA.click();
            check(!!(await until(() => tmuxProject(tidA) === '', 15_000)), '5. 移出 (project page) → tmux option unset');
            check(await until(async () => (await terminalsSection.getByText(titleA).count()) === 0 && (await terminalsSection.getByText(titleB).count()) === 0, 10_000), '5. project page no longer lists either terminal');
            await page.reload();
            await terminalsSection.waitFor({ timeout: 30_000 });
            await sleep(1500);
            check((await terminalsSection.getByText(titleA).count()) === 0 && (await terminalsSection.getByText(titleB).count()) === 0, '5. after reload: still gone');
            await shot('project-page-empty');
            await paletteWithProject();
            await sleep(500);
            check(!(await paletteHas(titleA)) && !(await paletteHas(titleB)), '5. ⌘K project chip no longer finds them');
            await closePalette();

            // 6. ownership only — nothing typed into the terminal.
            check(paneText(tidB) === paneB, '6. pane text unchanged by move / remove (nothing injected)');

            // 7. B-868b: row ⋯ 关闭 → 归档 ↻ → back in the project.
            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            await terminalsSection.getByRole('button', { name: c.newTerminal }).click();
            await page.waitForURL(/\/terminal\//, { timeout: 15_000 });
            const tidC = new URL(page.url()).searchParams.get('tid');
            check(!!(await until(() => tmuxProject(tidC) === projectId, 20_000)), '7. project terminal created', tmuxProject(tidC) || '(unset)');
            const titleC = `B868-C-${tag}`;
            titleTerminal(tidC, titleC);
            await page.goto(`${APP}/`);
            const rowC = page.locator(`[data-dragkey="t:${tidC}"]`);
            await rowC.waitFor({ timeout: 20_000 });
            await dismiss();
            check(await until(async () => (await groupOf(rowC)) === PROJECT_NAME, 10_000), '7. before close: under the project group');
            await openRowMenu(rowC);
            await page.getByRole('menuitem', { name: c.close, exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: c.close, exact: true }).click();
            check(!!(await until(() => tmux('has-session', '-t', `=vh-${tidC}:`).status !== 0, 15_000)), '7. 关闭 → tmux session gone');
            check(!!(await until(() => closedRecord(tidC)?.projectId === projectId, 10_000)), '7. closed-terminals.json record keeps projectId', JSON.stringify(closedRecord(tidC)?.projectId ?? null));
            await page.getByRole('tab', { name: c.archived, exact: true }).click();
            const closedRow = page.locator('.sb-closed-row', { hasText: titleC });
            await closedRow.waitFor({ timeout: 15_000 });
            await shot('archived-closed');
            await closedRow.getByRole('button', { name: c.restore }).click();
            check(!!(await until(() => tmux('has-session', '-t', `=vh-${tidC}:`).status === 0, 20_000)), '7. ↻ restore → tmux session back');
            check(!!(await until(() => tmuxProject(tidC) === projectId, 10_000)), '7. ↻ restore → tmux @vh_project = project', tmuxProject(tidC) || '(unset)');
            await page.goto(`${APP}/`);
            await rowC.waitFor({ timeout: 20_000 });
            check(await until(async () => (await groupOf(rowC)) === PROJECT_NAME, 15_000), '7. ↻ restore → sidebar: back under the project group (not 不在项目中)');
            await shot('restored-in-project');
            await page.goto(projectPage);
            await terminalsSection.waitFor({ timeout: 30_000 });
            check(await until(() => terminalsSection.getByText(titleC).isVisible(), 15_000), '7. ↻ restore → project page lists it again');
            tmux('kill-session', '-t', `=vh-${tidC}:`);

            // tidy: close both terminals for the next round.
            tmux('kill-session', '-t', `=vh-${tidA}:`);
            tmux('kill-session', '-t', `=vh-${tidB}:`);
            await context.close();
        }
    }
    }
} catch (e) {
    check(false, 'run', String(e?.stack ?? e).split('\n').slice(0, 3).join(' | '));
} finally {
    if (daemonStarted) spawnSync(process.execPath, [CLI, 'daemon', 'stop'], { env: cliEnv, encoding: 'utf8', timeout: 30_000 });
    tmux('kill-server');
    await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
