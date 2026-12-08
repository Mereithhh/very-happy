import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { forkAgySession } from './agyFork';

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
});
