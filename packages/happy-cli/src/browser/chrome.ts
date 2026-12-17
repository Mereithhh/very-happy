import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { WebSocketServer, WebSocket } from 'ws';
import type { Browser, ConnectOverCDPTransport, Page } from 'playwright-core';
import type { BrowserAction, BrowserReply } from '@slopus/happy-wire';
import { EXTENSION_ID } from './extensionId';

export type ApprovedTabs = {
    count(): number;
    run(action: BrowserAction): Promise<Pick<BrowserReply, 'text' | 'jpeg'>>;
    close(): void;
};

function chromePath() {
    if (process.env.VH_CHROME_PATH) return process.env.VH_CHROME_PATH;
    if (process.platform === 'darwin') {
        const app = 'Google Chrome.app/Contents/MacOS/Google Chrome';
        const system = join('/Applications', app);
        return existsSync(system) ? system : join(homedir(), 'Applications', app);
    }
    if (process.platform === 'win32') {
        const base = [process.env.PROGRAMFILES, process.env.LOCALAPPDATA, process.env['PROGRAMFILES(X86)']];
        return base.flatMap(dir => dir ? [join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')] : [])
            .find(path => existsSync(path)) ?? 'chrome.exe';
    }
    return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/snap/bin/chromium']
        .find(path => existsSync(path)) ?? 'google-chrome';
}

function launchApproval(url: string, failed: () => void) {
    // Neither paths nor flags come from the RPC. Reuse the logged-in browser without remote debugging.
    const chrome = chromePath();
    const args = process.env.VH_CHROME_PROFILE ? ['--profile-directory=' + process.env.VH_CHROME_PROFILE] : [];
    const child = spawn(chrome, [...args, url], { shell: false, stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', failed);
    child.once('exit', code => { if (code) failed(); });
    child.unref();
}

/** The extension dials out once, only after the user picks tabs. No public CDP listener. */
export function connectChrome(
    code: string, signal: AbortSignal, disconnected: () => void, launch = launchApproval,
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
            const hash = new URLSearchParams({ relay, code });
            try { launch('chrome-extension://' + EXTENSION_ID + '/connect.html#' + hash, close); }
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
            ws.on('error', close);
            ws.on('close', () => { transport.onclose?.(); close(); });
            ws.on('message', data => {
                try { transport.onmessage?.(JSON.parse(data.toString())); }
                catch { close(); }
            });
            void import('playwright-core').then(async ({ chromium }) => {
                if (closed) return;
                const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout: 10_000 });
                if (closed) { await browser.close(); return; }
                browser.once('disconnected', close);
                resolve(approvedTabs(browser, close));
            }).catch(close);
        });
    });
}

function approvedTabs(browser: Browser, close: () => void): ApprovedTabs {
    const context = browser.contexts()[0];
    const ids = new WeakMap<Page, number>();
    let next = 1;
    function id(page: Page) {
        if (!ids.has(page)) ids.set(page, next++);
        return ids.get(page)!;
    }
    const pages = () => context.pages().filter(p => !p.isClosed() && /^(https?:\/\/|about:blank$)/i.test(p.url()));
    const timeout = 8000;
    return {
        close,
        count: () => pages().length,
        async run(input) {
            if (input.action === 'tabs') {
                const tabs = await Promise.all(pages().slice(0, 100).map(async p => ({
                    tab: id(p), origin: new URL(p.url()).origin, title: (await p.title()).slice(0, 200),
                })));
                return { text: JSON.stringify(tabs).slice(0, 65536) };
            }
            const page = pages().find(p => id(p) === input.tab);
            if (!page) throw new Error('Tab unavailable');
            switch (input.action) {
                case 'snapshot':
                    return { text: (await page.ariaSnapshot({ mode: 'ai', timeout })).slice(0, 48000) };
                case 'screenshot': {
                    const bytes = await page.screenshot({ type: 'jpeg', quality: 65, scale: 'css', timeout });
                    if (bytes.length > 450000) throw new Error('Screenshot too large');
                    return { jpeg: bytes.toString('base64') };
                }
                case 'navigate':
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
            }
            return { text: 'OK' };
        },
    };
}
