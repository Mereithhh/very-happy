/**
 * B-1031: Fork an Antigravity CLI (`agy`) conversation via its native ACP
 * `session/fork` RPC (`agy acp --process-per-session`).
 *
 * Returns a fresh `newAgySessionId` backed by a cloned local conversation DB,
 * ready to be attached via `very-happy agy --resume <newAgySessionId>`.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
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

export async function forkAgySession(
    agySessionId: string,
    cwd: string,
    options: ForkAgySessionOptions = {},
): Promise<{ newAgySessionId: string }> {
    const safeSourceId = sanitizeAgentSessionId(agySessionId);
    if (!safeSourceId) {
        throw new Error(`Invalid Antigravity session id for fork: ${agySessionId}`);
    }
    const command = options.command ?? process.env.HAPPY_AGY_PATH ?? 'agy';
    const args = options.args ?? ['acp', '--process-per-session'];
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const spawnFn = options.spawnFn ?? ((cmd, cmdArgs, opts) => spawn(cmd, [...cmdArgs], opts));
    const env = envWithLocalBin(options.env ?? process.env);
    const hasApiKey = Boolean(env.GEMINI_API_KEY?.trim());
    const authCachePath = resolveAgyAuthStateCachePath(env, args);
    if (!hasApiKey) {
        clearStaleAgyApiKeyAuthCache(authCachePath);
    }
    const restoreAuthCache = hasApiKey ? snapshotAgyAuthStateCacheForApiKey(authCachePath) : null;

    return await new Promise<{ newAgySessionId: string }>((resolve, reject) => {
        let settled = false;
        let stdoutBuf = '';
        let stderrTail = '';
        let child: ChildProcessWithoutNullStreams;

        const finish = (outcome: { ok: true; id: string } | { ok: false; error: Error }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            restoreAuthCache?.();
            if (child) killChildQuietly(child);
            if (outcome.ok) resolve({ newAgySessionId: outcome.id });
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

        child.stderr.on('data', (chunk: Buffer | string) => {
            stderrTail = (stderrTail + chunk.toString()).slice(-1000);
        });

        child.stdout.on('data', (chunk: Buffer | string) => {
            stdoutBuf += chunk.toString();
            const lines = stdoutBuf.split('\n');
            stdoutBuf = lines.pop() ?? '';
            for (const raw of lines) {
                const line = raw.trim();
                if (!line) continue;
                let msg: { id?: unknown; result?: Record<string, unknown>; error?: { message?: string; code?: number } };
                try {
                    msg = JSON.parse(line);
                } catch {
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
                        sendRpc(3, 'session/fork', { sessionId: safeSourceId, cwd, mcpServers: [] });
                    }
                } else if (msg.id === 2) {
                    if (msg.error) {
                        finish({ ok: false, error: new Error(`Antigravity ACP authenticate failed: ${msg.error.message || JSON.stringify(msg.error)}`) });
                        return;
                    }
                    sendRpc(3, 'session/fork', { sessionId: safeSourceId, cwd, mcpServers: [] });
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
                    finish({ ok: true, id: forkedId });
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
