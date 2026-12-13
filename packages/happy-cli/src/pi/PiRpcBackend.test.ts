import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { PiRpcBackend } from './PiRpcBackend';
import { missingPiRpcPrerequisites, resolvePiBackendMode, splitPiModelSpec, supportsPiAgentSettled } from './piNativeArgs';
import type { AgentMessage } from '@/agent/core';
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

    it('C-389: refuses a pre-agent_settled Pi RPC version', async () => {
        const fake = createFakePiProcess();
        const backend = new PiRpcBackend({
            cwd: '/repo',
            spawnProcess: () => fake.proc,
            resolveVersion: () => '0.80.3',
        });
        await expect(backend.startSession()).rejects.toThrow('requires pi >= 0.80.4');
        expect(fake.sent).toEqual([]);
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
