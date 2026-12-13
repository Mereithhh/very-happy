/**
 * B-1060: Real end-to-end contract tests for `PiRpcBackend` + `PI_TEAMS_EXTENSION`
 * against an actual `pi` CLI binary and a local OpenAI-compatible mock LLM endpoint.
 *
 * Set `VH_TEST_PI_BIN` to test a specific Pi version (e.g. 0.79.10, 0.84.4, 1.10.0);
 * defaults to `pi` on PATH and skips cleanly when no `pi` binary is installed.
 */
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PiRpcBackend } from './PiRpcBackend';
import { isAgentExitError } from '@/agent/acp/acpAgentExit';
import { classifyPiRpcNotice, classifyPiUiNotify } from '@/agent/acp/acpNotices';
import { routeAcpUserText } from '@/agent/acp/acpSlashCommand';
import { parsePiListModels } from '@/daemon/piModels';
import { PI_TEAMS_EXTENSION } from '@/teams/resources';
import type { AgentMessage } from '@/agent/core';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';

function resolveRealPiBin(): string | null {
    const candidate = process.env.VH_TEST_PI_BIN?.trim() || 'pi';
    try {
        execFileSync(candidate, ['--version'], { stdio: 'pipe', timeout: 5_000 });
        return candidate;
    } catch {
        return null;
    }
}

type MockScenario =
    | 'thinking_and_bash'
    | 'bash_error'
    | 'http_400'
    | 'http_500'
    | 'http_429_then_ok'
    | 'bash_for_confirm';

function sseChunk(obj: unknown): string {
    return `data: ${JSON.stringify(obj)}\n\n`;
}

async function startMockOpenAiServer() {
    let mode: MockScenario = 'thinking_and_bash';
    let callCount = 0;

    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            let body: any = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
            callCount += 1;
            const messages = Array.isArray(body.messages) ? body.messages : [];
            const lastIsTool = messages.at(-1)?.role === 'tool';

            if (mode === 'http_400') {
                res.writeHead(400, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Qwen4 mock 400: invalid prompt', type: 'invalid_request_error' } }));
                return;
            }
            if (mode === 'http_500') {
                res.writeHead(500, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Qwen4 mock 500: backend crashed', type: 'server_error' } }));
                return;
            }
            if (mode === 'http_429_then_ok' && callCount === 1) {
                res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
                res.end(JSON.stringify({ error: { message: 'Qwen4 mock 429: rate limit', type: 'rate_limit_error' } }));
                return;
            }

            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            const model = body.model || 'Qwen/Qwen4-35B-A3B';
            const id = `chatcmpl-${callCount}`;

            if ((mode === 'thinking_and_bash' || mode === 'bash_error' || mode === 'bash_for_confirm') && !lastIsTool) {
                const cmd = mode === 'bash_error'
                    ? 'echo "boom-stderr" >&2; exit 2'
                    : mode === 'bash_for_confirm'
                        ? 'echo approved-ok'
                        : 'printf "line1\\nline2\\n"';
                res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Planning tool call.' }, finish_reason: null }] }));
                res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${callCount}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: cmd }) } }] }, finish_reason: null }] }));
                res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }));
                res.write('data: [DONE]\n\n');
                res.end();
                return;
            }

            const reply = lastIsTool ? 'Tool finished cleanly.' : `Reply for ${mode}.`;
            res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Done thinking.' }, finish_reason: null }] }));
            res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] }));
            res.write(sseChunk({ id, object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 } }));
            res.write('data: [DONE]\n\n');
            res.end();
        });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    return {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        setMode(next: MockScenario) { mode = next; callCount = 0; },
        close: () => new Promise<void>((r) => server.close(() => r())),
    };
}

async function startMockHappyMcpServer() {
    const contextReports: any[] = [];
    let toolsListed = 0;
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            if (req.url?.startsWith('/runtime-context/')) {
                try { contextReports.push(JSON.parse(raw)); } catch {}
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end('{}');
                return;
            }
            if (req.url === '/mcp') {
                const rpc = JSON.parse(raw || '{}');
                let result: any = {};
                if (rpc.method === 'initialize') {
                    result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-happy', version: '1' } };
                } else if (rpc.method === 'tools/list') {
                    toolsListed += 1;
                    result = { tools: [{ name: 'change_title', description: 'Set title', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } }] };
                } else if (rpc.method === 'tools/call') {
                    result = { content: [{ type: 'text', text: 'ok' }], isError: false };
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    return {
        mcpUrl: `http://127.0.0.1:${port}/mcp`,
        contextUrl: `http://127.0.0.1:${port}/runtime-context/e2e`,
        contextReports,
        get toolsListed() { return toolsListed; },
        close: () => new Promise<void>((r) => server.close(() => r())),
    };
}

const realPiBin = resolveRealPiBin();

describe.skipIf(!realPiBin)('B-1060 PiRpcBackend real Pi end-to-end contract', () => {
    let root: string;
    let agentDir: string;
    let workDir: string;
    let otherDir: string;
    let happyHome: string;
    let pingExtPath: string;
    let vhExtPath: string;
    let baseEnv: Record<string, string>;
    let llm: Awaited<ReturnType<typeof startMockOpenAiServer>>;
    let happy: Awaited<ReturnType<typeof startMockHappyMcpServer>>;

    beforeAll(async () => {
        root = mkdtempSync(join(tmpdir(), 'vh-pi-e2e-'));
        agentDir = join(root, 'agent');
        workDir = join(root, 'work');
        otherDir = join(root, 'other');
        happyHome = join(root, 'happy-home');
        mkdirSync(agentDir, { recursive: true });
        mkdirSync(workDir, { recursive: true });
        mkdirSync(otherDir, { recursive: true });
        mkdirSync(happyHome, { recursive: true });

        llm = await startMockOpenAiServer();
        happy = await startMockHappyMcpServer();

        writeFileSync(join(agentDir, 'models.json'), JSON.stringify({
            providers: {
                'mock-qwen': {
                    baseUrl: llm.baseUrl,
                    api: 'openai-completions',
                    apiKey: 'mock-key',
                    models: [
                        { id: 'Qwen/Qwen4-35B-A3B', name: 'Qwen4 35B A3B', reasoning: true, contextWindow: 262144, maxTokens: 32768 },
                        { id: 'plain-non-reasoning', name: 'Plain', reasoning: false, contextWindow: 65536, maxTokens: 8192 },
                    ],
                },
            },
        }, null, 2));
        writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({
            defaultProvider: 'mock-qwen',
            defaultModel: 'Qwen/Qwen4-35B-A3B',
            defaultThinkingLevel: 'medium',
            retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 },
        }, null, 2));

        pingExtPath = join(root, 'ping-ext.mjs');
        writeFileSync(pingExtPath, `export default function(pi) {
  pi.registerCommand('ping', {
    description: 'Immediate ping without LLM',
    handler: async (_args, ctx) => { ctx.ui.notify('pong e2e', 'info'); }
  });
}\n`);
        vhExtPath = join(root, 'vh-ext.mjs');
        writeFileSync(vhExtPath, PI_TEAMS_EXTENSION);

        baseEnv = {
            PI_CODING_AGENT_DIR: agentDir,
            NO_PROXY: '127.0.0.1,localhost',
            no_proxy: '127.0.0.1,localhost',
            PI_OFFLINE: '1',
        };
    });

    afterAll(async () => {
        await llm?.close();
        await happy?.close();
        if (root) rmSync(root, { recursive: true, force: true });
    });

    it('parses --list-models, loads PI_TEAMS_EXTENSION, runs thinking + bash + bash error + 429 retry + extension /ping + thinking clamp + resume', async () => {
        const listOut = execFileSync(realPiBin!, ['--list-models'], { env: { ...process.env, ...baseEnv }, encoding: 'utf8', timeout: 15_000 });
        const parsedModels = parsePiListModels(listOut);
        expect(parsedModels.some((m) => m.code === 'mock-qwen/Qwen/Qwen4-35B-A3B' && m.thinking === true)).toBe(true);
        expect(parsedModels.some((m) => m.code === 'mock-qwen/plain-non-reasoning' && m.thinking === false)).toBe(true);

        const events: AgentMessage[] = [];
        const backend = new PiRpcBackend({
            cwd: workDir,
            command: realPiBin!,
            args: ['--no-extensions', '-e', pingExtPath, '-e', vhExtPath],
            env: {
                ...baseEnv,
                HAPPY_MCP_URL: happy.mcpUrl,
                HAPPY_CONTEXT_USAGE_URL: happy.contextUrl,
                HAPPY_SESSION_ID: 'e2e-1',
                HAPPY_HOME_DIR: happyHome,
                HAPPY_PERMISSION_MODE: 'bypassPermissions',
            },
        });
        backend.onMessage((m) => events.push(m));
        let savedFile = '';
        let savedShortId = '';
        try {
            const started = await backend.startSession();
            savedFile = started.agentSessionId!;
            savedShortId = started.sessionId;
            expect(happy.toolsListed).toBeGreaterThanOrEqual(1);

            // Slash commands include both extension /ping and built-in compact.
            const availMsg = events.find((e) => e.type === 'event' && e.name === 'available_commands') as any;
            expect(availMsg).toBeDefined();
            const cmdNames = availMsg.payload.map((c: any) => c.name);
            expect(cmdNames).toContain('ping');
            expect(cmdNames).toContain('compact');
            expect(routeAcpUserText('/compact', cmdNames)).toEqual({ kind: 'command', text: '/compact' });

            // 1. Multi-turn thinking + bash tool
            llm.setMode('thinking_and_bash');
            const out1 = await backend.sendPrompt(started.sessionId, 'run bash');
            expect(out1).toEqual({ stopReason: 'end_turn' });
            expect(events.some((e) => e.type === 'event' && e.name === 'thinking')).toBe(true);
            expect(events.some((e) => e.type === 'tool-call' && (e.args as any).piTool === 'bash')).toBe(true);
            expect(events.some((e) => e.type === 'model-output' && e.textDelta?.includes('Tool finished cleanly.'))).toBe(true);
            expect(happy.contextReports.length).toBeGreaterThan(0);

            // 2. Bash non-zero exit preserves isError=true
            const beforeErr = events.length;
            llm.setMode('bash_error');
            const out2 = await backend.sendPrompt(started.sessionId, 'run failing bash');
            expect(out2).toEqual({ stopReason: 'end_turn' });
            const errResult = events.slice(beforeErr).find((e) => e.type === 'tool-result') as any;
            expect(errResult?.result).toMatchObject({ isError: true });
            expect(String(errResult?.result?.text)).toContain('boom-stderr');

            // 3. HTTP 400 and HTTP 500 surface real provider error instead of end_turn
            llm.setMode('http_400');
            const out400 = await backend.sendPrompt(started.sessionId, 'trigger 400');
            expect(out400.stopReason).toBe('error');
            expect(out400.error).toContain('Qwen4 mock 400');

            llm.setMode('http_500');
            const out500 = await backend.sendPrompt(started.sessionId, 'trigger 500');
            expect(out500.stopReason).toBe('error');
            expect(out500.error).toContain('Qwen4 mock 500');

            // 4. HTTP 429 auto-retry recovers cleanly and emits classifiable retry notices
            const before429 = events.length;
            llm.setMode('http_429_then_ok');
            const out429 = await backend.sendPrompt(started.sessionId, 'trigger 429');
            expect(out429).toEqual({ stopReason: 'end_turn' });
            const retryNotices = events.slice(before429)
                .filter((e) => e.type === 'event' && e.name === 'pi_notice')
                .map((e: any) => classifyPiRpcNotice(e.payload))
                .filter(Boolean);
            expect(retryNotices.some((n) => n?.kind === 'retry')).toBe(true);

            // 5. Extension /ping command settles without hanging and emits notify
            const beforePing = events.length;
            const outPing = await backend.sendPrompt(started.sessionId, '/ping');
            expect(outPing).toEqual({ stopReason: 'end_turn' });
            const uiNotify = events.slice(beforePing).find((e) => e.type === 'event' && e.name === 'pi_ui_notify') as any;
            expect(classifyPiUiNotify(uiNotify?.payload)).toEqual({ kind: 'notify', text: 'pong e2e', level: 'info' });

            // 6. Clamped thinking level on non-reasoning model publishes actual 'off'
            await backend.setSessionModel('mock-qwen/plain-non-reasoning');
            const beforeThink = events.length;
            await backend.setThinkingLevel('high');
            const cfg = events.slice(beforeThink).filter((e) => e.type === 'event' && e.name === 'config_options_update').at(-1) as any;
            const thoughtOpt = cfg.payload.configOptions.find((o: any) => o.category === 'thought_level');
            expect(thoughtOpt.currentValue).toBe('off');
        } finally {
            await backend.dispose();
        }

        // 7. Resume: valid .jsonl loads, missing .jsonl and cross-cwd invalid ID fall back cleanly to fresh live sessions
        const bValid = new PiRpcBackend({ cwd: workDir, command: realPiBin!, args: ['--no-extensions'], env: baseEnv });
        try {
            const res = await bValid.startSession(undefined, { loadSessionId: savedFile });
            expect(res.resumed).toBe('loaded');
        } finally {
            await bValid.dispose();
        }

        const bMissing = new PiRpcBackend({ cwd: workDir, command: realPiBin!, args: ['--no-extensions'], env: baseEnv });
        try {
            const res = await bMissing.startSession(undefined, { loadSessionId: join(root, 'does-not-exist.jsonl') });
            expect(res.resumed).toBe('fresh');
            expect(res.loadFailure).toContain('not found');
        } finally {
            await bMissing.dispose();
        }

        const bCross = new PiRpcBackend({ cwd: otherDir, command: realPiBin!, args: ['--no-extensions'], env: baseEnv });
        try {
            const res = await bCross.startSession(undefined, { loadSessionId: savedShortId });
            expect(res.resumed).toBe('fresh');
            expect(res.loadFailure).toBeTruthy();
            // Confirm fallback process is actually alive and responds to commands!
            const outAfterFallback = await bCross.sendPrompt(res.sessionId, 'check live');
            expect(outAfterFallback.stopReason).toBe('end_turn');
        } finally {
            await bCross.dispose();
        }
    });

    it('recovers cleanly from idle SIGKILL and unblocks pending confirm dialog immediately when reset precedes cancel', async () => {
        // 1. Idle SIGKILL emits status=stopped and subsequent prompt throws AgentExitError
        const events: AgentMessage[] = [];
        const bCrash = new PiRpcBackend({ cwd: workDir, command: realPiBin!, args: ['--no-extensions'], env: baseEnv });
        bCrash.onMessage((m) => events.push(m));
        try {
            const started = await bCrash.startSession();
            const child = (bCrash as any).child;
            const exited = new Promise<void>((r) => child.once('exit', () => setTimeout(r, 50)));
            child.kill('SIGKILL');
            await exited;
            expect(events.some((e) => e.type === 'status' && e.status === 'stopped')).toBe(true);
            try {
                await bCrash.sendPrompt(started.sessionId, 'after crash');
                expect.unreachable('expected AgentExitError');
            } catch (err) {
                expect(isAgentExitError(err)).toBe(true);
            }
        } finally {
            await bCrash.dispose();
        }

        // 2. Pending ctx.ui.confirm in default mode unwinds immediately when reset happens before cancel (no 10s deadlock)
        const confirmCtl: { reject: ((e: Error) => void) | null; arrived: (() => void) | null } = { reject: null, arrived: null };
        const confirmArrived = new Promise<void>((r) => { confirmCtl.arrived = r; });
        const handler: AcpPermissionHandler = {
            handleToolCall() {
                confirmCtl.arrived?.();
                return new Promise((_res, rej) => { confirmCtl.reject = rej; });
            },
        };
        const bConfirm = new PiRpcBackend({
            cwd: workDir,
            command: realPiBin!,
            args: ['--no-extensions', '-e', vhExtPath],
            env: {
                ...baseEnv,
                HAPPY_MCP_URL: happy.mcpUrl,
                HAPPY_SESSION_ID: 'e2e-confirm',
                HAPPY_HOME_DIR: happyHome,
                HAPPY_PERMISSION_MODE: 'default',
            },
            permissionHandler: handler,
        });
        try {
            const started = await bConfirm.startSession();
            llm.setMode('bash_for_confirm');
            const promptPromise = bConfirm.sendPrompt(started.sessionId, 'need confirm');
            await confirmArrived;
            const t0 = Date.now();
            confirmCtl.reject?.(new Error('Permission reset'));
            await bConfirm.cancel(started.sessionId);
            const outcome = await promptPromise;
            expect(Date.now() - t0).toBeLessThan(3_000);
            expect(outcome.stopReason).toBe('cancelled');
        } finally {
            await bConfirm.dispose();
        }
    });
});
