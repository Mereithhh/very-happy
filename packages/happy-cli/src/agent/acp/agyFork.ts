/**
 * B-1031: Fork an Antigravity CLI (`agy`) conversation via its native ACP
 * `session/fork` RPC (`agy acp --process-per-session`).
 *
 * Returns a fresh `newAgySessionId` backed by a cloned local conversation DB,
 * ready to be attached via `very-happy agy --resume <newAgySessionId>`.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { AgyReplay, MISSING_POINT, type AgyPrompts } from './agyForkPoint';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { sanitizeAgentSessionId } from './acpSessionResume';
import {
    clearStaleAgyApiKeyAuthCache,
    resolveAgyAuthStateCachePath,
    snapshotAgyAuthStateCacheForApiKey,
} from './agyRunner';

const DEFAULT_TIMEOUT_MS = 20_000;

export interface ForkAgySessionOptions {
    command?: string;
    args?: string[];
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    spawnFn?: (command: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'pipe'] }) => ChildProcessWithoutNullStreams;
}

function envWithLocalBin(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const localBin = join(homedir(), '.local', 'bin');
    const pathKey = Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const current = baseEnv[pathKey] ?? '';
    const segments = current.split(delimiter).filter(Boolean);
    if (segments.includes(localBin)) return baseEnv;
    return { ...baseEnv, [pathKey]: current ? `${current}${delimiter}${localBin}` : localBin };
}

function killChildQuietly(child: ChildProcessWithoutNullStreams): void {
    try {
        if (child.exitCode === null && !child.killed) {
            child.kill('SIGTERM');
            const killer = setTimeout(() => {
                try {
                    if (child.exitCode === null) child.kill('SIGKILL');
                } catch { /* ignore */ }
            }, 500);
            killer.unref?.();
        }
    } catch { /* ignore */ }
}

export type AgyRewindBeforeResult = { newAgySessionId: string } | { startFresh: true } | { alreadyBefore: true };

export async function forkAgySession(
    agySessionId: string,
    cwd: string,
    options: ForkAgySessionOptions = {},
): Promise<{ newAgySessionId: string }> {
    const result = await copyAgy(agySessionId, cwd, options);
    if ('startFresh' in result || 'alreadyBefore' in result) throw new Error(MISSING_POINT);
    return result;
}

export async function forkAgyBefore(agySessionId: string, cwd: string, prompts: AgyPrompts, options: ForkAgySessionOptions = {}):
    Promise<{ newAgySessionId: string } | { startFresh: true }> {
    const result = await copyAgy(agySessionId, cwd, options, prompts, false);
    if ('alreadyBefore' in result) throw new Error(MISSING_POINT);
    return result;
}

export function rewindAgyBefore(agySessionId: string, cwd: string, prompts: AgyPrompts, options: ForkAgySessionOptions = {}):
    Promise<AgyRewindBeforeResult> {
    return copyAgy(agySessionId, cwd, options, prompts, true);
}

async function copyAgy(
    agySessionId: string,
    cwd: string,
    options: ForkAgySessionOptions,
    prompts?: AgyPrompts,
    allowAlreadyBefore = false,
): Promise<AgyRewindBeforeResult> {
    const safeSourceId = sanitizeAgentSessionId(agySessionId);
    if (!safeSourceId) {
        throw new Error(`Invalid Antigravity session id for fork: ${agySessionId}`);
    }
    const command = options.command ?? process.env.HAPPY_AGY_PATH ?? 'agy';
    const args = options.args ?? ['acp', '--process-per-session'];
    const timeoutMs = options.timeoutMs ?? (prompts ? 60_000 : DEFAULT_TIMEOUT_MS);
    const spawnFn = options.spawnFn ?? ((cmd, cmdArgs, opts) => spawn(cmd, [...cmdArgs], opts));
    const env = envWithLocalBin(options.env ?? process.env);
    const hasApiKey = Boolean(env.GEMINI_API_KEY?.trim());
    const authCachePath = resolveAgyAuthStateCachePath(env, args);
    if (!hasApiKey) {
        clearStaleAgyApiKeyAuthCache(authCachePath);
    }
    const restoreAuthCache = hasApiKey ? snapshotAgyAuthStateCacheForApiKey(authCachePath) : null;

    return await new Promise<AgyRewindBeforeResult>((resolve, reject) => {
        let settled = false;
        let stdoutBuf = '';
        let stderrTail = '';
        let child: ChildProcessWithoutNullStreams;

        const finish = (outcome: { ok: true; value: AgyRewindBeforeResult } | { ok: false; error: Error }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            restoreAuthCache?.();
            if (child) killChildQuietly(child);
            if (outcome.ok) resolve(outcome.value);
            else reject(outcome.error);
        };

        const timer = setTimeout(() => {
            finish({ ok: false, error: new Error(`Antigravity session/fork timed out after ${Math.round(timeoutMs / 1000)}s`) });
        }, timeoutMs);
        timer.unref?.();

        try {
            child = spawnFn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (err) {
            finish({ ok: false, error: new Error(`Failed to launch ${command} for session/fork: ${err instanceof Error ? err.message : String(err)}`) });
            return;
        }

        const sendRpc = (id: number, method: string, params: Record<string, unknown>) => {
            try {
                child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
            } catch (err) {
                finish({ ok: false, error: new Error(`Failed writing ${method} to ${command}: ${err instanceof Error ? err.message : String(err)}`) });
            }
        };

        const request = { sessionId: safeSourceId, cwd, mcpServers: [] };
        const decoder = new StringDecoder('utf8');
        let loading: { id: string; replay: AgyReplay } | undefined;
        let expected: string | undefined;
        const begin = () => {
            if (!prompts) return sendRpc(3, 'session/fork', request);
            loading = { id: safeSourceId, replay: new AgyReplay() };
            sendRpc(4, 'session/load', request);
        };
        const rejectPoint = () => finish({ ok: false, error: new Error(MISSING_POINT) });

        child.stderr.on('data', (chunk: Buffer | string) => {
            stderrTail = (stderrTail + chunk.toString()).slice(-1000);
        });

        child.stdout.on('data', (chunk: Buffer | string) => {
            stdoutBuf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
            const lines = stdoutBuf.split('\n');
            stdoutBuf = lines.pop() ?? '';
            for (const raw of lines) {
                const line = raw.trim();
                if (!line) continue;
                let msg: { method?: string; params?: { sessionId?: string; update?: Parameters<AgyReplay['add']>[0] }; id?: unknown; result?: Record<string, unknown>; error?: { message?: string; code?: number } };
                try {
                    msg = JSON.parse(line);
                } catch {
                    continue;
                }
                if (settled) return;
                if (loading && msg.method === 'session/update' && msg.params?.sessionId === loading.id && msg.params.update) {
                    loading.replay.add(msg.params.update);
                    continue;
                }
                if (prompts && (msg.id === 4 || msg.id === 5)) {
                    if (!loading || msg.error || msg.result?.sessionId !== loading.id) return rejectPoint();
                    const { replay, id } = loading;
                    loading = undefined;
                    if (msg.id === 5) {
                        if (!expected || replay.digest() !== expected) return rejectPoint();
                        return finish({ ok: true, value: { newAgySessionId: id } });
                    }
                    if (allowAlreadyBefore) {
                        let point;
                        try { point = replay.rewindPoint(prompts); } catch { return rejectPoint(); }
                        if (point.kind === 'already-before') return finish({ ok: true, value: { alreadyBefore: true } });
                        if (point.kind === 'start-fresh') return finish({ ok: true, value: { startFresh: true } });
                        expected = point.digest;
                        sendRpc(3, 'session/fork', {
                            ...request, _meta: { jetbrains: { air: { fork: { version: 1, messageId: point.messageId } } } },
                        });
                        continue;
                    }
                    let point;
                    try { point = replay.point(prompts); } catch { return rejectPoint(); }
                    if (!point) return finish({ ok: true, value: { startFresh: true } });
                    expected = point.digest;
                    sendRpc(3, 'session/fork', {
                        ...request, _meta: { jetbrains: { air: { fork: { version: 1, messageId: point.messageId } } } },
                    });
                    continue;
                }
                if (msg.id === 1) {
                    if (msg.error) {
                        finish({ ok: false, error: new Error(`Antigravity ACP initialize failed: ${msg.error.message || JSON.stringify(msg.error)}`) });
                        return;
                    }
                    const methods = Array.isArray(msg.result?.authMethods)
                        ? (msg.result.authMethods as Array<{ id?: unknown }>)
                            .map((m) => (typeof m?.id === 'string' ? m.id : ''))
                            .filter(Boolean)
                        : [];
                    if (methods.length > 0) {
                        const preferApiKey = Boolean(env.GEMINI_API_KEY?.trim()) && methods.includes('gemini-api-key');
                        const methodId = preferApiKey
                            ? 'gemini-api-key'
                            : (methods.includes('oauth-personal') ? 'oauth-personal' : methods[0]);
                        sendRpc(2, 'authenticate', { methodId });
                    } else {
                        begin();
                    }
                } else if (msg.id === 2) {
                    if (msg.error) {
                        finish({ ok: false, error: new Error(`Antigravity ACP authenticate failed: ${msg.error.message || JSON.stringify(msg.error)}`) });
                        return;
                    }
                    begin();
                } else if (msg.id === 3) {
                    if (msg.error) {
                        finish({ ok: false, error: new Error(`Antigravity session/fork failed: ${msg.error.message || JSON.stringify(msg.error)}`) });
                        return;
                    }
                    const forkedId = sanitizeAgentSessionId(msg.result?.sessionId);
                    if (!forkedId || forkedId === safeSourceId) {
                        finish({ ok: false, error: new Error('Antigravity session/fork returned an invalid or empty sessionId') });
                        return;
                    }
                    if (prompts) {
                        // Old agents may ignore the extension and give us the entire chat.
                        // Never spawn until a replay proves this is the exact prefix.
                        loading = { id: forkedId, replay: new AgyReplay() };
                        sendRpc(5, 'session/load', { ...request, sessionId: forkedId });
                        continue;
                    }
                    finish({ ok: true, value: { newAgySessionId: forkedId } });
                    return;
                }
            }
        });

        child.on('error', (err) => {
            finish({ ok: false, error: new Error(`Antigravity ACP process error: ${err.message}`) });
        });

        child.on('exit', (code, signal) => {
            const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(-300)}` : '';
            finish({ ok: false, error: new Error(`Antigravity ACP exited before completing session/fork (code=${code}, signal=${signal})${detail}`) });
        });

        sendRpc(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    });
}
