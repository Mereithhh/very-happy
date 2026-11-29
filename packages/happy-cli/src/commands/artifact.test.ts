/**
 * B-994c `very-happy artifact`: argument parsing, the receipt as the last
 * stdout line (also with --json), exit codes 0 / 1 / 2 / 3, get --out.
 */
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAgentArtifactCliReceipt } from '@slopus/happy-wire';
import { createArtifactsClient } from '@/artifacts/client';
import type { ArtifactContext } from '@/artifacts/core';
import { createFakeArtifactServer, type FakeArtifactServer } from '@/artifacts/__fixtures__/fakeArtifactServer';
import { ARTIFACT_HELP, artifactWebLink, parseArtifactArgs, runArtifactCommand } from './artifact';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
let dir: string;
let fake: FakeArtifactServer;
let cwd: string;
const savedSession = process.env.HAPPY_SESSION_ID;

function run(args: string[], server = fake) {
    const out: string[] = [];
    const err: string[] = [];
    const account = tweetnacl.box.keyPair();
    const context = async (): Promise<ArtifactContext> => ({
        client: createArtifactsClient({ token: 't', serverUrl: 'http://fake.invalid', fetch: server.fetch }),
        keys: { contentPublicKey: account.publicKey, contentSecretKey: null },
        sessionId: process.env.HAPPY_SESSION_ID ?? null, cwd: dir, keyCachePath: join(dir, 'keys.json'), home: join(dir, 'home'),
    });
    return runArtifactCommand(args, { out: (l) => out.push(...l.split('\n')), err: (l) => err.push(l), context }).then(code => ({ code, out, err }));
}

beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'vh-b994c-cmd-')));
    fake = createFakeArtifactServer();
    writeFileSync(join(dir, 'page.html'), '<p>1</p>');
    cwd = process.cwd();
    process.chdir(dir);
    delete process.env.HAPPY_SESSION_ID;
});
afterEach(() => {
    process.chdir(cwd);
    if (savedSession === undefined) delete process.env.HAPPY_SESSION_ID; else process.env.HAPPY_SESSION_ID = savedSession;
});

describe('B-994c very-happy artifact', () => {
    it('parses the documented commands and rejects the rest with input errors', () => {
        expect(parseArtifactArgs(['publish', 'a.html', '--title', 'T', '--id', ID, '--kind', 'html', '--json'])).toMatchObject({ action: 'publish', target: 'a.html', title: 'T', id: ID, kind: 'html', json: true });
        expect(parseArtifactArgs(['get', ID, '--version', '3', '--out', 'x.html'])).toMatchObject({ action: 'get', version: 3, out: 'x.html' });
        expect(parseArtifactArgs(['list', '--all'])).toMatchObject({ action: 'list', scope: 'all' });
        expect(parseArtifactArgs(['--help']).action).toBe('help');
        for (const bad of [['frob'], ['publish'], ['publish', 'a', '--id', 'nope'], ['publish', 'a', '--kind', 'pdf'], ['get', 'nope'], ['list', '--session', '--all'], ['delete', ID], ['get', ID, '--yes'], ['publish', 'a', '--title']]) {
            expect(() => parseArtifactArgs(bad), bad.join(' ')).toThrow();
        }
    });

    it('help documents every flag the parser accepts', () => {
        for (const flag of ['--title', '--id', '--kind', '--json', '--version', '--out', '--session', '--all']) expect(ARTIFACT_HELP).toContain(flag);
        expect(ARTIFACT_HELP).not.toMatch(/artifact delete|--yes/);
    });

    it('publish ends with the receipt line; a second publish with --id is v2; --json keeps the receipt last', async () => {
        process.env.HAPPY_SESSION_ID = 'sess-cli';
        const first = await run(['publish', 'page.html', '--title', 'Page']);
        expect(first.code).toBe(0);
        const receipt = parseAgentArtifactCliReceipt(first.out.join('\n'))!;
        expect(receipt.version).toBe(1);
        expect(fake.artifacts.get(receipt.artifactId)!.summary.sessionId).toBe('sess-cli');
        writeFileSync(join(dir, 'page.html'), '<p>2</p>');
        const second = await run(['publish', 'page.html', '--id', receipt.artifactId, '--json']);
        expect(second.code).toBe(0);
        expect(JSON.parse(second.out[0])).toMatchObject({ artifactId: receipt.artifactId, version: 2, title: 'Page' });
        expect(parseAgentArtifactCliReceipt(second.out.join('\n'))).toEqual({ artifactId: receipt.artifactId, version: 2 });

        const got = await run(['get', receipt.artifactId]);
        expect(got.out).toEqual(['<p>2</p>']);
        const old = await run(['get', receipt.artifactId, '--version', '1', '--out', 'v1.html']);
        expect(old.code).toBe(0);
        expect(readFileSync(join(dir, 'v1.html'), 'utf8')).toBe('<p>1</p>');
        // Inside a session list defaults to this session.
        const list = await run(['list', '--json']);
        expect(JSON.parse(list.out[0]).items.map((i: { artifactId: string }) => i.artifactId)).toEqual([receipt.artifactId]);
        expect(fake.calls).toContain('GET /v2/artifacts?sessionId=sess-cli&limit=50');
        const versions = await run(['versions', receipt.artifactId]);
        expect(versions.out.map(l => l.split(' ')[0])).toEqual(['v2', 'v1']);
        // Owner D3: no delete from the CLI — exit 1, a link to the Web, nothing sent to the server.
        const before = fake.calls.length;
        const del = await run(['delete', receipt.artifactId, '--yes']);
        expect(del.code).toBe(1);
        expect(del.err).toEqual([`删除请在 Web 上操作：${artifactWebLink(receipt.artifactId)}`]);
        expect(del.err[0]).toMatch(new RegExp(`/artifacts/${receipt.artifactId}$`));
        expect(fake.calls.length).toBe(before);
        expect(fake.artifacts.size).toBe(1);
        expect((await run(['delete'])).err[0]).toMatch(/删除请在 Web 上操作：.+\/artifacts$/);
    });

    it('exit 1 for bad input or a refused path, 2 for server errors (code printed), 3 for a persistent conflict', async () => {
        expect((await run(['publish'])).code).toBe(1);
        writeFileSync(join(dir, '.env'), 'X=1');
        const env = await run(['publish', '.env']);
        expect(env.code).toBe(1);
        expect(env.err[0]).toContain('refusing to publish');
        const old = await run(['publish', 'page.html'], createFakeArtifactServer({ supported: false }));
        expect(old.code).toBe(2);
        expect(old.err[0]).toContain('does not support artifacts yet');
        fake.failNext(413, { error: 'agent_artifact_bytes_quota_exceeded' });
        const full = await run(['publish', 'page.html']);
        expect(full.code).toBe(2);
        expect(full.err[0]).toMatch(/storage is full .*\(agent_artifact_bytes_quota_exceeded\)$/);

        const first = parseAgentArtifactCliReceipt((await run(['publish', 'page.html'])).out.join('\n'))!;
        const always409 = { ...fake, fetch: (async (input: any, init?: RequestInit) => init?.method === 'POST'
            ? new Response(JSON.stringify({ error: 'agent_artifact_version_mismatch', currentVersion: 5 }), { status: 409 })
            : fake.fetch(input, init)) as typeof fetch };
        expect((await run(['publish', 'page.html', '--id', first.artifactId], always409)).code).toBe(3);
    });

    it('get refuses to print an image without --out', async () => {
        writeFileSync(join(dir, 'a.png'), Buffer.from([1, 2, 3]));
        const id = parseAgentArtifactCliReceipt((await run(['publish', 'a.png'])).out.join('\n'))!.artifactId;
        const res = await run(['get', id]);
        expect(res.code).toBe(1);
        expect(res.err[0]).toContain('--out');
    });
});
