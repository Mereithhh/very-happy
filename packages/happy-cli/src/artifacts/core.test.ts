/**
 * B-994c publish / get / list against the wire-contract double: first publish,
 * new version, optimistic retry, the dataKey fallback (another machine's
 * artifact → new artifact), path checks (.env, private keys, symlinks), kind
 * and size limits, the old-server 404 and quota texts, the 0600 key cache.
 */
import { mkdtempSync, mkdirSync, readdirSync, rmSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeBase64 } from '@/api/encryption';
import { createArtifactsClient } from './client';
import { decryptArtifactBody, decryptArtifactHeader, unwrapArtifactDek } from './crypto';
import { ArtifactError, deleteArtifact, listArtifacts, loadArtifactFile, publishArtifact, readArtifact, UNREADABLE_TITLE, type ArtifactContext } from './core';
import { artifactKeyMaterial, readCachedArtifactDek, writeCachedArtifactDek } from './keys';
import { createFakeArtifactServer, type FakeArtifactServer } from './__fixtures__/fakeArtifactServer';

let dir: string;
let fake: FakeArtifactServer;
let account: tweetnacl.BoxKeyPair;
let ctx: ArtifactContext;

function context(overrides: Partial<ArtifactContext> = {}): ArtifactContext {
    return {
        client: createArtifactsClient({ token: 'test-token', serverUrl: 'http://fake.invalid', fetch: fake.fetch }),
        // dataKey login: public key only (no secret) unless a test says otherwise.
        keys: { contentPublicKey: account.publicKey, contentSecretKey: null },
        sessionId: 'sess-1', cwd: dir, agent: 'claude', machineId: 'machine-a',
        keyCachePath: join(dir, 'home', 'artifacts', 'keys.json'), home: join(dir, 'home'),
        ...overrides,
    };
}

const savedScope = process.env.VH_TEAM_SCOPE_FILE;
beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'vh-b994c-')));
    mkdirSync(join(dir, 'home'));
    fake = createFakeArtifactServer();
    account = tweetnacl.box.keyPair();
    ctx = context();
    writeFileSync(join(dir, 'report.html'), '<!doctype html><h1>v1</h1>');
    delete process.env.VH_TEAM_SCOPE_FILE;
});
afterEach(() => { if (savedScope === undefined) delete process.env.VH_TEAM_SCOPE_FILE; else process.env.VH_TEAM_SCOPE_FILE = savedScope; });

describe('B-994c publish → new version → get → list', () => {
    it('creates an encrypted artifact wrapped for the account key, linked to the session', async () => {
        const receipt = await publishArtifact({ path: 'report.html' }, ctx);
        expect(receipt).toMatchObject({ version: 1, title: 'report.html', kind: 'html', created: true, prunedVersions: [], url: `/artifacts/${receipt.artifactId}` });
        const stored = fake.artifacts.get(receipt.artifactId)!;
        expect(stored.summary.sessionId).toBe('sess-1');
        // The server only sees ciphertext; the account secret opens it.
        const dek = unwrapArtifactDek(decodeBase64(stored.summary.dataEncryptionKey), account.secretKey)!;
        expect(decryptArtifactHeader(dek, decodeBase64(stored.summary.header))).toEqual({ v: 1, title: 'report.html', source: { agent: 'claude', machineId: 'machine-a' } });
        expect(decryptArtifactBody(dek, decodeBase64(stored.versions[0].body))).toEqual({ v: 1, kind: 'html', encoding: 'utf8', content: '<!doctype html><h1>v1</h1>' });
        // Cached locally, 0600.
        expect(readCachedArtifactDek(receipt.artifactId, ctx.keyCachePath)).toEqual(dek);
        expect(statSync(ctx.keyCachePath!).mode & 0o777).toBe(0o600);
    });

    it('publishes a new version with artifact_id, keeps the title unless given, renames in the same write', async () => {
        const first = await publishArtifact({ path: 'report.html', title: 'Weekly board' }, ctx);
        writeFileSync(join(dir, 'report.html'), '<h1>v2</h1>');
        const second = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, ctx);
        expect(second).toMatchObject({ artifactId: first.artifactId, version: 2, title: 'Weekly board', created: false });
        const third = await publishArtifact({ path: 'report.html', artifactId: first.artifactId, title: 'Board 2' }, ctx);
        expect(third).toMatchObject({ version: 3, title: 'Board 2' });
        expect(fake.artifacts.get(first.artifactId)!.summary.headerVersion).toBe(2);
        const got = await readArtifact({ artifactId: first.artifactId }, ctx);
        expect(got).toMatchObject({ version: 3, latestVersion: 3, title: 'Board 2', kind: 'html', encoding: 'utf8', content: '<h1>v2</h1>' });
        const v1 = await readArtifact({ artifactId: first.artifactId, version: 1 }, ctx);
        expect(v1.content).toBe('<!doctype html><h1>v1</h1>');
        const list = await listArtifacts({ sessionOnly: true }, ctx);
        expect(list).toEqual([expect.objectContaining({ artifactId: first.artifactId, title: 'Board 2', latestVersion: 3, sessionId: 'sess-1' })]);
        expect(fake.calls).toContain('GET /v2/artifacts?sessionId=sess-1&limit=50');
    });

    it('reports pruned versions (keep 20: the 21st write drops v1)', async () => {
        fake = createFakeArtifactServer({ keep: 20 });
        ctx = context();
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        let last = first;
        for (let i = 2; i <= 21; i++) last = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, ctx);
        expect(last).toMatchObject({ version: 21, prunedVersions: [1] });
        await expect(readArtifact({ artifactId: first.artifactId, version: 1 }, ctx)).rejects.toMatchObject({ code: 'agent_artifact_version_not_found' });
    });

    it('retries once on 409 version_mismatch with the server version; a second conflict exits as conflict (3)', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        fake.bumpVersion(first.artifactId); // another device published v2 meanwhile
        const retried = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, ctx);
        expect(retried.version).toBe(3);
        fake.failNext(409, { error: 'agent_artifact_version_mismatch', currentVersion: 3 });
        const orig = fake.fetch;
        let posts = 0;
        const always409 = (async (input: any, init?: RequestInit) => {
            if (init?.method === 'POST') { posts++; return new Response(JSON.stringify({ error: 'agent_artifact_version_mismatch', currentVersion: 9 }), { status: 409 }); }
            return orig(input, init);
        }) as typeof fetch;
        const conflicted = context({ client: createArtifactsClient({ token: 't', serverUrl: 'http://fake.invalid', fetch: always409 }) });
        await expect(publishArtifact({ path: 'report.html', artifactId: first.artifactId }, conflicted)).rejects.toMatchObject({ kind: 'conflict' });
        expect(posts).toBe(2);
    });

    it('dataKey fallback: an artifact this machine cannot open is not updated; a NEW one is published and named', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        // Another machine: same account, empty key cache, no content secret.
        const otherMachine = context({ keyCachePath: join(dir, 'other-home', 'keys.json') });
        const result = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, otherMachine);
        expect(result.replacedArtifactId).toBe(first.artifactId);
        expect(result.artifactId).not.toBe(first.artifactId);
        expect(result).toMatchObject({ version: 1, created: true });
        expect(fake.artifacts.get(first.artifactId)!.summary.latestVersion).toBe(1);
        await expect(readArtifact({ artifactId: first.artifactId }, otherMachine)).rejects.toMatchObject({ code: 'key_unavailable' });
        expect((await listArtifacts({ sessionOnly: false }, otherMachine)).find(i => i.artifactId === first.artifactId)!.title).toBe(UNREADABLE_TITLE);
    });

    it('Lead: a corrupt or lost keys.json falls back to a new artifact instead of failing', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        writeFileSync(ctx.keyCachePath!, '{"v":1,"keys":{"' + first.artifactId + '":{"dek":"not base64!!"');
        const afterCorrupt = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, ctx);
        expect(afterCorrupt).toMatchObject({ version: 1, created: true, replacedArtifactId: first.artifactId });
        // The corrupt cache was replaced by a valid one holding the new key.
        expect(readCachedArtifactDek(afterCorrupt.artifactId, ctx.keyCachePath)).not.toBeNull();
        rmSync(ctx.keyCachePath!);
        const afterLoss = await publishArtifact({ path: 'report.html', artifactId: afterCorrupt.artifactId }, ctx);
        expect(afterLoss).toMatchObject({ version: 1, replacedArtifactId: afterCorrupt.artifactId });
    });

    it('Lead: keys.json is written atomically (temp file + rename), 0600, earlier keys kept', () => {
        const path = join(dir, 'atomic', 'keys.json');
        writeCachedArtifactDek('a', new Uint8Array(32).fill(1), path);
        writeCachedArtifactDek('b', new Uint8Array(32).fill(2), path);
        expect(readdirSync(join(dir, 'atomic'))).toEqual(['keys.json']);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(readCachedArtifactDek('a', path)).toEqual(new Uint8Array(32).fill(1));
        expect(readCachedArtifactDek('b', path)).toEqual(new Uint8Array(32).fill(2));
        const source = readFileSync(join(__dirname, 'keys.ts'), 'utf8');
        expect(source).toMatch(/writeFileSync\(tmp, [^;]+;\n\s+chmodSync\(tmp, 0o600\);\n\s+renameSync\(tmp, path\);/);
    });

    it('a login holding the content secret (legacy / agent.key) updates an artifact made on another machine', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        const legacy = context({ keyCachePath: join(dir, 'legacy-home', 'keys.json'), keys: { contentPublicKey: account.publicKey, contentSecretKey: account.secretKey } });
        const result = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, legacy);
        expect(result).toMatchObject({ artifactId: first.artifactId, version: 2 });
        expect(result.replacedArtifactId).toBeUndefined();
    });

    it('Lead: agent.key of the same account opens another machine\'s DEK; a mismatching one falls back to a new artifact', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        const dataKeyCreds = { token: 't', encryption: { type: 'dataKey' as const, publicKey: account.publicKey, machineKey: new Uint8Array(32) } };
        // Machine B: dataKey login + agent.key whose content public key matches the account.
        const matching = context({ keyCachePath: join(dir, 'b-home', 'keys.json'), keys: artifactKeyMaterial(dataKeyCreds, () => ({ contentKeyPair: account })) });
        const updated = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, matching);
        expect(updated).toMatchObject({ artifactId: first.artifactId, version: 2, updatesAnyArtifact: true });
        expect(updated.replacedArtifactId).toBeUndefined();
        // Machine C: agent.key of ANOTHER account → not used; only this machine's artifacts can be updated.
        const foreign = context({ keyCachePath: join(dir, 'c-home', 'keys.json'), keys: artifactKeyMaterial(dataKeyCreds, () => ({ contentKeyPair: tweetnacl.box.keyPair() })) });
        expect(foreign.keys.contentSecretKey).toBeNull();
        const fallback = await publishArtifact({ path: 'report.html', artifactId: first.artifactId }, foreign);
        expect(fallback).toMatchObject({ version: 1, created: true, replacedArtifactId: first.artifactId, updatesAnyArtifact: false });
        expect(fake.artifacts.get(first.artifactId)!.summary.latestVersion).toBe(2);
    });

    it('artifactKeyMaterial: legacy derives the pair; dataKey uses agent.key only when it is the same account', () => {
        const secret = new Uint8Array(32).fill(7);
        const legacy = artifactKeyMaterial({ token: 't', encryption: { type: 'legacy', secret } });
        expect(legacy.contentSecretKey).not.toBeNull();
        const pub = legacy.contentPublicKey;
        const same = artifactKeyMaterial({ token: 't', encryption: { type: 'dataKey', publicKey: pub, machineKey: new Uint8Array(32) } }, () => ({ contentKeyPair: { publicKey: pub, secretKey: legacy.contentSecretKey! } }));
        expect(same.contentSecretKey).toEqual(legacy.contentSecretKey);
        const other = tweetnacl.box.keyPair();
        const foreign = artifactKeyMaterial({ token: 't', encryption: { type: 'dataKey', publicKey: pub, machineKey: new Uint8Array(32) } }, () => ({ contentKeyPair: other }));
        expect(foreign.contentSecretKey).toBeNull();
        expect(artifactKeyMaterial({ token: 't', encryption: { type: 'dataKey', publicKey: pub, machineKey: new Uint8Array(32) } }, () => null).contentSecretKey).toBeNull();
    });

    it('images are base64 with their mime; get without --out refuses only in the CLI layer', async () => {
        writeFileSync(join(dir, 'chart.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        const r = await publishArtifact({ path: join(dir, 'chart.png') }, ctx);
        expect(r).toMatchObject({ kind: 'image', sizeBytes: 7 });
        const got = await readArtifact({ artifactId: r.artifactId }, ctx);
        expect(got).toMatchObject({ encoding: 'base64', mime: 'image/png', content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64') });
    });
});

describe('B-994c path and file checks (same denylist as open_preview)', () => {
    const denied = async (path: string) => {
        const error = await loadArtifactFile(path, { cwd: dir, home: join(dir, 'home') }).then(() => null, (e) => e);
        expect(error, path).toBeInstanceOf(ArtifactError);
        return error as ArtifactError;
    };

    it('refuses .env files, private keys and credential directories before reading', async () => {
        for (const name of ['.env', '.env.local', 'prod.env', 'server.pem', 'tls.key', 'id_rsa', 'id_ed25519']) {
            writeFileSync(join(dir, name), 'secret');
            const error = await denied(name);
            expect(error.code).toBe('path_denied');
            expect(error.message).toContain('refusing to publish');
        }
        mkdirSync(join(dir, 'home', '.ssh'), { recursive: true });
        writeFileSync(join(dir, 'home', '.ssh', 'notes.md'), 'x');
        expect((await denied('~/.ssh/notes.md')).code).toBe('path_denied');
    });

    it('refuses a harmless-looking symlink that points at credential material', async () => {
        writeFileSync(join(dir, '.env'), 'TOKEN=1');
        symlinkSync(join(dir, '.env'), join(dir, 'page.html'));
        expect((await denied('page.html')).code).toBe('path_denied');
    });

    it('refuses missing files, directories, unsupported types and files over 6 MB', async () => {
        expect((await denied('never-written.html')).message).toContain('does not exist');
        mkdirSync(join(dir, 'site.html'));
        expect((await denied('site.html')).code).toBe('not_a_file');
        writeFileSync(join(dir, 'data.zip'), 'PK');
        expect((await denied('data.zip')).message).toContain('open_preview');
        writeFileSync(join(dir, 'big.html'), Buffer.alloc(6 * 1024 * 1024 + 1, 0x61));
        expect((await denied('big.html')).code).toBe('too_large');
        writeFileSync(join(dir, 'notes.txt'), '# hi');
        expect((await loadArtifactFile('notes.txt', { cwd: dir, home: join(dir, 'home'), kind: 'markdown' })).kind).toBe('markdown');
    });
});

describe('B-994c server answers', () => {
    it('an old server (no /v2 routes, Fastify 404) gives a readable error and no retry', async () => {
        fake = createFakeArtifactServer({ supported: false });
        ctx = context();
        const error = await publishArtifact({ path: 'report.html' }, ctx).then(() => null, (e) => e);
        expect(error).toMatchObject({ kind: 'server', code: 'unsupported' });
        expect(error.message).toContain('does not support artifacts yet');
        expect(fake.calls).toEqual(['POST /v2/artifacts']);
        // The unused key is not left behind.
        expect(Object.keys(JSON.parse(readFileSync(ctx.keyCachePath!, 'utf8')).keys)).toEqual([]);
        await expect(listArtifacts({ sessionOnly: false }, ctx)).rejects.toMatchObject({ code: 'unsupported' });
    });

    it('a 404 naming an artifact error is an ordinary answer, not "unsupported"', async () => {
        await expect(readArtifact({ artifactId: '00000000-0000-4000-8000-000000000000' }, ctx)).rejects.toMatchObject({ code: 'agent_artifact_not_found' });
    });

    it('translates quota errors into actions', async () => {
        for (const [status, code, text] of [
            [413, 'agent_artifact_bytes_quota_exceeded', 'storage is full (256 MB'],
            [429, 'agent_artifact_count_quota_exceeded', 'limit (1000)'],
            [429, 'agent_artifact_rate_quota_exceeded', 'Wait a minute'],
        ] as const) {
            fake.failNext(status, { error: code });
            const error = await publishArtifact({ path: 'report.html' }, ctx).then(() => null, (e) => e);
            expect(error).toMatchObject({ kind: 'server', code });
            expect(error.message).toContain(text);
        }
    });

    it('team workers: list is forced to the session by the callers; delete is refused', async () => {
        const first = await publishArtifact({ path: 'report.html' }, ctx);
        process.env.VH_TEAM_SCOPE_FILE = join(dir, 'scope.json');
        await expect(deleteArtifact(first.artifactId, ctx)).rejects.toMatchObject({ code: 'team_scope' });
        expect(fake.artifacts.has(first.artifactId)).toBe(true);
        delete process.env.VH_TEAM_SCOPE_FILE;
        await deleteArtifact(first.artifactId, ctx);
        expect(fake.artifacts.has(first.artifactId)).toBe(false);
        expect(readCachedArtifactDek(first.artifactId, ctx.keyCachePath)).toBeNull();
    });

    it('session_only outside a session is an input error', async () => {
        await expect(listArtifacts({ sessionOnly: true }, context({ sessionId: null }))).rejects.toMatchObject({ kind: 'input', code: 'no_session' });
    });
});
