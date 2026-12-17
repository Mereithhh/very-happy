import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { AGY_REWIND_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY } from '@slopus/happy-wire';
import { AgyReplay } from './agyForkPoint';
import { createAgyConversationRewind, planAgyRewindFromLog, type AgyRewindDeps } from './agyConversationRewind';
import { splitAgyModelEffortAlias } from './agyRunner';
import { acpImageBlocks, hydrateReusedImageAttachments } from './promptAttachments';

const userRow = (seq: number, text: string, localId?: string) => ({
    seq,
    localId: localId ?? null,
    body: { role: 'user', content: { type: 'text', text } },
});

const cancelRow = (seq: number, targetLocalKeys: string[]) => ({
    seq,
    localId: null,
    body: { role: 'session', content: { type: 'session', data: { id: `c-${seq}`, time: seq, role: 'agent', ev: { t: 'queue-cancel', targetLocalKeys, reason: 'failed' } } } },
});

const dropRow = (seq: number, fromSeq: number, toSeq?: number) => ({
    seq,
    localId: null,
    body: { role: 'session', content: { type: 'session', data: { id: `d-${seq}`, time: seq, role: 'user', ev: { t: 'transcript-drop', fromSeq, ...(toSeq !== undefined ? { toSeq } : {}), reason: 'edit' } } } },
});

describe('agy in-place conversation rewind', () => {
    it('plans rewind skipping transcript-drop ranges and handles failed/cancelled prompts without restarting', () => {
        // First message failed pre-flight (queue-cancel): agy never executed it.
        const failedFirst = [userRow(2, 'k3.1 pro', 'u1'), cancelRow(4, ['u1'])];
        expect(planAgyRewindFromLog(failedFirst, { sourceId: 'u1', text: 'k3.1 pro' }, false)).toEqual({
            kind: 'already-before',
            freshConversation: true,
            targetSourceId: 'u1',
        });

        // Turn 1 ran, turn 2 failed pre-flight: agy is already right before turn 2.
        const failedSecond = [userRow(1, 'first', 'u1'), userRow(3, 'second', 'u2'), cancelRow(4, ['u2'])];
        expect(planAgyRewindFromLog(failedSecond, { sourceId: 'u2', text: 'second' }, false)).toEqual({
            kind: 'already-before',
            freshConversation: false,
            targetSourceId: 'u2',
        });

        // Turn 1 ran, turn 2 failed, turn 3 ran: deleting turn 2 cuts before turn 3.
        const failedMiddle = [userRow(1, 'first', 'u1'), userRow(3, 'failed', 'u2'), cancelRow(4, ['u2']), userRow(5, 'third', 'u3')];
        expect(planAgyRewindFromLog(failedMiddle, { sourceId: 'u2' }, false)).toEqual({
            kind: 'rewind',
            prompts: { texts: ['first', 'third'], fromStart: true },
            targetSourceId: 'u2',
        });

        // Earlier edit dropped seq 2..4; a second edit on seq 5 aligns cleanly with remaining prompts.
        const afterEdit = [userRow(1, 'first', 'u1'), userRow(2, 'old', 'u2'), dropRow(4, 2), userRow(5, 'revised', 'u3')];
        expect(planAgyRewindFromLog(afterEdit, { sourceId: 'u3' }, false)).toEqual({
            kind: 'rewind',
            prompts: { texts: ['first', 'revised'], fromStart: true },
            targetSourceId: 'u3',
        });

        // Ambiguous text without sourceId is refused instead of guessing.
        expect(() => planAgyRewindFromLog([userRow(1, 'dup', 'u1'), userRow(2, 'dup', 'u2')], { text: 'dup' }, false))
            .toThrow(/Multiple matching messages/);
    });

    it('AgyReplay.rewindPoint recognizes fork, start-fresh, and already-before boundaries', () => {
        const empty = new AgyReplay();
        expect(empty.rewindPoint({ texts: ['never-sent'], fromStart: true })).toEqual({ kind: 'already-before' });

        const replay = new AgyReplay();
        replay.add({ sessionUpdate: 'user_message_chunk', content: { text: 'first' } });
        replay.add({ sessionUpdate: 'agent_message_chunk', messageId: 'm-1', content: { text: 'done 1' } });
        replay.add({ sessionUpdate: 'user_message_chunk', content: { text: 'second' } });
        replay.add({ sessionUpdate: 'agent_message_chunk', messageId: 'm-2', content: { text: 'done 2' } });

        expect(replay.rewindPoint({ texts: ['first'], fromStart: true })).toEqual({ kind: 'start-fresh' });
        expect(replay.rewindPoint({ texts: ['first', 'second'], fromStart: true })).toMatchObject({ kind: 'fork', messageId: 'm-1' });
        expect(replay.rewindPoint({ texts: ['first', 'second', 'never-reached'], fromStart: true })).toEqual({ kind: 'already-before' });
    });

    it('checks attachments before rewinding, stops busy turns, switches conversation, and persists metadata.rewind', async () => {
        const events: string[] = [];
        let released = false;
        let busy = true;
        const makeDeps = (overrides: Partial<AgyRewindDeps> = {}): AgyRewindDeps => ({
            agentSessionId: () => 'agy-old',
            isInherited: () => false,
            isBusy: () => busy,
            stopTurn: vi.fn(async () => { events.push('stop'); busy = false; }),
            waitIdle: vi.fn(async () => { events.push('idle'); return true; }),
            readLog: vi.fn(async () => [userRow(1, 'first', 'u1'), userRow(2, 'second', 'u2')]),
            prepareRewind: vi.fn(async () => { events.push('prepare'); return { newAgySessionId: 'agy-cut' }; }),
            switchConversation: vi.fn(async (nextId) => { events.push(`switch:${nextId ?? 'fresh'}`); return nextId ?? 'agy-fresh'; }),
            record: vi.fn(async (rec) => { events.push(`record:${rec.requestId}:${rec.claudeSessionId}`); }),
            holdPrompts: () => { events.push('hold'); return () => { released = true; events.push('release'); }; },
            ensureAttachments: vi.fn(async () => ({ ok: true as const, attachments: [] })),
            now: () => 1000,
            ...overrides,
        });

        // Missing attachment fails BEFORE stopTurn / prepareRewind / switchConversation.
        const missingDeps = makeDeps({
            ensureAttachments: vi.fn(async () => ({ ok: false as const, missing: ['shot.png'] })),
        });
        const missingRes = await createAgyConversationRewind(missingDeps)({
            action: 'edit', sourceId: 'u2', text: 'second', requestId: 'req-missing',
            attachments: [{ ref: 'r1', name: 'shot.png', mimeType: 'image/png' }],
        });
        expect(missingRes).toMatchObject({ ok: false, code: 'attachment-gone', missing: ['shot.png'] });
        expect(missingDeps.stopTurn).not.toHaveBeenCalled();
        expect(missingDeps.prepareRewind).not.toHaveBeenCalled();
        expect(released).toBe(true);

        // Normal middle-turn rewind stops active turn, forks, switches, records, and releases hold.
        events.length = 0;
        released = false;
        busy = true;
        const d = makeDeps();
        const okRes = await createAgyConversationRewind(d)({
            action: 'edit', sourceId: 'u2', text: 'second', requestId: 'req-1',
        });
        expect(okRes).toEqual({ ok: true, action: 'edit', freshConversation: false, dropsLater: true });
        expect(events).toEqual(['hold', 'stop', 'idle', 'prepare', 'switch:agy-cut', 'record:req-1:agy-cut', 'release']);

        // First-turn rewind starts fresh conversation.
        const freshDeps = makeDeps({
            isBusy: () => false,
            prepareRewind: vi.fn(async () => ({ startFresh: true as const })),
        });
        const freshRes = await createAgyConversationRewind(freshDeps)({
            action: 'delete', sourceId: 'u1', text: 'first', requestId: 'req-2',
        });
        expect(freshRes).toEqual({ ok: true, action: 'delete', freshConversation: true, dropsLater: true });
        expect(freshDeps.switchConversation).toHaveBeenCalledWith(null);
        expect(freshDeps.record).toHaveBeenCalledWith(expect.objectContaining({
            requestId: 'req-2', action: 'delete', sourceClaudeSessionId: 'agy-old', claudeSessionId: 'agy-fresh', state: 'applied', sourceId: 'u1',
        }));

        // Failed-preflight first message needs no prepareRewind or switchConversation.
        const failedDeps = makeDeps({
            isBusy: () => false,
            readLog: vi.fn(async () => [userRow(2, 'k3.1 pro', 'u1'), cancelRow(4, ['u1'])]),
        });
        const failedRes = await createAgyConversationRewind(failedDeps)({
            action: 'delete', sourceId: 'u1', text: 'k3.1 pro', requestId: 'req-3',
        });
        expect(failedRes).toEqual({ ok: true, action: 'delete', freshConversation: true, dropsLater: true });
        expect(failedDeps.prepareRewind).not.toHaveBeenCalled();
        expect(failedDeps.switchConversation).not.toHaveBeenCalled();
    });

    it('splits legacy agy <model>-<thought> aliases without breaking exact or custom gateway models', () => {
        const models = [{ code: 'gemini-4-neon' }, { code: 'gemini-4-carbon' }];
        const thoughts = [{ code: 'low' }, { code: 'medium' }, { code: 'high' }, { code: 'xhigh' }];
        expect(splitAgyModelEffortAlias('gemini-4-neon-xhigh', models, thoughts)).toEqual({ model: 'gemini-4-neon', thought: 'xhigh' });
        expect(splitAgyModelEffortAlias('gemini-4-neon-high', models, thoughts)).toEqual({ model: 'gemini-4-neon', thought: 'high' });
        expect(splitAgyModelEffortAlias('gemini-4-neon', models, thoughts)).toBeNull();
        expect(splitAgyModelEffortAlias('custom-gateway-model', models, thoughts)).toBeNull();
        // When an older agy advertises the combined id directly, do not split it.
        expect(splitAgyModelEffortAlias('gemini-4-neon-xhigh', [...models, { code: 'gemini-4-neon-xhigh' }], thoughts)).toBeNull();
    });

    it('hydrates reused disk-staged image attachments before encoding ACP image blocks', async () => {
        const bytes = new Uint8Array([137, 80, 78, 71]);
        const hydrated = await hydrateReusedImageAttachments(
            [{ data: new Uint8Array(0), mimeType: 'image/png', name: 'shot.png', ref: 'r1', path: '/tmp/shot.png' }],
            [],
            async (path) => {
                expect(path).toBe('/tmp/shot.png');
                return bytes;
            },
        );
        expect(acpImageBlocks(hydrated, true)).toEqual([{
            type: 'image',
            data: Buffer.from(bytes).toString('base64'),
            mimeType: 'image/png',
        }]);
    });

    it('wires agy-rewind-v1, attachment-reuse-v1, startup attachmentKinds, and conversation-rewind in runAcp', () => {
        expect(AGY_REWIND_CAPABILITY).toBe('agy-rewind-v1');
        expect(ATTACHMENT_REUSE_CAPABILITY).toBe('attachment-reuse-v1');
        const src = readFileSync(new URL('./runAcp.ts', import.meta.url), 'utf8');
        expect(src).toContain('AGY_REWIND_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY');
        expect(src).toContain("metadata.attachmentKinds = opts.agentName === 'agy' ? [...CLAUDE_ATTACHMENT_KINDS] : [];");
        expect(src).toContain("session.rpcHandlerManager.registerHandler('conversation-rewind', createAgyConversationRewind({");
    });
});
