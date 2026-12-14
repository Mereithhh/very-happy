import { describe, expect, it, vi } from 'vitest';
import { createReducer, reducer } from './reducer/reducer';
import { normalizeRawMessage } from './typesRaw';
import { queuedDeliveryMeta } from './messageMeta';
import { takeQueuedPrompt } from '@/screens/session/queuedMessages';
import { toolFileEdits, writtenPathsOf } from '@/screens/session/turnDiffs';
import { parseTestRun } from '@/screens/session/turnTests';
import { getAvailableModels } from '@/components/modelModeOptions';
import { pendingAttachmentKinds, pendingAttachmentsReady } from './attachmentCapabilities';
import { buildCommandItems } from './suggestionCommandItems';
import { launchOnMachine } from '@/assistant/mainAgentLaunch';
import { launchIssue } from '@/utils/agentAvailability';

function complete(args: Record<string, unknown>, result: Record<string, unknown>) {
    const state = createReducer();
    let seq = 0;
    function receive(id: string, ev: Record<string, unknown>) {
        const msg = normalizeRawMessage(id, null, ++seq, {
            role: 'session', content: { type: 'session', data: { id, time: seq, turn: 'one', role: 'agent', ev } },
        } as any);
        expect(msg).not.toBeNull();
        return reducer(state, [{ ...msg!, seq }]).messages;
    }
    receive('start', { t: 'tool-call-start', call: 'tool', name: 'other', title: 'Run', description: 'Run', args });
    const [row] = receive('end', { t: 'tool-call-end', call: 'tool', result });
    if (row?.kind !== 'tool-call') throw new Error('missing tool');
    return row.tool;
}

describe('ACP tool results in the conversation', () => {
    const patch = { type: 'diff', path: 'a.ts', oldText: 'one', newText: 'two' };
    it('retains late diffs along with the text and counts identical echoes once', () => {
        for (const items of [[], [patch]]) {
            const tool = complete({ acpKind: 'edit', items }, { text: 'Saved', diffs: [patch] });
            expect(tool.result).toEqual([{ type: 'text', text: 'Saved' }, patch]);
            expect(writtenPathsOf(tool)).toEqual(['a.ts']);
            expect(toolFileEdits(tool)).toEqual([{ path: 'a.ts', added: 1, removed: 1, renders: [{ oldText: 'one', newText: 'two' }] }]);
        }
    });
    it('prefers the final Antigravity patch over an apparent full-file write', () => {
        const tool = complete({ agyTool: 'write_file', file_path: 'a.ts', content: 'two' }, { text: '', diffs: [patch] });
        expect(toolFileEdits({ ...tool, name: 'Write' })).toMatchObject([{ added: 1, removed: 1, renders: [{ oldText: 'one', newText: 'two' }] }]);
    });
    it('counts a successful dsh edit with no patch as a changed path only', () => {
        const args = { acpKind: 'edit', rawInput: { file_path: '/work/file' } };
        expect(toolFileEdits(complete(args, { text: 'ok' }))).toEqual([{ path: '/work/file', added: null, removed: null, renders: [] }]);
        expect(writtenPathsOf(complete(args, { text: 'Denied', isError: true }))).toEqual([]);
        expect(writtenPathsOf(complete({ ...args, acpKind: 'read' }, { text: 'ok' }))).toEqual([]);
    });
    it('requires a real command, test summary and complete output', () => {
        const args = { acpKind: 'execute', rawInput: { command: 'pnpm vitest run' } };
        const result = { text: 'Tests  8 passed (8)' };
        expect(parseTestRun(complete(args, result))).toMatchObject({ outcome: 'passed', passed: 8 });
        expect(parseTestRun(complete(args, { ...result, truncated: true }))?.outcome).toBe('unknown');
        expect(parseTestRun(complete({ ...args, acpKind: 'read' }, result))).toBeNull();
    });
    it('only uses an Agent card for a linked Antigravity child', () => {
        const args = { agyTool: 'invoke_subagent', sessionSubagent: 'worker' };
        expect(complete(args, { text: 'ok' })).toMatchObject({ name: 'Agent', input: args });
        expect(complete({ agyTool: 'invoke_subagent' }, { text: 'ok' }).name).toBe('other');
    });
});

describe('changing machines and sessions', () => {
    const t = ((key: string) => key) as any;
    it('retains an account only on the same machine and agent', () => {
        const saved = { machineId: 'dev', engine: 'agy' as const, agentProfileId: 'local-id' };
        expect(launchOnMachine('dev', saved)).toEqual({ engine: 'agy', agentProfileId: 'local-id' });
        expect(launchOnMachine('dev', saved, 'dsh')).toEqual({ engine: 'dsh' });
        expect(launchOnMachine('laptop', saved)).toEqual({ engine: 'agy' });
    });
    it('distinguishes unsupported daemon, missing executable and old Node', () => {
        const reason = (cliAvailability: object) => launchIssue({ cliAvailability } as any, 'dsh', t);
        expect(reason({})).toBe('newSessionModal.updateMachineCli');
        expect(reason({ dsh: false })).toBe('newSessionModal.notInstalled');
        expect(reason({ dsh: false, dshNode: 'v22.23.2' })).toBe('newSessionModal.nodeTooOld');
        expect(reason({ dsh: true })).toBeUndefined();
    });
    it.each(['agy', 'dsh'] as const)('gates %s model reset on the running wrapper', flavor => {
        const keys = (version?: string) => getAvailableModels(flavor, {
            flavor, version, models: [{ code: 'real', value: 'Model' }],
        } as any, t).map(m => m.key);
        expect(keys('0.2.265')).toEqual(['default', 'real']);
        expect(keys('0.2.264')).toEqual(['real']);
        expect(keys()).toEqual(['real']);
    });
    it('limits native commands and pending attachments to the chosen agent', () => {
        expect(buildCommandItems(['/custom'], [], { advertisedOnly: true }).map(i => i.command)).toEqual(['custom']);
        expect(pendingAttachmentsReady('dsh', { attachmentKinds: [] })).toBe(false);
        expect(pendingAttachmentsReady('dsh', { attachmentKinds: [], agentRuntime: {} })).toBe(true);
        expect(pendingAttachmentsReady('agy', { attachmentKinds: ['*/*'] })).toBe(true);
        expect(pendingAttachmentKinds('dsh')).toContain('image/png');
        expect(pendingAttachmentKinds('dsh')).not.toContain('*/*');
        expect(pendingAttachmentKinds('agy')).toContain('*/*');
    });
});

describe('taking a queued turn', () => {
    it('uses current approvals and the queued model', () => {
        const snapshot = { permissionMode: 'bypassPermissions' as const, acpMode: 'auto', model: 'chosen', effort: 'high' };
        expect(queuedDeliveryMeta(snapshot, { permissionMode: 'default', model: 'later' })).toEqual({
            permissionMode: 'default', model: 'chosen', effort: 'high',
        });
        expect(queuedDeliveryMeta(snapshot, {})).toEqual({ model: 'chosen', effort: 'high' });
    });
    it('does not send or restore after losing a concurrent dequeue', async () => {
        const send = vi.fn(async () => true);
        const restore = vi.fn();
        expect(await takeQueuedPrompt(async () => false, send, restore)).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(restore).not.toHaveBeenCalled();
        expect(await takeQueuedPrompt(async () => true, send, restore)).toBe(true);
        expect(send).toHaveBeenCalledTimes(1);
        expect(restore).not.toHaveBeenCalled();
    });
    it('restores exactly once after a failed send or missing receipt', async () => {
        for (const send of [async () => { throw new Error('offline'); }, async () => null]) {
            const restore = vi.fn();
            await expect(takeQueuedPrompt(async () => true, send, restore)).rejects.toThrow();
            expect(restore).toHaveBeenCalledTimes(1);
        }
    });
});
