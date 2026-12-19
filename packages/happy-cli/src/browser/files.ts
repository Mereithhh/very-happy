import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BROWSER_CHUNK, BROWSER_FILE_LIMIT } from '@slopus/happy-wire';

export type FileBytes = { file: string; bytes: Buffer };
export type Chunk = { file: string; size: number; transfer: string; offset: number; data: string };

// A single ordered, bounded buffer per lease. The id belongs to this transfer only.
export class Incoming {
    private partial?: FileBytes & { transfer: string; received: number };

    accept({ file, size, transfer, offset, data }: Chunk) {
        const part = Buffer.from(data, 'base64');
        if (part.toString('base64') !== data || !part.length || part.length > BROWSER_CHUNK ||
            size > BROWSER_FILE_LIMIT || offset < 0 || offset + part.length > size) return false;
        if (offset === 0) this.partial = { file, bytes: Buffer.alloc(size), transfer, received: 0 };
        const record = this.partial;
        if (!record || record.transfer !== transfer || record.file !== file ||
            record.bytes.length !== size || offset !== record.received) return false;
        part.copy(record.bytes, offset);
        record.received += part.length;
        return true;
    }

    complete() {
        const record = this.partial;
        return record && record.received === record.bytes.length ? record : undefined;
    }

    clear() { this.partial = undefined; }
}

export function transferId() { return randomBytes(16).toString('hex'); }

export function safeDownloadName(name: string) {
    const base = name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^[._-]+/, '').slice(-110).replace(/^[._-]+/, '');
    // Never turn a server-supplied name into an executable, dotfile or path.
    if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base)) return 'download.bin';
    return /\.(?:bin|txt|csv|json|pdf|png|gif|jpe?g|webp|zip|docx|xlsx|pptx|mp[34]|webm|log)$/i.test(base)
        ? base : (base || 'download') + '.bin';
}

export async function saveResult(cwd: string, content: FileBytes, active: () => boolean) {
    const dir = await mkdtemp(join(cwd, 'browser-'));
    const path = join(dir, safeDownloadName(content.file));
    try {
        if (!active()) throw Error('Disconnected');
        await writeFile(path, content.bytes, { flag: 'wx', mode: 0o600 });
        if (!active()) {
            await unlink(path);
            throw Error('Disconnected');
        }
        return path;
    } catch (error) {
        await rmdir(dir).catch(() => {});
        throw error;
    }
}
