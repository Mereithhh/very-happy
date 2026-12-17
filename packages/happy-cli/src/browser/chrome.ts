import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import type { Browser, ConnectOverCDPTransport, Page } from 'playwright-core';
import { watchPage, uploadFile, downloadLink } from './pageTools';
import { Recording } from './recording';
import type { FileBytes } from './files';
import type { BrowserAction, BrowserFamily, BrowserReply } from '@slopus/happy-wire';
import { EXTENSION_ID } from './extensionId';

export type ApprovedTabs = {
    count(): number;
    recording?(): number | undefined;
    run(action: BrowserAction, upload?: FileBytes): Promise<Pick<BrowserReply, 'text' | 'jpeg' | 'reason'> & { output?: FileBytes }>;
    close(): void;
};

const browsers = {
    chrome: ['Google Chrome', 'Google Chrome', 'Google/Chrome/Application/chrome.exe', 'google-chrome'],
    edge: ['Microsoft Edge', 'Microsoft Edge', 'Microsoft/Edge/Application/msedge.exe', 'microsoft-edge'],
    brave: ['Brave Browser', 'Brave Browser', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'brave-browser'],
    vivaldi: ['Vivaldi', 'Vivaldi', 'Vivaldi/Application/vivaldi.exe', 'vivaldi'],
    opera: ['Opera', 'Opera', 'Programs/Opera/launcher.exe', 'opera'],
} as const;

function chromePath(family: BrowserFamily) {
    const [appName, binary, windows, linux] = browsers[family];
    if (family === 'chrome' && process.env.VH_CHROME_PATH) return process.env.VH_CHROME_PATH;
    if (process.platform === 'darwin') {
        const app = appName + '.app/Contents/MacOS/' + binary;
        const system = join('/Applications', app);
        return existsSync(system) ? system : join(homedir(), 'Applications', app);
    }
    if (process.platform === 'win32') {
        const base = [process.env.PROGRAMFILES, process.env.LOCALAPPDATA, process.env['PROGRAMFILES(X86)']];
        return base.flatMap(dir => dir ? [join(dir, windows)] : [])
            .find(path => existsSync(path)) ?? windows.split('/').pop()!;
    }
    if (family !== 'chrome') return linux;
    return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/snap/bin/chromium']
        .find(path => existsSync(path)) ?? 'google-chrome';
}

function launchApproval(url: string, failed: () => void, family: BrowserFamily) {
    // Neither paths nor flags come from the RPC. Reuse the logged-in browser without remote debugging.
    const chrome = chromePath(family);
    const args = process.env.VH_CHROME_PROFILE ? ['--profile-directory=' + process.env.VH_CHROME_PROFILE] : [];
    const child = spawn(chrome, [...args, url], { shell: false, stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', failed);
    child.once('exit', code => { if (code) failed(); });
    child.unref();
}

/** The extension dials out once, only after the user picks tabs. No public CDP listener. */
export function connectChrome(
    code: string, signal: AbortSignal, disconnected: () => void, launch = launchApproval, family: BrowserFamily = 'chrome',
): Promise<ApprovedTabs> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const path = '/browser/' + randomBytes(32).toString('hex');
        const server = new WebSocketServer({
            host: '127.0.0.1', port: 0, path, maxPayload: 16 * 1024 * 1024,
            verifyClient: ({ origin }: { origin: string }) => origin === 'chrome-extension://' + EXTENSION_ID,
        });
        let socket: WebSocket | undefined;
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            signal.removeEventListener('abort', close);
            server.close();
            socket?.terminate();
            reject(new Error('Browser disconnected'));
            disconnected();
        };
        signal.addEventListener('abort', close, { once: true });
        server.on('error', close);
        server.once('listening', () => {
            const addr = server.address();
            if (closed || !addr || typeof addr === 'string') return close();
            const relay = 'ws://127.0.0.1:' + addr.port + path;
            const hash = new URLSearchParams({ relay, code, version: '2' });
            try { launch('chrome-extension://' + EXTENSION_ID + '/connect.html#' + hash, close, family); }
            catch { close(); }
        });
        server.on('connection', ws => {
            if (socket || closed) { ws.terminate(); return; }
            socket = ws;
            server.close();
            const transport: ConnectOverCDPTransport = {
                send(message) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); },
                close,
            };
            // This message is local to the extension/daemon pair. Site preferences
            // must never be forwarded to the relay or the model.
            const sites = new Set<string>();
            let policyReady = false;
            let recheck: (() => void) | undefined;
            ws.on('error', close);
            ws.on('close', () => { transport.onclose?.(); close(); });
            ws.on('message', data => {
                try {
                    const message = JSON.parse(data.toString());
                    if (message.method === 'VeryHappy.sites' && !message.sessionId) {
                        sites.clear();
                        for (const site of message.params.origins) sites.add(site);
                        policyReady = true;
                        recheck?.();
                    } else {
                        // Like Playwright's WebSocketTransport, let each CDP response
                        // finish its microtasks before delivering the next event.
                        // Coalesced frame-tree and execution-context events otherwise
                        // leave a reattached tab without a usable main world.
                        setImmediate(() => {
                            if (closed) return;
                            try { transport.onmessage?.(message); }
                            catch { close(); }
                        });
                    }
                }
                catch { close(); }
            });
            void import('playwright-core').then(async ({ chromium }) => {
                if (closed) return;
                const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout: 10_000 });
                if (closed) { await browser.close(); return; }
                browser.once('disconnected', close);
                if (!policyReady) { close(); return; }
                const tabs = approvedTabs(browser, close, sites);
                recheck = tabs.recheck;
                resolve(tabs);
            }).catch(close);
        });
    });
}

// Drop complete rows at the wire limit. Slicing encoded JSON can break both
// the text response and the structured MCP result, especially for escaped logs.
export function browserList(rows: readonly (object | null)[]) {
    const kept: string[] = [];
    let length = 2;
    for (const row of rows) {
        const item = JSON.stringify(row);
        length += item.length + (kept.length ? 1 : 0);
        if (length > 65536) break;
        kept.push(item);
    }
    return '[' + kept.join(',') + ']';
}

function approvedTabs(browser: Browser, close: () => void, sites: Set<string>): ApprovedTabs & { recheck(): void } {
    const context = browser.contexts()[0];
    const ids = new WeakMap<Page, number>();
    let next = 1;
    function id(page: Page) {
        if (!ids.has(page)) ids.set(page, next++);
        return ids.get(page)!;
    }
    const allowedUrl = (url: string) => url === 'about:blank' || (/^https?:\/\//i.test(url) && sites.has(new URL(url).origin));
    const allowed = (page: Page) => !page.isClosed() && browser.isConnected() && allowedUrl(page.url());
    const pages = () => context.pages().filter(allowed);
    const diagnostics = new WeakMap<Page, ReturnType<typeof watchPage>>();
    let recording: Recording | undefined;
    const dropRecording = () => {
        const current = recording;
        recording = undefined;
        return current?.cancel();
    };
    const recheck = () => {
        if (recording && !allowed(recording.page)) void dropRecording();
        for (const page of context.pages()) if (!allowed(page)) diagnostics.get(page)?.clear();
    };
    function watch(page: Page) {
        if (diagnostics.has(page)) return;
        diagnostics.set(page, watchPage(page, () => allowed(page)));
        page.on('framenavigated', recheck);
        page.once('close', recheck);
    }
    context.on('page', watch);
    context.pages().forEach(watch);
    browser.once('disconnected', () => void dropRecording());
    const timeout = 8000;
    return {
        close() { void dropRecording(); close(); },
        recheck,
        recording: () => recording?.active ? recording.tab : undefined,
        count: () => pages().length,
        async run(input, upload) {
            if (input.action === 'files') return { reason: 'invalid' };
            if (input.action === 'tabs') {
                const tabs = await Promise.all(pages().slice(0, 100).map(async p => {
                    const url = p.url();
                    const title = await p.title();
                    return allowed(p) && p.url() === url ? { tab: id(p), origin: new URL(url).origin, title: title.slice(0, 200) } : null;
                }));
                return { text: browserList(tabs.filter(Boolean)) };
            }
            const page = pages().find(p => id(p) === input.tab);
            if (!page) return { reason: 'site' };
            const url = page.url();
            const same = () => allowed(page) && page.url() === url;
            switch (input.action) {
                case 'snapshot': {
                    const text = (await page.ariaSnapshot({ mode: 'ai', timeout })).slice(0, 48000);
                    return same() ? { text } : { reason: 'site' };
                }
                case 'screenshot': {
                    const bytes = await page.screenshot({ type: 'jpeg', quality: 65, scale: 'css', timeout });
                    if (bytes.length > 450000) throw new Error('Screenshot too large');
                    return same() ? { jpeg: bytes.toString('base64') } : { reason: 'site' };
                }
                case 'navigate':
                    if (!allowedUrl(input.url)) return { reason: 'site' };
                    await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 12000 });
                    break;
                case 'click':
                    await page.getByRef(input.ref).click({ timeout });
                    break;
                case 'fill':
                    await page.getByRef(input.ref).fill(input.text, { timeout });
                    break;
                case 'press':
                    await page.getByRef(input.ref).press(input.key, { timeout });
                    break;
                case 'console': {
                    const entries = diagnostics.get(page)?.logs ?? [];
                    return { text: browserList(entries.filter(m => !input.level || input.level === 'all' || m.level === input.level)) };
                }
                case 'network':
                    return { text: browserList(diagnostics.get(page)?.network ?? []) };
                case 'upload':
                    if (!upload) return { reason: 'file' };
                    await uploadFile(page, input.ref, upload);
                    break;
                case 'download': {
                    const output = await downloadLink(page, input.ref);
                    return same() ? { output } : { reason: 'site' };
                }
                case 'record_start':
                    if (recording) return { reason: 'recording' };
                    recording = new Recording(page, input.tab, () => allowed(page));
                    try { await recording.start(); }
                    catch { await dropRecording(); return { reason: 'recording' }; }
                    break;
                case 'record_stop':
                case 'record_cancel':
                    if (recording?.page !== page) return { reason: 'recording' };
                    try {
                        if (input.action === 'record_stop') return { output: await recording.finish() };
                    } catch { return { reason: 'recording' }; }
                    finally { await dropRecording(); }
                    break;
            }
            return allowed(page) ? { text: 'OK' } : { reason: 'site' };
        },
    };
}
