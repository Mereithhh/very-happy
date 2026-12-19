import type { ConsoleMessage, Frame, Page, Request, Response } from 'playwright-core';
import { BROWSER_FILE_LIMIT } from '@slopus/happy-wire';
import { redactLogString } from '@/utils/logRedaction';
import { safeDownloadName, type FileBytes } from './files';

export function safeLog(text: string) {
    return redactLogString(text.slice(0, 1200))
        .replace(/(https?:\/\/[^\s?#]+)[?#]\S+/gi, '$1')
        .replace(/https?:\/\/[^/\s@]*@/gi, '[url]@')
        .replace(/(?:authorization|cookie|token|password|secret|api[_-]?key)["']?\s*[:=].*/gi, '[redacted]')
        .slice(0, 640);
}

export function watchPage(page: Page, allowed: () => boolean) {
    const logs: { level: string; text: string }[] = [];
    const network: { method: string; origin: string; status: number | string }[] = [];
    const log = (level: string, value: string) => {
        if (!allowed()) return;
        if (logs.length >= 60) logs.shift();
        logs.push({ level, text: safeLog(value) });
    };
    const note = (url: string, method: string, status: number | string) => {
        if (!allowed() || !/^https?:/.test(url)) return;
        if (network.length >= 60) network.shift();
        network.push({ method, origin: new URL(url).origin, status });
    };
    const clear = () => { logs.length = 0; network.length = 0; };
    const navigated = (frame: Frame) => { if (frame === page.mainFrame()) clear(); };
    const error = (e: Error) => log('error', e.message);
    const message = (msg: ConsoleMessage) => log(msg.type(), msg.text());
    const response = (r: Response) => note(r.url(), r.request().method(), r.status());
    const failed = (r: Request) => note(r.url(), r.method(), 'failed');
    page.on('framenavigated', navigated);
    page.on('pageerror', error);
    page.on('console', message);
    page.on('response', response);
    page.on('requestfailed', failed);
    return { logs, network, clear, dispose() {
        page.off('framenavigated', navigated);
        page.off('pageerror', error);
        page.off('console', message);
        page.off('response', response);
        page.off('requestfailed', failed);
        clear();
    } };
}

export async function uploadFile(page: Page, ref: string | undefined, upload: FileBytes) {
    const input = ref ? page.getByRef(ref) : page.locator('input[type=file]');
    const mime: Record<string, string> = {
        csv: 'text/csv', txt: 'text/plain', png: 'image/png', gif: 'image/gif', pdf: 'application/pdf',
        jpg: 'image/jpeg', jpeg: 'image/jpeg', json: 'application/json', webp: 'image/webp',
    };
    const mimeType = mime[upload.file.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
    const element = await input.elementHandle({ timeout: 5000 });
    if (!element || !await element.evaluate((el, origin) => el instanceof HTMLInputElement &&
        el.type === 'file' && location.origin === origin && origin !== 'null', new URL(page.url()).origin))
        throw Error('Expected a file input on the authorized site');
    await element.setInputFiles({ name: upload.file, mimeType, buffer: upload.bytes }, { timeout: 8000 });
}

// Read the approved anchor in its document. No filesystem handles, cross-site
// redirects, arbitrary URL argument or access to other browser downloads.
export async function downloadLink(page: Page, ref: string): Promise<FileBytes> {
    const result = await page.getByRef(ref).evaluate(async (element, args) => {
        const anchor = element.closest('a[href]');
        if (!(anchor instanceof HTMLAnchorElement) || location.origin !== args.origin) throw Error('Expected a download link');
        const url = new URL(anchor.href);
        if (!['http:', 'https:', 'blob:'].includes(url.protocol) || url.origin !== args.origin ||
            url.username || url.password || url.origin === 'null') throw Error('Expected a same-origin link');
        const response = await fetch(url, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(9000) });
        if (!response.ok || !response.body || Number(response.headers.get('content-length')) > args.limit) throw Error('Download unavailable');
        const reader = response.body.getReader();
        let result = '', written = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                written += value.length;
                if (written > args.limit) throw Error('File too large');
                for (let i = 0; i < value.length; i += 16384)
                    result += String.fromCharCode(...value.subarray(i, i + 16384));
            }
        } finally { await reader.cancel(); }
        const disposition = response.headers.get('content-disposition') ?? '';
        const name = anchor.download || /filename="?([^";]+)/i.exec(disposition)?.[1] || url.pathname.split('/').pop();
        return { name: (name || 'download.bin').slice(0, 160), data: btoa(result) };
    }, { origin: new URL(page.url()).origin, limit: BROWSER_FILE_LIMIT }, { timeout: 12000 });
    const bytes = Buffer.from(result.data, 'base64');
    if (!bytes.length || bytes.length > BROWSER_FILE_LIMIT) throw Error('Invalid size');
    return { file: safeDownloadName(result.name), bytes };
}
