import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
    OFFICIAL_CATALOG, OFFICIAL_CATALOG_V1, officialManifest, isOfficialPluginId, OfficialSelectionSchema,
    type OfficialSelection, type OfficialPluginId,
} from '@slopus/happy-wire';
import { projectPath } from '@/projectPath';
import { manifestHash, PluginManifestSchema, type PluginManifest } from './manifest';
import type { PluginStore } from './store';

type Failure = 'incompatible' | 'port_busy' | 'github_unavailable' | 'conflict' | 'start_failed' | 'invalid_request' | 'unavailable';
type Result = { ok: true } | { ok: false; error: Failure };
const fail = (error: Failure): Result => ({ ok: false, error });
const good = { ok: true } as const;

export function verifiedOfficial(id: string, raw: unknown, hash: string | null): PluginManifest | null {
    const parsed = PluginManifestSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.official || !isOfficialPluginId(id)) return null;
    const version = parsed.data.official.digest === OFFICIAL_CATALOG_V1[id].digest ? 1 : 2;
    const canonical = officialManifest({ pluginId: id, repository: parsed.data.official.repository }, version);
    if (!canonical || manifestHash(canonical) !== hash || manifestHash(parsed.data) !== hash) return null;
    return canonical;
}

function bundle(id: OfficialPluginId, version: 1 | 2 = 2): string | null {
    const dir = join(projectPath(), 'dist', version === 1 ? 'official-v1' : 'official', id);
    const files = version === 1 ? ['server.mjs', 'verify.mjs'] : OFFICIAL_CATALOG[id].files;
    const hash = createHash('sha256');
    try {
        for (const name of files) {
            hash.update(name).update('\0').update(readFileSync(join(dir, name))).update('\0');
        }
    } catch { return null; }
    return hash.digest('hex') === (version === 1 ? OFFICIAL_CATALOG_V1 : OFFICIAL_CATALOG)[id].digest ? join(dir, 'server.mjs') : null;
}

// Never inherit agent credentials, NODE_OPTIONS, proxy targets, or plugin-specific overrides.
export function managedEnv(home: string, repository?: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { HAPPY_HOME_DIR: home, VH_PLUGIN_MANAGED: '1' };
    for (const key of ['PATH', 'HOME', 'USER', 'USERPROFILE', 'LANG', 'TMPDIR', 'TEMP', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME']) {
        if (process.env[key]) env[key] = process.env[key];
    }
    if (repository) {
        if (process.env.GH_CONFIG_DIR) env.GH_CONFIG_DIR = process.env.GH_CONFIG_DIR;
        Object.assign(env, { GH_HOST: 'github.com', GH_REPO: repository, GH_PROMPT_DISABLED: '1' });
    }
    return env;
}

function available(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const probe = createServer(socket => socket.destroy());
        probe.once('error', () => resolve(false));
        probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
}

export async function preflight(store: PluginStore, raw: unknown, expectedHash: unknown, upgradeId?: string): Promise<Result> {
    const input = OfficialSelectionSchema.safeParse(raw);
    if (!input.success) return fail('invalid_request');
    const { pluginId, repository } = input.data;
    const manifest = officialManifest(input.data);
    if (!manifest || manifestHash(manifest) !== expectedHash || !bundle(pluginId)) return fail('incompatible');
    const local = store.readInstall(pluginId);
    if (upgradeId) {
        const approved = store.readApprovedManifest(pluginId);
        if (local?.installId !== upgradeId || local.state === 'removed' || !approved?.official
            || approved.official.repository !== repository || approved.official.digest !== OFFICIAL_CATALOG_V1[pluginId].digest) return fail('conflict');
        return good;
    }
    if (local && local.state !== 'removed') return fail('conflict');
    if (!await available(Number(new URL(OFFICIAL_CATALOG[pluginId].manifest.callback.url).port))) return fail('port_busy');
    if (repository) {
        const canRead = await new Promise<boolean>(resolve => {
            execFile('gh', ['pr', 'list', '--repo', repository, '--limit', '1', '--json', 'number'],
                { cwd: store.home, env: managedEnv(store.home, repository), timeout: 7500, windowsHide: true },
                err => resolve(!err));
        });
        if (!canRead) return fail('github_unavailable');
    }
    return good;
}

type Worker = { child: ChildProcess; hash: string; ready: boolean; result: Promise<Result> };

/** Only a verified install.sync row can reach start. The browser has no process API. */
export class OfficialRunner {
    private epoch = 0;
    private workers = new Map<string, Worker>();
    private errors = new Map<string, Failure>();

    constructor(private readonly home: string, private readonly changed: () => void) {}

    ready(key: string, hash: string | null): boolean {
        const worker = this.workers.get(key);
        return !!worker?.ready && worker.hash === hash;
    }
    status(key: string): Promise<Result> {
        return this.workers.get(key)?.result ?? Promise.resolve(fail(this.errors.get(key) ?? 'unavailable'));
    }
    stopExcept(keep: Set<string>): void {
        if (keep.size === 0) this.epoch++;
        for (const [key, worker] of this.workers) {
            if (keep.has(key)) continue;
            this.workers.delete(key);
            worker.child.kill();
        }
        for (const key of this.errors.keys()) if (!keep.has(key)) this.errors.delete(key);
    }
    async start(key: string, selection: OfficialSelection, hash: string): Promise<Result> {
        const epoch = this.epoch;
        const previous = this.workers.get(key);
        if (previous && previous.hash === hash) return previous.result;
        if (previous) {
            this.workers.delete(key);
            // Wait for the old listener to close before binding the same port.
            await new Promise<void>(resolve => {
                const timeout = setTimeout(resolve, 2500);
                previous.child.once('exit', () => { clearTimeout(timeout); resolve(); });
                previous.child.kill();
            });
            if (this.epoch !== epoch) return fail('unavailable');
        }
        const version = [1, 2].find(v => {
            const manifest = officialManifest(selection, v === 1 ? 1 : 2);
            return manifest && manifestHash(manifest) === hash;
        });
        const path = version && bundle(selection.pluginId, version === 1 ? 1 : 2);
        if (!path) {
            this.errors.set(key, 'incompatible');
            return Promise.resolve(fail('incompatible'));
        }
        this.errors.delete(key);
        let child: ChildProcess;
        try {
            child = spawn(process.execPath, ['--require', join(projectPath(), 'scripts', 'official-plugin-guard.cjs'), path], {
                cwd: this.home, env: managedEnv(this.home, selection.repository),
                stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
            });
        } catch {
            this.errors.set(key, 'start_failed');
            return Promise.resolve(fail('start_failed'));
        }
        let finish!: (value: Result) => void;
        const result = new Promise<Result>(resolve => { finish = resolve; });
        const worker = { child, hash, ready: false, result };
        this.workers.set(key, worker);
        const timer = setTimeout(() => { child.kill(); failed(); }, 8000);
        const failed = () => {
            clearTimeout(timer);
            finish(fail('start_failed'));
            if (this.workers.get(key) !== worker) return;
            this.workers.delete(key);
            this.errors.set(key, 'start_failed');
            this.changed();
        };
        child.once('error', failed);
        child.once('exit', failed);
        child.on('message', message => {
            if (message !== 'listening' || worker.ready || this.workers.get(key) !== worker) return;
            clearTimeout(timer);
            worker.ready = true;
            this.changed();
            finish(good);
        });
        return result;
    }
}
