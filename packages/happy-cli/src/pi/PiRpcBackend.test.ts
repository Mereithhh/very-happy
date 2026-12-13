import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { PiRpcBackend } from './PiRpcBackend';
import { missingPiRpcPrerequisites, parsePiSemver, resolvePiBackendMode, splitPiModelSpec, supportsPiAgentSettled } from './piNativeArgs';
import type { AgentMessage } from '@/agent/core';
import { isAgentExitError } from '@/agent/acp/acpAgentExit';
import { routeAcpUserText } from '@/agent/acp/acpSlashCommand';
import { resumePrecheck } from '@/daemon/resumePrecheck';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';
import { parsePiRunnerArgs } from '@/agent/acp/piRunnerArgs';

function createFakePiProcess() {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const rawProc = Object.assign(new EventEmitter(), {
        stdin,
        stdout,
        stderr,
        pid: 4242,
        killed: false,
        kill: vi.fn(() => {
            rawProc.killed = true;
            rawProc.emit('exit', 0, null);
            return true;
        }),
    });
    const proc = rawProc as unknown as ChildProcess;

    const sent: any[] = [];
    let buf = '';
    stdin.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (!line.trim()) continue;
            const parsed = JSON.parse(line);
            sent.push(parsed);
            onCommand?.(parsed);
        }
    });

    let onCommand: ((cmd: any) => void) | undefined;
    const emitLine = (obj: unknown) => {
        stdout.write(JSON.stringify(obj) + '\n');
    };

    return {
        proc,
        sent,
        emitLine,
        setHandler: (fn: (cmd: any) => void) => { onCommand = fn; },
    };
}

describe('B-1017 piNativeArgs', () => {
    it('defaults to native rpc mode and honors HAPPY_PI_BACKEND=acp fallback', () => {
        expect(resolvePiBackendMode({})).toBe('rpc');
        expect(resolvePiBackendMode({ HAPPY_PI_BACKEND: 'acp' })).toBe('acp');
        expect(resolvePiBackendMode({}, (c) => c === 'pi-acp')).toBe('acp');
        expect(resolvePiBackendMode({}, (c) => c === 'pi')).toBe('rpc');
        expect(missingPiRpcPrerequisites((c) => c === 'pi', {})).toEqual([]);
        expect(missingPiRpcPrerequisites(() => false, {})).toEqual(['pi']);
    });

    it('splits provider/model:thinking specs cleanly', () => {
        expect(splitPiModelSpec('anthropic/claude-opus-4-8:max')).toEqual({
            provider: 'anthropic',
            modelId: 'claude-opus-4-8',
            thinking: 'max',
        });
        expect(splitPiModelSpec('openai/gpt-5.6-sol')).toEqual({
            provider: 'openai',
            modelId: 'gpt-5.6-sol',
        });
    });

    it('requires the Pi version that exposes the final agent_settled boundary', () => {
        expect(supportsPiAgentSettled('0.80.3')).toBe(false);
        expect(supportsPiAgentSettled('pi 0.80.4')).toBe(true);
        expect(supportsPiAgentSettled('v1.7.0')).toBe(true);
        expect(supportsPiAgentSettled('unknown')).toBe(false);
    });
});

describe('B-1017 PiRpcBackend', () => {
    it('handles strict newline framing (preserving U+2028), full models/max thinking/extension commands, streaming, stats, steer, and extension UI', async () => {
        const fake = createFakePiProcess();
        const messages: AgentMessage[] = [];
        const permissionHandler = {
            handleToolCall: vi.fn(async (_id: string, toolName: string) => {
                if (toolName === 'PiConfirm') return { decision: 'approved' as const };
                return { decision: 'approved' as const, answers: { q1: 'Option B' } };
            }),
        };

        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_state',
                    success: true,
                    data: {
                        sessionId: 'pi-native-1',
                        sessionFile: '/tmp/pi-native-1.jsonl',
                        model: { provider: 'anthropic', id: 'claude-opus-4-8' },
                        thinkingLevel: 'max',
                    },
                });
            } else if (cmd.type === 'get_available_models') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_available_models',
                    success: true,
                    data: {
                        models: [
                            { provider: 'anthropic', id: 'claude-opus-4-8', name: 'Opus 4.8' },
                            { provider: 'google', id: 'gemini-3-pro', name: 'Gemini 3 Pro' },
                        ],
                    },
                });
            } else if (cmd.type === 'get_available_thinking_levels') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_available_thinking_levels',
                    success: true,
                    data: { levels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] },
                });
            } else if (cmd.type === 'get_commands') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_commands',
                    success: true,
                    data: {
                        commands: [
                            { name: 'my-ext-cmd', source: 'extension', description: 'Extension command' },
                            { name: 'skill:audit', source: 'skill' },
                        ],
                    },
                });
            } else if (cmd.type === 'prompt') {
                fake.emitLine({ id: cmd.id, type: 'response', command: 'prompt', success: true });
                fake.emitLine({ type: 'agent_start' });
                // Include U+2028 line separator to verify strict \n framing!
                fake.emitLine({
                    type: 'message_update',
                    assistantMessageEvent: { type: 'text_delta', delta: 'Hello\u2028world' },
                });
                fake.emitLine({
                    type: 'tool_execution_start',
                    toolCallId: 'tc-1',
                    toolName: 'subagent',
                    args: { agent: 'scout', task: 'check' },
                });
                fake.emitLine({
                    type: 'tool_execution_end',
                    toolCallId: 'tc-1',
                    toolName: 'subagent',
                    result: { content: [{ type: 'text', text: 'Scout report' }] },
                    isError: false,
                });
                fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
                fake.emitLine({ type: 'agent_settled', aborted: false });
            } else if (cmd.type === 'get_session_stats') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_session_stats',
                    success: true,
                    data: { tokens: { input: 100, output: 50, total: 150 }, cost: 0.012 },
                });
            } else if (cmd.type === 'steer' || cmd.type === 'set_model' || cmd.type === 'set_thinking_level' || cmd.type === 'compact') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: {} });
            } else if (cmd.type === 'get_tree') {
                fake.emitLine({ id: cmd.id, type: 'response', command: 'get_tree', success: true, data: { tree: [{ id: 'e1' }], leafId: 'e1' } });
            }
        });

        const backend = new PiRpcBackend({
            cwd: '/repo',
            permissionHandler,
            spawnProcess: () => fake.proc,
        });
        backend.onMessage((m) => messages.push(m));

        const started = await backend.startSession();
        expect(started.sessionId).toBe('pi-native-1');
        expect(started.agentSessionId).toBe('/tmp/pi-native-1.jsonl');

        const configMsg = messages.find((m) => m.type === 'event' && m.name === 'session_config_update');
        expect(configMsg).toBeDefined();
        if (configMsg?.type === 'event') {
            const payload = configMsg.payload as any;
            expect(payload.slashCommands).toEqual(['my-ext-cmd', 'skill:audit']);
            const thoughtOpt = payload.configOptions.find((o: any) => o.id === 'thought_level');
            expect(thoughtOpt.options.map((o: any) => o.value)).toContain('max');
        }
        // B-1060: available_commands is emitted as a bare array with built-in compact included.
        const availCmdsMsg = messages.find((m) => m.type === 'event' && m.name === 'available_commands');
        expect(availCmdsMsg).toBeDefined();
        if (availCmdsMsg?.type === 'event') {
            const names = (availCmdsMsg.payload as Array<{ name: string }>).map((c) => c.name);
            expect(names).toEqual(['my-ext-cmd', 'skill:audit', 'compact']);
            expect(routeAcpUserText('/compact', names)).toEqual({ kind: 'command', text: '/compact' });
        }

        const outcome = await backend.sendPrompt('pi-native-1', 'Hi');
        expect(outcome.stopReason).toBe('end_turn');
        expect(messages.some((m) => m.type === 'model-output' && m.textDelta === 'Hello\u2028world')).toBe(true);
        expect(messages.some((m) => m.type === 'tool-call' && m.toolName === 'subagent')).toBe(true);
        expect(messages.some((m) => m.type === 'tool-result' && m.result === 'Scout report')).toBe(true);

        // Wait one microtask tick for get_session_stats token-count emission
        await new Promise((r) => setTimeout(r, 10));
        expect(messages.some((m) => m.type === 'token-count' && m.totalTokens === 150 && m.costUsd === 0.012)).toBe(true);

        // Native steer & tree
        await backend.steer('adjust direction');
        expect(fake.sent.some((c) => c.type === 'steer' && c.message === 'adjust direction')).toBe(true);
        const tree = await backend.getTree();
        expect(tree.leafId).toBe('e1');

        // Extension UI select & confirm & notify
        fake.emitLine({ type: 'extension_ui_request', id: 'ui-1', method: 'select', title: 'Pick', options: ['Option A', 'Option B'] });
        fake.emitLine({ type: 'extension_ui_request', id: 'ui-2', method: 'notify', message: 'Saved' });
        await new Promise((r) => setTimeout(r, 10));
        expect(fake.sent.some((c) => c.type === 'extension_ui_response' && c.id === 'ui-1' && c.value === 'Option B')).toBe(true);
        expect(messages.some((m) => m.type === 'event' && m.name === 'pi_ui_notify')).toBe(true);

        await backend.dispose();
    });

    it('B-1020: agentSessionId emitted by startSession() passes resumePrecheck, buildResumeLaunch, and parsePiRunnerArgs end-to-end', async () => {
        const longSessionFile = '/mnt/shared/workspace/project/code/.pi/agent/sessions/--mnt-shared-workspace-project-code--/2026-12-03T05-21-24-929Z_01a23a59-abc1-7002-93bc-201c0b63525b.jsonl';
        const fake = createFakePiProcess();
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') {
                fake.emitLine({
                    id: cmd.id,
                    type: 'response',
                    command: 'get_state',
                    success: true,
                    data: { sessionId: '01a23a59-abc1-7002-93bc-201c0b63525b', sessionFile: longSessionFile },
                });
            } else if (cmd.type === 'get_available_models') {
                fake.emitLine({ id: cmd.id, type: 'response', command: 'get_available_models', success: true, data: { models: [] } });
            } else if (cmd.type === 'get_available_thinking_levels') {
                fake.emitLine({ id: cmd.id, type: 'response', command: 'get_available_thinking_levels', success: true, data: { levels: [] } });
            } else if (cmd.type === 'get_commands') {
                fake.emitLine({ id: cmd.id, type: 'response', command: 'get_commands', success: true, data: { commands: [] } });
            }
        });

        const backend = new PiRpcBackend({ cwd: '/mnt/shared/repo', spawnProcess: () => fake.proc });
        const started = await backend.startSession();
        expect(started.agentSessionId).toBe(longSessionFile);

        const metadata = { path: '/mnt/shared/repo', host: 'worker-01', flavor: 'acp', piSessionId: started.agentSessionId } as any;
        expect(resumePrecheck(metadata, { cwdExists: () => true, conversationExists: () => false })).toEqual({ ok: true });

        const launch = buildResumeLaunch({ id: 'happy-1', active: false, metadata }, { startedBy: 'daemon' });
        expect(launch.args[0]).toBe('pi');
        const parsedArgs = parsePiRunnerArgs(launch.args.slice(1));
        expect(parsedArgs.resume).toBe(longSessionFile);

        await backend.dispose();
    });

    it('C-389: waits through extension self-continuation and a long silent tool before dispatching one ordinary prompt', async () => {
        vi.useFakeTimers();
        const fake = createFakePiProcess();
        const messages: AgentMessage[] = [];
        let stateStreaming = false;
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-c389', isStreaming: stateStreaming, isCompacting: false, pendingMessageCount: 0 } });
            } else if (cmd.type === 'get_available_models') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            } else if (cmd.type === 'get_available_thinking_levels') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            } else if (cmd.type === 'get_commands') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            } else if (cmd.type === 'prompt') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: {} });
            }
        });

        const backend = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fake.proc });
        backend.onMessage((message) => messages.push(message));
        try {
            await backend.startSession();

            // An extension starts work without a Very Happy prompt.
            fake.emitLine({ type: 'agent_start' });
            fake.emitLine({ type: 'tool_execution_start', toolCallId: 'silent-1', toolName: 'shell', args: {} });
            const exit = new AbortController();
            const interruptedWait = backend.waitUntilIdle(exit.signal);
            exit.abort();
            await expect(interruptedWait).resolves.toBe(false);
            expect(backend.isProcessing()).toBe(true);
            let promptDispatched = false;
            let promptResolved = false;
            const queuedPrompt = (async () => {
                await backend.waitUntilIdle();
                promptDispatched = true;
                const outcome = await backend.sendPrompt('pi-c389', 'ordinary queued message');
                promptResolved = true;
                return outcome;
            })();

            await vi.advanceTimersByTimeAsync(60_001);
            expect(promptDispatched).toBe(false);
            expect(messages.some((message) => message.type === 'status' && message.status === 'idle')).toBe(false);

            // A handler can defer another run until after agent_settled is written.
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            stateStreaming = true;
            fake.emitLine({ type: 'agent_settled', aborted: false });
            await vi.advanceTimersByTimeAsync(0);
            expect(promptDispatched).toBe(false);
            fake.emitLine({ type: 'agent_start' });
            expect(promptDispatched).toBe(false);

            // Only stable idle releases the queued ordinary message.
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            stateStreaming = false;
            fake.emitLine({ type: 'agent_settled', aborted: false });
            await vi.advanceTimersByTimeAsync(0);
            expect(promptDispatched).toBe(true);
            expect(fake.sent.filter((command) => command.type === 'prompt')).toHaveLength(1);
            expect(promptResolved).toBe(false);

            fake.emitLine({ type: 'agent_start' });
            await vi.advanceTimersByTimeAsync(60_001);
            expect(promptResolved).toBe(false);
            // The delivered prompt can itself auto-continue; the first agent_end
            // must not resolve it or let runAcp publish completed/ready.
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            stateStreaming = true;
            fake.emitLine({ type: 'agent_settled', aborted: false });
            await vi.advanceTimersByTimeAsync(0);
            fake.emitLine({ type: 'agent_start' });
            expect(promptResolved).toBe(false);
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            stateStreaming = false;
            fake.emitLine({ type: 'agent_settled', aborted: false });
            await expect(queuedPrompt).resolves.toEqual({ stopReason: 'end_turn' });
            expect(promptResolved).toBe(true);
        } finally {
            await backend.dispose();
            vi.useRealTimers();
        }
    });

    it('C-389: agent_settled aborted overrides a prior successful agent_end', async () => {
        const fake = createFakePiProcess();
        let stateStreaming = true;
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-abort', isStreaming: stateStreaming } });
            else if (cmd.type === 'get_available_models') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'prompt') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: {} });
        });
        const backend = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fake.proc });
        try {
            await backend.startSession();
            const prompt = backend.sendPrompt('pi-abort', 'stop this');
            fake.emitLine({ type: 'agent_start' });
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            fake.emitLine({ type: 'agent_settled', aborted: true });
            await Promise.resolve();
            fake.emitLine({ type: 'agent_start' });
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            stateStreaming = false;
            fake.emitLine({ type: 'agent_settled', aborted: false });
            await expect(prompt).resolves.toEqual({ stopReason: 'cancelled' });
        } finally {
            await backend.dispose();
        }
    });

    it('B-1060: supports pre-agent_settled Pi (< 0.80.4) via legacy agent_end + get_state settle compatibility mode and rejects unparseable versions', async () => {
        // Unparseable version still fails fast.
        const badFake = createFakePiProcess();
        const badBackend = new PiRpcBackend({
            cwd: '/repo',
            spawnProcess: () => badFake.proc,
            resolveVersion: () => 'not-a-version',
        });
        await expect(badBackend.startSession()).rejects.toThrow('Could not determine pi version');
        expect(badFake.sent).toEqual([]);

        // Pi 0.79.10 / 0.80.3 runs in legacy settle mode: waits through willRetry=true and settles on idle get_state.
        vi.useFakeTimers();
        const fake = createFakePiProcess();
        let streaming = false;
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-legacy', model: { provider: 'p', id: 'qwen', reasoning: true }, thinkingLevel: 'medium', isStreaming: streaming, isCompacting: false, pendingMessageCount: 0 } });
            else if (cmd.type === 'get_available_models') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [{ provider: 'p', id: 'qwen', reasoning: true }] } });
            else if (cmd.type === 'get_available_thinking_levels') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: false, error: 'Unknown command: get_available_thinking_levels' });
            else if (cmd.type === 'get_commands') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'prompt') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true });
        });
        const backend = new PiRpcBackend({
            cwd: '/repo',
            spawnProcess: () => fake.proc,
            resolveVersion: () => '0.79.10',
        });
        const legacyMsgs: AgentMessage[] = [];
        backend.onMessage((m) => legacyMsgs.push(m));
        try {
            await backend.startSession();
            const cfg = legacyMsgs.find((m) => m.type === 'event' && m.name === 'config_options_update') as any;
            expect(cfg.payload.configOptions.find((o: any) => o.category === 'thought_level')?.options.map((o: any) => o.value)).toContain('high');
            const prompt = backend.sendPrompt('pi-legacy', 'hello old pi');
            streaming = true;
            fake.emitLine({ type: 'agent_start' });
            // First attempt fails with willRetry=true — must NOT settle.
            fake.emitLine({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '429 rate limit' } });
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: true });
            await vi.advanceTimersByTimeAsync(100);
            expect(backend.isProcessing()).toBe(true);

            // Retry succeeds and emits final agent_end (no agent_settled on < 0.80.4).
            fake.emitLine({ type: 'agent_start' });
            fake.emitLine({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ok' } });
            fake.emitLine({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
            streaming = false;
            fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
            await vi.advanceTimersByTimeAsync(60);
            await expect(prompt).resolves.toEqual({ stopReason: 'end_turn' });
        } finally {
            await backend.dispose();
            vi.useRealTimers();
        }
    });

    it('B-1060: surfaces HTTP 400/500 provider errors from message_end / turn_end / auto_retry_end instead of end_turn', async () => {
        const fake = createFakePiProcess();
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-err', isStreaming: false } });
            else if (cmd.type === 'get_available_models') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'prompt') {
                fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { disposition: 'started' } });
                fake.emitLine({ type: 'agent_start' });
                fake.emitLine({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '400: invalid prompt' } });
                fake.emitLine({ type: 'turn_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '400: invalid prompt' } });
                fake.emitLine({ type: 'agent_end', messages: [], willRetry: false });
                fake.emitLine({ type: 'agent_settled', aborted: false });
            }
        });
        const backend = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fake.proc });
        try {
            await backend.startSession();
            await expect(backend.sendPrompt('pi-err', 'bad')).resolves.toEqual({
                stopReason: 'error',
                error: '400: invalid prompt',
            });
        } finally {
            await backend.dispose();
        }
    });

    it('B-1060: settles extension slash commands on both Pi >=1.10 (disposition=handled) and Pi <1.10 (idle get_state probe)', async () => {
        // Pi >= 1.10.0 disposition: 'handled' settles immediately.
        const fakeNew = createFakePiProcess();
        fakeNew.setHandler((cmd) => {
            if (cmd.type === 'get_state') fakeNew.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-new', isStreaming: false } });
            else if (cmd.type === 'get_available_models') fakeNew.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fakeNew.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fakeNew.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'prompt') fakeNew.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { disposition: 'handled' } });
        });
        const bNew = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fakeNew.proc });
        try {
            await bNew.startSession();
            await expect(bNew.sendPrompt('pi-new', '/ping')).resolves.toEqual({ stopReason: 'end_turn' });
        } finally {
            await bNew.dispose();
        }

        // Pi < 1.10.0 returns no data on prompt response; settles once idle probe confirms not streaming.
        vi.useFakeTimers();
        const fakeOld = createFakePiProcess();
        fakeOld.setHandler((cmd) => {
            if (cmd.type === 'get_state') fakeOld.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-old', isStreaming: false, isCompacting: false, pendingMessageCount: 0 } });
            else if (cmd.type === 'get_available_models') fakeOld.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fakeOld.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fakeOld.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'prompt') fakeOld.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true });
        });
        const bOld = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fakeOld.proc });
        try {
            await bOld.startSession();
            const prompt = bOld.sendPrompt('pi-old', '/ping');
            await vi.advanceTimersByTimeAsync(60);
            await expect(prompt).resolves.toEqual({ stopReason: 'end_turn' });
        } finally {
            await bOld.dispose();
            vi.useRealTimers();
        }
    });

    it('B-1060: emits status=stopped on idle crash and throws AgentExitError on subsequent prompts', async () => {
        const fake = createFakePiProcess();
        const messages: AgentMessage[] = [];
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-crash' } });
            else if (cmd.type === 'get_available_models') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
        });
        const backend = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fake.proc });
        backend.onMessage((m) => messages.push(m));
        try {
            await backend.startSession();
            (fake.proc.stdin as PassThrough).end();
            fake.proc.emit('exit', null, 'SIGKILL');
            expect(messages.some((m) => m.type === 'status' && m.status === 'stopped' && m.detail?.includes('SIGKILL'))).toBe(true);
            try {
                await backend.sendPrompt('pi-crash', 'after crash');
                expect.unreachable('should throw');
            } catch (err) {
                expect(isAgentExitError(err)).toBe(true);
            }
        } finally {
            await backend.dispose();
        }
    });

    it('B-1060: falls back to a fresh session (resumed=fresh) when session file is missing or --session startup exits', async () => {
        // Case 1: missing absolute .jsonl file pre-checked before spawning.
        const spawnedArgs: string[][] = [];
        const fake1 = createFakePiProcess();
        fake1.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake1.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'fresh-1', sessionFile: '/tmp/fresh-1.jsonl' } });
            else if (cmd.type === 'get_available_models') fake1.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fake1.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fake1.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
        });
        const b1 = new PiRpcBackend({
            cwd: '/repo',
            fileExists: () => false,
            spawnProcess: (_cmd, args) => { spawnedArgs.push(args); return fake1.proc; },
        });
        const r1 = await b1.startSession(undefined, { loadSessionId: '/missing/old.jsonl' });
        expect(r1).toMatchObject({ sessionId: 'fresh-1', resumed: 'fresh' });
        expect(r1.loadFailure).toContain('/missing/old.jsonl');
        expect(spawnedArgs).toHaveLength(1);
        expect(spawnedArgs[0]).not.toContain('--session');
        await b1.dispose();

        // Case 2: --session process exits code 1 during get_state; suppresses stopped status and retries fresh.
        const statuses: AgentMessage[] = [];
        let call = 0;
        const fakeDead = createFakePiProcess();
        const fakeLive = createFakePiProcess();
        fakeDead.setHandler(() => { fakeDead.proc.emit('exit', 1, null); });
        fakeLive.setHandler((cmd) => {
            if (cmd.type === 'get_state') fakeLive.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'fresh-2', sessionFile: '/tmp/fresh-2.jsonl' } });
            else if (cmd.type === 'get_available_models') fakeLive.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [] } });
            else if (cmd.type === 'get_available_thinking_levels') fakeLive.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: [] } });
            else if (cmd.type === 'get_commands') fakeLive.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
        });
        const b2 = new PiRpcBackend({
            cwd: '/repo',
            spawnProcess: () => (++call === 1 ? fakeDead.proc : fakeLive.proc),
        });
        b2.onMessage((m) => { if (m.type === 'status') statuses.push(m); });
        const r2 = await b2.startSession(undefined, { loadSessionId: 'stale-short-id' });
        expect(r2).toMatchObject({ sessionId: 'fresh-2', resumed: 'fresh' });
        expect(r2.loadFailure).toContain('exited');
        expect(statuses.some((m) => m.type === 'status' && m.status === 'stopped')).toBe(false);
        await b2.dispose();
    });

    it('B-1060: setThinkingLevel reads back Pi actual clamped thinkingLevel via get_state', async () => {
        const fake = createFakePiProcess();
        const messages: AgentMessage[] = [];
        fake.setHandler((cmd) => {
            if (cmd.type === 'get_state') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { sessionId: 'pi-clamp', thinkingLevel: 'off' } });
            else if (cmd.type === 'get_available_models') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { models: [{ provider: 'p', id: 'plain' }] } });
            else if (cmd.type === 'get_available_thinking_levels') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { levels: ['off'] } });
            else if (cmd.type === 'get_commands') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { commands: [] } });
            else if (cmd.type === 'set_thinking_level') fake.emitLine({ id: cmd.id, type: 'response', command: cmd.type, success: true });
        });
        const backend = new PiRpcBackend({ cwd: '/repo', spawnProcess: () => fake.proc });
        backend.onMessage((m) => messages.push(m));
        try {
            await backend.startSession();
            await backend.setThinkingLevel('high');
            const cfgEvents = messages.filter((m) => m.type === 'event' && m.name === 'config_options_update');
            const lastOpt = (cfgEvents.at(-1) as any).payload.configOptions.find((o: any) => o.category === 'thought_level');
            expect(lastOpt.currentValue).toBe('off');
        } finally {
            await backend.dispose();
        }
    });

    it('parsePiSemver parses bare, prefixed, and v-prefixed versions', () => {
        expect(parsePiSemver('0.79.10')).toEqual([0, 79, 10]);
        expect(parsePiSemver('pi v1.10.0')).toEqual([1, 10, 0]);
        expect(parsePiSemver('invalid')).toBeNull();
    });
});

it('preserves native pi tool identity, errors and partial output', () => {
    const backend = new PiRpcBackend({} as any);
    const messages: any[] = [];
    backend.onMessage(message => { messages.push(message); });
    const base = { toolCallId: 'test', toolName: 'bash' };
    (backend as any).handleLine({ ...base, type: 'tool_execution_start', args: { command: 'pnpm test' } });
    (backend as any).handleLine({ ...base, type: 'tool_execution_end', isError: true,
        result: { content: [{ type: 'text', text: 'failed' }], details: { truncation: { truncated: true } } } });
    expect(messages[0].args).toMatchObject({ piTool: 'bash', rawInput: { command: 'pnpm test' } });
    expect(messages[1].result).toEqual({ isError: true, text: 'failed', truncated: true });
});
