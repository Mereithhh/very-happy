import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { forkAgyBefore, forkAgySession } from './agyFork';
import { resolveAgyAuthStateCachePath } from './agyRunner';

function createFakeAcpChild(onMessage: (msg: any, reply: (obj: unknown) => void, child: any) => void) {
    const child = new EventEmitter() as any;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        return true;
    };
    const reply = (obj: unknown) => {
        child.stdout.write(`${JSON.stringify(obj)}\n`);
    };
    let buf = '';
    child.stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
            if (!line.trim()) continue;
            onMessage(JSON.parse(line), reply, child);
        }
    });
    return child as ChildProcessWithoutNullStreams;
}

describe('forkAgySession (B-1031)', () => {
    it('initializes ACP and sends session/fork, returning the forked sessionId', async () => {
        const seen: any[] = [];
        const result = await forkAgySession('1d7ac558-cb55-4b31-b196-950b1c521254', '/repo', {
            spawnFn: () => createFakeAcpChild((msg, reply) => {
                seen.push(msg);
                if (msg.method === 'initialize') {
                    reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
                } else if (msg.method === 'session/fork') {
                    reply({ jsonrpc: '2.0', id: msg.id, result: { sessionId: '4a964403-9cef-48af-ab81-8a0a7a5fd668' } });
                }
            }),
        });
        expect(result).toEqual({ newAgySessionId: '4a964403-9cef-48af-ab81-8a0a7a5fd668' });
        expect(seen.map((m) => m.method)).toEqual(['initialize', 'session/fork']);
        expect(seen[1].params).toEqual({
            sessionId: '1d7ac558-cb55-4b31-b196-950b1c521254',
            cwd: '/repo',
            mcpServers: [],
        });
    });

    it('authenticates before session/fork when initialize advertises authMethods (Linux agy)', async () => {
        const seen: any[] = [];
        const result = await forkAgySession('d0eed099-8016-474d-8d17-fa56a2df10ba', '/tmp', {
            env: { PATH: process.env.PATH ?? '' },
            spawnFn: () => createFakeAcpChild((msg, reply) => {
                seen.push(msg);
                if (msg.method === 'initialize') {
                    reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }] } });
                } else if (msg.method === 'authenticate') {
                    reply({ jsonrpc: '2.0', id: msg.id, result: {} });
                } else if (msg.method === 'session/fork') {
                    reply({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fc14fd2d-d43e-4d3a-b04b-8c8cd11d7799' } });
                }
            }),
        });
        expect(result).toEqual({ newAgySessionId: 'fc14fd2d-d43e-4d3a-b04b-8c8cd11d7799' });
        expect(seen.map((m) => m.method)).toEqual(['initialize', 'authenticate', 'session/fork']);
        expect(seen[1].params).toEqual({ methodId: 'oauth-personal' });
    });

    it('rejects malformed source session ids without spawning', async () => {
        let spawned = false;
        await expect(forkAgySession('../../etc/passwd', '/repo', {
            spawnFn: () => {
                spawned = true;
                throw new Error('should not spawn');
            },
        })).rejects.toThrow(/Invalid Antigravity session id/);
        expect(spawned).toBe(false);
    });

    it('surfaces JSON-RPC fork errors clearly', async () => {
        await expect(forkAgySession('agy-sess-1', '/repo', {
            spawnFn: () => createFakeAcpChild((msg, reply) => {
                if (msg.method === 'initialize') reply({ jsonrpc: '2.0', id: msg.id, result: {} });
                else reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'conversation not found' } });
            }),
        })).rejects.toThrow(/conversation not found/);
    });

    it('rejects when session/fork times out', async () => {
        await expect(forkAgySession('agy-sess-1', '/repo', {
            timeoutMs: 30,
            spawnFn: () => createFakeAcpChild(() => {}),
        })).rejects.toThrow(/timed out/);
    });

    it('clears stale gemini-api-key cache before machine-login fork and restores oauth state after API-key fork (B-1062)', async () => {
        const home = mkdtempSync(join(tmpdir(), 'agy-fork-auth-'));
        try {
            const cachePath = resolveAgyAuthStateCachePath({ HOME: home });
            mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });

            // 1) API-key fork mutates acp-auth-state.json during authenticate, then restores prior oauth-personal
            writeFileSync(cachePath, '{"methodId":"oauth-personal"}');
            await forkAgySession('1d7ac558-cb55-4b31-b196-950b1c521254', '/repo', {
                env: { HOME: home, GEMINI_API_KEY: 'sk-custom', PATH: process.env.PATH ?? '' },
                spawnFn: () => createFakeAcpChild((msg, reply) => {
                    if (msg.method === 'initialize') {
                        reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }] } });
                    } else if (msg.method === 'authenticate') {
                        writeFileSync(cachePath, JSON.stringify({ methodId: msg.params.methodId }));
                        reply({ jsonrpc: '2.0', id: msg.id, result: {} });
                    } else if (msg.method === 'session/fork') {
                        reply({ jsonrpc: '2.0', id: msg.id, result: { sessionId: '4a964403-9cef-48af-ab81-8a0a7a5fd668' } });
                    }
                }),
            });
            expect(readFileSync(cachePath, 'utf8')).toBe('{"methodId":"oauth-personal"}');

            // 2) Machine-login fork clears an already-polluted gemini-api-key cache before spawning
            writeFileSync(cachePath, '{"methodId":"gemini-api-key"}');
            let existedAtSpawn = true;
            await forkAgySession('1d7ac558-cb55-4b31-b196-950b1c521254', '/repo', {
                env: { HOME: home, PATH: process.env.PATH ?? '' },
                spawnFn: () => {
                    existedAtSpawn = existsSync(cachePath);
                    return createFakeAcpChild((msg, reply) => {
                        if (msg.method === 'initialize') reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
                        else if (msg.method === 'session/fork') reply({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fc14fd2d-d43e-4d3a-b04b-8c8cd11d7799' } });
                    });
                },
            });
            expect(existedAtSpawn).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});

describe('Antigravity point fork and read-back', () => {
    const replay = ['first', 'answer one', 'second', 'answer two'];
    function machine(ignored = false, authenticate = false) {
        const seen: any[] = [];
        return { seen, spawnFn: () => createFakeAcpChild((msg, reply) => {
            seen.push(msg);
            const ok = (result: unknown) => reply({ id: msg.id, result });
            if (msg.method === 'initialize') return ok({ authMethods: authenticate ? [{ id: 'oauth-personal' }] : [] });
            if (msg.method === 'authenticate') return ok({});
            if (msg.method === 'session/fork') return ok({ sessionId: 'branch' });
            const { sessionId } = msg.params;
            const lines = sessionId === 'branch' && !ignored ? replay.slice(0, 2) : replay;
            lines.forEach((text, i) => reply({ method: 'session/update', params: { sessionId, update: {
                sessionUpdate: i % 2 ? 'agent_message_chunk' : 'user_message_chunk',
                ...(i % 2 ? { messageId: 'step-' + i } : {}), content: { type: 'text', text },
            } } }));
            ok({ sessionId });
        }) };
    }
    const prompts = { fromStart: true, texts: ['first', 'second'] };
    it.each([true, false])('cuts at the preceding agent message and checks the child, auth=%s', async auth => {
        const fake = machine(false, auth);
        expect(await forkAgyBefore('source', '/repo', prompts, fake)).toEqual({ newAgySessionId: 'branch' });
        expect(fake.seen.slice(-3).map(m => m.method)).toEqual(['session/load', 'session/fork', 'session/load']);
        expect(fake.seen.at(-2).params._meta.jetbrains.air.fork).toEqual({ version: 1, messageId: 'step-1' });
        expect(fake.seen.at(-1).params.sessionId).toBe('branch');
    });
    it('rejects an older runtime silently returning a full copy', async () => {
        await expect(forkAgyBefore('source', '/repo', prompts, machine(true))).rejects.toThrow('No verified');
    });
    it('starts empty before the first prompt, without invoking a full fork', async () => {
        const fake = machine();
        expect(await forkAgyBefore('source', '/repo', { ...prompts, texts: ['first'] }, fake)).toEqual({ startFresh: true });
        expect(fake.seen.map(m => m.method)).toEqual(['initialize', 'session/load']);
    });
});
