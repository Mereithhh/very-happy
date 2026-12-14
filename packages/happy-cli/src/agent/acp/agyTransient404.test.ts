import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AcpBackend } from './AcpBackend';
import type { AgentMessage } from '../core';

/**
 * Fake `agy acp` stdio server reproducing Antigravity CLI 1.5.x's wire behavior
 * on upstream ESF 404s and streamed `⚠ ...` errors (B-1066):
 * - Scenario "mid-turn-404": streams thinking + tool_call + tool_call_update(completed),
 *   then emits a standalone `agent_message_chunk` with `⚠ NOT_FOUND (code 404): Requested entity was not found.`
 *   and resolves `session/prompt` with `stopReason: "end_turn"`.
 * - Scenario "quota-429": emits `⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded.` + `end_turn`.
 * - Scenario "quoted-prose": emits `⚠ NOT_FOUND (code 404): Requested entity was not found.` followed by
 *   ordinary explanation text in the next chunk, proving normal prose quoting the warning is preserved.
 * - Scenario "prefixed-prose": emits normal prose first, then the warning text in the same segment.
 */
const FAKE_AGY_404_SCRIPT = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function update(sessionId, payload) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: payload } });
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  const reply = (result) => send({ jsonrpc: '2.0', id: req.id, result });

  if (req.method === 'initialize') {
    reply({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.30' },
    });
    return;
  }

  if (req.method === 'session/new') {
    reply({
      sessionId: 'agy-404-session',
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }],
      },
    });
    return;
  }

  if (req.method === 'session/prompt') {
    const sid = req.params.sessionId;
    const text = (req.params.prompt && req.params.prompt[0] && req.params.prompt[0].text) || '';

    if (text === 'mid-turn-404') {
      update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking messaging skill.' } });
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'call-read-1', title: 'read_file', kind: 'read', status: 'in_progress' });
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'call-read-1', title: 'read_file', kind: 'read', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] });
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ NOT_FOUND (code 404): Requested entity was not found.' } });
      reply({ stopReason: 'end_turn' });
      return;
    }

    if (text === 'quota-429') {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded.' } });
      reply({ stopReason: 'end_turn' });
      return;
    }

    if (text === 'quoted-prose') {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ NOT_FOUND (code 404): Requested entity was not found.' } });
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\\nThis error comes from Google ESF.' } });
      reply({ stopReason: 'end_turn' });
      return;
    }

    if (text === 'prefixed-prose') {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The exact error string is:\\n' } });
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ NOT_FOUND (code 404): Requested entity was not found.' } });
      reply({ stopReason: 'end_turn' });
      return;
    }

    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered answer.' } });
    reply({ stopReason: 'end_turn' });
    return;
  }

  reply({});
});
`;

describe('AcpBackend agy streamed error interception (B-1066)', () => {
    it('intercepts mid-turn transient 404 and permanent 429 without leaking raw warning text, while preserving quoted prose', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'agy-404-e2e-'));
        const scriptPath = join(dir, 'fake-agy-404.cjs');
        writeFileSync(scriptPath, FAKE_AGY_404_SCRIPT);

        const backend = new AcpBackend({
            agentName: 'agy',
            cwd: dir,
            command: process.execPath,
            args: [scriptPath],
            env: { HOME: dir },
        });
        const messages: AgentMessage[] = [];
        backend.onMessage((msg) => messages.push(msg));

        try {
            const started = await backend.startSession();

            // 1) Mid-turn 404 after read_file: tool call emitted, warning chunk suppressed, outcome marked transientNotFound error.
            messages.length = 0;
            const midTurn = await backend.sendPrompt(started.sessionId, 'mid-turn-404');
            expect(midTurn).toEqual({
                stopReason: 'error',
                error: 'NOT_FOUND (code 404): Requested entity was not found.',
                transientNotFound: true,
                hadActivity: true,
            });
            expect(messages.some((m) => m.type === 'tool-call')).toBe(true);
            expect(messages.some((m) => m.type === 'model-output')).toBe(false);

            // 2) Permanent streamed error (429): marked stopReason=error, transientNotFound=false, not leaked as model-output.
            messages.length = 0;
            const quota = await backend.sendPrompt(started.sessionId, 'quota-429');
            expect(quota).toEqual({
                stopReason: 'error',
                error: 'RESOURCE_EXHAUSTED (code 429): Quota exceeded.',
                transientNotFound: false,
                hadActivity: false,
            });
            expect(messages.some((m) => m.type === 'model-output')).toBe(false);

            // 3) Prose starting with the warning string followed by more text: flushed verbatim and ends normally.
            messages.length = 0;
            const quoted = await backend.sendPrompt(started.sessionId, 'quoted-prose');
            expect(quoted).toEqual({ stopReason: 'end_turn', hadActivity: true });
            const quotedText = messages
                .filter((m): m is Extract<AgentMessage, { type: 'model-output' }> => m.type === 'model-output')
                .map((m) => m.textDelta ?? '')
                .join('');
            expect(quotedText).toBe('⚠ NOT_FOUND (code 404): Requested entity was not found.\nThis error comes from Google ESF.');

            // 4) Prose preceded by ordinary text in the same segment: kept intact as normal output.
            messages.length = 0;
            const prefixed = await backend.sendPrompt(started.sessionId, 'prefixed-prose');
            expect(prefixed).toEqual({ stopReason: 'end_turn', hadActivity: true });
            const prefixedText = messages
                .filter((m): m is Extract<AgentMessage, { type: 'model-output' }> => m.type === 'model-output')
                .map((m) => m.textDelta ?? '')
                .join('');
            expect(prefixedText).toBe('The exact error string is:\n⚠ NOT_FOUND (code 404): Requested entity was not found.');
        } finally {
            await backend.dispose();
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
