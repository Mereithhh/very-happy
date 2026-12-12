import { EventEmitter } from 'node:events';
import { officialManifest } from '@slopus/happy-wire';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removePlugin } from './cli';
import { manifestHash } from './manifest';
import { managedEnv, verifiedOfficial } from './officialRunner';
import { PluginRuntime } from './runtime';
import { tempHome } from './testFixtures';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: mocks.spawn }));

const pluginId = 'hello-board';
const manifest = officialManifest({ pluginId })!;
const hash = manifestHash(manifest);
const row = { pluginId, id: 'pi_one', manifestHash: hash, manifest, grants: ['panel'], state: 'enabled', pending: false };

describe('official plugin lifecycle', () => {
    let cleanup = () => {};
    afterEach(() => { cleanup(); vi.unstubAllEnvs(); mocks.spawn.mockReset(); });

    function setup() {
        const temp = tempHome();
        let installs: unknown[] = [row];
        const runtime = new PluginRuntime({
            home: temp.home, machineId: () => 'm', probeServerSupport: async () => 'yes',
            sessions: { list: () => [], isLocal: () => false, readMessages: async () => ({ messages: [], cursor: null }) },
            serverOp: async () => ({ kind: 'ok', result: { installs } }),
        });
        const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => child.emit('exit', 0)) });
        mocks.spawn.mockImplementation(() => {
            queueMicrotask(() => child.emit('message', 'listening'));
            return child;
        });
        cleanup = () => { runtime.stop(); temp.cleanup(); };
        runtime.start(12345);
        return {
            runtime, store: runtime.store, child,
            sync: (rows: unknown[]) => { installs = rows; return runtime.onInstallChanged(row.id); },
        };
    }

    it('starts on an empty machine only after approval, deduplicates, stops on disable and removes credentials', async () => {
        const { runtime, store, child, sync } = setup();
        expect(mocks.spawn).not.toHaveBeenCalled();
        await runtime.onConnected();
        await sync([row]);
        expect(mocks.spawn).toHaveBeenCalledTimes(1);
        expect(runtime.registry.get(pluginId)?.state).toBe('enabled');
        expect(await runtime.official({ op: 'status', installId: row.id })).toEqual({ ok: true });
        expect(store.readToken(pluginId)).toBeTruthy();
        await sync([{ ...row, state: 'disabled' }]);
        expect(child.kill).toHaveBeenCalledOnce();
        expect(runtime.registry.get(pluginId)?.state).toBe('disabled');
        await sync([row]);
        expect(mocks.spawn).toHaveBeenCalledTimes(2);
        await sync([]);
        expect(child.kill).toHaveBeenCalledTimes(2);
        expect(store.readToken(pluginId)).toBeNull();
        expect(store.readSecret(pluginId)).toBeNull();
    });

    it('runs the approved previous bundle until upgrade and reuses the same credentials', async () => {
        const { runtime, store, child, sync } = setup();
        const old = officialManifest({ pluginId }, 1)!;
        await sync([{ ...row, manifest: old, manifestHash: manifestHash(old) }]);
        const token = store.readToken(pluginId);
        const secret = store.readSecret(pluginId);
        expect(token).toBeTruthy();
        expect(mocks.spawn.mock.calls[0][1][2]).toContain('official-v1');
        expect(await runtime.official({ op: 'check', selection: { pluginId }, manifestHash: hash, upgradeId: 'other' })).toMatchObject({ ok: false });
        expect(await runtime.official({ op: 'check', selection: { pluginId }, manifestHash: hash, upgradeId: row.id })).toEqual({ ok: true });
        await sync([row]);
        await sync([row]);
        expect(child.kill).toHaveBeenCalledOnce();
        expect(mocks.spawn).toHaveBeenCalledTimes(2);
        expect(mocks.spawn.mock.calls[1][1][2]).not.toContain('official-v1');
        expect(store.readToken(pluginId)).toEqual(token);
        expect(store.readSecret(pluginId)).toEqual(secret);
        expect(runtime.registry.get(pluginId)?.state).toBe('enabled');
    });

    it('never adopts manual installs or unapproved selections, and cannot be started by arbitrary RPC input', async () => {
        const { runtime, store, sync } = setup();
        await sync([{ ...row, manifestHash: '0'.repeat(64) }]);
        await sync([{ ...row, manifest: { ...manifest, official: undefined } }]);
        expect(store.readInstall(pluginId)).toBeNull();
        expect(await runtime.official({ op: 'activate', installId: row.id, path: '/tmp' })).toMatchObject({ ok: false });
        store.writeInstall(pluginId, { pluginId, installId: 'manual', source: '/custom', state: 'pending', grants: [], approvedManifestHash: null, updatedAt: 1 });
        await sync([row]);
        expect(store.readInstall(pluginId)).toMatchObject({ installId: 'manual', source: '/custom', state: 'pending' });
        expect(mocks.spawn).not.toHaveBeenCalled();
        const modified = { ...manifest, official: { digest: 'b'.repeat(64) } };
        expect(verifiedOfficial(pluginId, modified, manifestHash(modified))).toBeNull();
    });

    it('fails closed if startup fails or approval changes', async () => {
        const { runtime, store, sync } = setup();
        mocks.spawn.mockImplementationOnce(() => { throw new Error('startup'); });
        await sync([row]);
        expect(runtime.registry.get(pluginId)?.state).toBe('disabled');
        expect(await runtime.official({ op: 'status', installId: row.id })).toMatchObject({ ok: false });
        await sync([row]);
        await sync([{ ...row, manifestHash: 'a'.repeat(64) }]);
        expect(runtime.registry.get(pluginId)?.state).toBe('removed');
        expect(store.readToken(pluginId)).toBeNull();
    });

    it('offline CLI removal blocks stale reactivation of the same approval', async () => {
        const { runtime, store, sync } = setup();
        await sync([row]);
        await removePlugin(store, { submitManifest: vi.fn(), enable: vi.fn(), disable: vi.fn(), remove: vi.fn().mockRejectedValue(new Error('offline')) }, pluginId, true);
        runtime.reload();
        await sync([row]);
        expect(store.readToken(pluginId)).toBeNull();
        expect(mocks.spawn).toHaveBeenCalledOnce();
        await sync([{ ...row, id: 'pi_fresh' }]);
        expect(mocks.spawn).toHaveBeenCalledTimes(2);
    });

    it('passes only allowlisted environment values with repository-scoped GitHub defaults', () => {
        for (const key of ['GH_TOKEN', 'NODE_OPTIONS', 'PR_WATCH_ALLOW_RERUN', 'HELLO_PORT', 'OPENAI_API_KEY']) {
            vi.stubEnv(key, 'do-not-forward');
            expect(managedEnv('test', 'org/name')[key]).toBeUndefined();
        }
        expect(managedEnv('test', 'org/name')).toMatchObject({ GH_REPO: 'org/name', GH_HOST: 'github.com' });
        expect(managedEnv('test').GH_REPO).toBeUndefined();
    });
});
