import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AcpBackend, isNonRetryableAcpStartupError, startupMessage, withRetry } from './AcpBackend';
import { AGY_AUTH_METHOD_API_KEY, agyFailureHint, resolveAgyAuthStateCachePath } from './agyRunner';
import type { AgentMessage } from '../core';

/**
 * Fake `agy acp` stdio script reproducing `agy` 1.5.x's exact `acp-auth-state.json`
 * + `boot.go` silent sign-in behavior:
 * - `authenticate` persists `{"methodId": ...}` to `<HOME>/.gemini/antigravity-cli/cache/acp-auth-state.json`.
 * - `session/new` and `session/load` check `acp-auth-state.json`:
 *   - if `methodId === "gemini-api-key"`, requires non-empty `GEMINI_API_KEY` env;
 *   - otherwise requires `FAKE_OAUTH_LOGGED_IN === "1"` (simulating local OAuth token);
 *   - when missing, rejects with JSON-RPC `{ code: -32000, message: "Authentication required" }`
 *     and writes a line to `ATTEMPT_LOG` so tests can assert exact attempt counts.
 */
const FAKE_AGY_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const home = process.env.HOME;
const cacheDir = path.join(home, '.gemini', 'antigravity-cli', 'cache');
const cacheFile = path.join(cacheDir, 'acp-auth-state.json');
const attemptLog = process.env.ATTEMPT_LOG;

function recordAttempt(method) {
  if (attemptLog) fs.appendFileSync(attemptLog, method + '\\n');
}

function isAuthenticated() {
  let methodId = null;
  try {
    if (fs.existsSync(cacheFile)) {
      methodId = JSON.parse(fs.readFileSync(cacheFile, 'utf8')).methodId || null;
    }
  } catch {}
  if (methodId === 'gemini-api-key') {
    return Boolean((process.env.GEMINI_API_KEY || '').trim());
  }
  return process.env.FAKE_OAUTH_LOGGED_IN === '1';
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  const reply = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...payload }) + '\\n');
  if (req.method === 'initialize') {
    reply({
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' },
        authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }],
      },
    });
    return;
  }
  if (req.method === 'authenticate') {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ methodId: req.params.methodId }));
    reply({ result: {} });
    return;
  }
  if (req.method === 'session/new' || req.method === 'session/load') {
    recordAttempt(req.method);
    if (!isAuthenticated()) {
      reply({ error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    reply({
      result: {
        sessionId: req.params.sessionId || 'agy-session-created',
        models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }] },
      },
    });
    return;
  }
  reply({ result: {} });
});
`;

describe('AcpBackend Antigravity auth isolation & JSON-RPC -32000 propagation (B-1062)', () => {
    it('preserves plain JSON-RPC rejection objects in withRetry and marks -32000 non-retryable', async () => {
        expect(isNonRetryableAcpStartupError({ code: -32000, message: 'Authentication required' })).toBe(true);
        expect(isNonRetryableAcpStartupError({ code: -32603, message: 'Transient backend failure' })).toBe(false);

        let attempts = 0;
        let caught: unknown;
        try {
            await withRetry(
                async () => {
                    attempts++;
                    throw { code: -32000, message: 'Authentication required' };
                },
                {
                    operationName: 'NewSession',
                    maxAttempts: 3,
                    baseDelayMs: 10,
                    maxDelayMs: 50,
                    shouldRetry: (err) => !isNonRetryableAcpStartupError(err),
                },
            );
        } catch (err) {
            caught = err;
        }
        expect(attempts).toBe(1);
        expect(caught).toEqual({ code: -32000, message: 'Authentication required' });
        expect(startupMessage(caught)).toBe('Authentication required (-32000). Check the login or API account on this machine.');
    });

    it('restores machine OAuth state after an agy-api session and self-heals pre-existing gemini-api-key cache pollution', async () => {
        const home = mkdtempSync(join(tmpdir(), 'agy-backend-e2e-'));
        const scriptPath = join(home, 'fake-agy.cjs');
        writeFileSync(scriptPath, FAKE_AGY_SCRIPT);
        const cachePath = resolveAgyAuthStateCachePath({ HOME: home });
        mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });
        writeFileSync(cachePath, '{"methodId":"oauth-personal"}');

        const backends: AcpBackend[] = [];
        try {
            // 1) Run an API-key session (`agy-api`) which calls authenticate({ methodId: "gemini-api-key" })
            const apiBackend = new AcpBackend({
                agentName: 'agy',
                cwd: home,
                command: process.execPath,
                args: [scriptPath],
                authMethodId: AGY_AUTH_METHOD_API_KEY,
                env: { HOME: home, GEMINI_API_KEY: 'sk-custom-key', FAKE_OAUTH_LOGGED_IN: '1' },
            });
            backends.push(apiBackend);
            const apiStarted = await apiBackend.startSession();
            expect(apiStarted.agentSessionId).toBe('agy-session-created');
            // Prior oauth-personal state was restored as soon as the worker booted
            expect(readFileSync(cachePath, 'utf8')).toBe('{"methodId":"oauth-personal"}');

            // 2) Simulate a host already polluted by CLI <= 0.2.265 (`{"methodId":"gemini-api-key"}` left on disk)
            writeFileSync(cachePath, '{"methodId":"gemini-api-key"}');
            const machineBackend = new AcpBackend({
                agentName: 'agy',
                cwd: home,
                command: process.execPath,
                args: [scriptPath],
                env: { HOME: home, GEMINI_API_KEY: '', FAKE_OAUTH_LOGGED_IN: '1' },
            });
            backends.push(machineBackend);
            const machineStarted = await machineBackend.startSession();
            expect(machineStarted.agentSessionId).toBe('agy-session-created');
            expect(existsSync(cachePath)).toBe(false);

            // 3) Also verify `session/load` resume self-heals a polluted cache
            writeFileSync(cachePath, '{"methodId":"gemini-api-key"}');
            const resumeBackend = new AcpBackend({
                agentName: 'agy',
                cwd: home,
                command: process.execPath,
                args: [scriptPath],
                env: { HOME: home, GEMINI_API_KEY: '', FAKE_OAUTH_LOGGED_IN: '1' },
            });
            backends.push(resumeBackend);
            const resumed = await resumeBackend.startSession(undefined, { loadSessionId: 'existing-conv-123' });
            expect(resumed.resumed).toBe('loaded');
            expect(resumed.agentSessionId).toBe('existing-conv-123');
        } finally {
            await Promise.all(backends.map((b) => b.dispose().catch(() => undefined)));
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('surfaces -32000 Authentication required immediately without retrying 3 times when machine is genuinely signed out', async () => {
        const home = mkdtempSync(join(tmpdir(), 'agy-signed-out-'));
        const scriptPath = join(home, 'fake-agy.cjs');
        const attemptLog = join(home, 'attempts.log');
        writeFileSync(scriptPath, FAKE_AGY_SCRIPT);

        const events: AgentMessage[] = [];
        const backend = new AcpBackend({
            agentName: 'agy',
            cwd: home,
            command: process.execPath,
            args: [scriptPath],
            env: { HOME: home, GEMINI_API_KEY: '', FAKE_OAUTH_LOGGED_IN: '0', ATTEMPT_LOG: attemptLog },
        });
        backend.onMessage((msg) => events.push(msg));

        try {
            await expect(backend.startSession()).rejects.toThrow(/Authentication required \(-32000\)/);
            const attempts = readFileSync(attemptLog, 'utf8').trim().split('\n').filter(Boolean);
            expect(attempts).toEqual(['session/new']);

            const errorStatus = events.find((e) => e.type === 'status' && e.status === 'error') as { detail?: string } | undefined;
            expect(errorStatus?.detail).toContain('-32000');
            expect(agyFailureHint(errorStatus?.detail, false)).toContain('agy acp --login');
        } finally {
            await backend.dispose().catch(() => undefined);
            rmSync(home, { recursive: true, force: true });
        }
    });
});
