import { handoffNotice, orgHandoffPath, noteRoomReceipt, roomMessageAlreadyRead } from './orgRoomHelpers';
import { describe, expect, it } from 'vitest';
import type { OrgRoomDetailView, OrgRoomDispatchView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { computeMessageReadStatus, indexRoomDispatches, reconcileRoomSnapshot, reduceOrgRoomEvent, roomActivity, type OrgRoomRealtimeEvent } from './orgRoomHelpers';

const mkHuman = (id: string, accountId: string, displayName: string, lastReadSeq?: number): OrgRoomParticipantView => ({
    id,
    kind: 'human',
    accountId,
    agentId: null,
    displayName,
    handle: null,
    boundSessionId: null,
    boundMachineId: null,
    online: true,
    joinedAt: 1000,
    ...(lastReadSeq !== undefined ? { lastReadSeq } : {}),
});

describe('orgRoomHelpers (B-1038 read receipts)', () => {
    it('computes readBy / unreadBy excluding sender and agents', () => {
        const participants: OrgRoomParticipantView[] = [
            mkHuman('p1', 'me', 'Me', 10),
            mkHuman('p2', 'u2', 'Alice', 10),
            mkHuman('p3', 'u3', 'Bob', 5),
            {
                id: 'p4',
                kind: 'agent',
                accountId: null,
                agentId: 'a1',
                displayName: 'Dev Bot',
                handle: 'dev-bot',
                boundSessionId: null,
                boundMachineId: null,
                online: true,
                harness: 'claude',
                joinedAt: 1000,
            },
        ];

        const s1 = computeMessageReadStatus(8, participants, 'me');
        expect(s1.totalOthers).toBe(2);
        expect(s1.readBy.map((p) => p.accountId)).toEqual(['u2']);
        expect(s1.unreadBy.map((p) => p.accountId)).toEqual(['u3']);
        expect(s1.allRead).toBe(false);

        const s2 = computeMessageReadStatus(5, participants, 'me');
        expect(s2.allRead).toBe(true);
        expect(s2.readBy.length).toBe(2);
        expect(s2.unreadBy.length).toBe(0);
    });

    it('folds real-time read events monotonically into participant lastReadSeq', () => {
        const detail = {
            room: { id: 'room-1' },
            participants: [
                mkHuman('p1', 'me', 'Me', 10),
                mkHuman('p2', 'u2', 'Alice', 3),
            ],
            messages: [],
            activeDispatches: [],
        } as unknown as OrgRoomDetailView;

        const updated = reduceOrgRoomEvent(detail, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'read',
            payload: { accountId: 'u2', lastReadSeq: 9 },
        });
        expect(updated?.participants.find((p) => p.accountId === 'u2')?.lastReadSeq).toBe(9);

        // Stale lower seq must not regress
        const afterStale = reduceOrgRoomEvent(updated, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'read',
            payload: { accountId: 'u2', lastReadSeq: 4 },
        });
        expect(afterStale?.participants.find((p) => p.accountId === 'u2')?.lastReadSeq).toBe(9);

        // Pin & unpin real-time events
        const pinned = reduceOrgRoomEvent(afterStale, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'pin',
            payload: { pinnedMessage: { id: 'm1', body: 'Pinned note' } },
        });
        expect(pinned?.pinnedMessage?.id).toBe('m1');

        const unpinned = reduceOrgRoomEvent(pinned, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'pin',
            payload: { pinnedMessage: null },
        });
        expect(unpinned?.pinnedMessage).toBeNull();
    });

    it('B-1040: syncs boundSessionId on participant bind events and retains awaiting_input/cancelled dispatches', () => {
        const detail = {
            room: { id: 'room-1' },
            participants: [
                {
                    id: 'pa-1',
                    kind: 'agent',
                    accountId: 'acc-1',
                    agentId: 'ag-1',
                    displayName: 'Ops Bot',
                    handle: 'ops-bot',
                    boundSessionId: null,
                    boundMachineId: null,
                    online: true,
                    joinedAt: 1000,
                },
            ],
            messages: [],
            activeDispatches: [],
        } as unknown as OrgRoomDetailView;

        const bound = reduceOrgRoomEvent(detail, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'participant',
            payload: { action: 'bound', agentId: 'ag-1', boundSessionId: 'sess-99', boundMachineId: 'm-1' },
        });
        expect(bound?.participants[0].boundSessionId).toBe('sess-99');

        const awaiting = reduceOrgRoomEvent(bound, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'dispatch',
            payload: {
                id: 'd-1',
                roomId: 'room-1',
                orgId: 'org-1',
                agentId: 'ag-1',
                agentHandle: 'ops-bot',
                agentDisplayName: 'Ops Bot',
                ownerAccountId: 'acc-1',
                triggerMessageId: 'm-1',
                targetMachineId: 'm-1',
                sessionId: 'sess-99',
                status: 'awaiting_input',
                phase: 'awaiting_input',
                statusText: 'Waiting for confirmation',
                chainDepth: 1,
                error: null,
                replyMessageId: null,
                createdAt: 1,
                updatedAt: 2,
            },
        });
        expect(awaiting?.activeDispatches).toHaveLength(1);
        expect(awaiting?.activeDispatches[0].status).toBe('awaiting_input');

        const cancelled = reduceOrgRoomEvent(awaiting, {
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'dispatch',
            payload: { ...awaiting!.activeDispatches[0], status: 'cancelled', phase: 'cancelled' },
        });
        expect(cancelled?.activeDispatches).toHaveLength(1);
        expect(cancelled?.activeDispatches[0].status).toBe('cancelled');
    });
});

describe('room work anchored to the triggering message', () => {
    const job = (id: string, updatedAt: number, status: OrgRoomDispatchView['status'] = 'running'): OrgRoomDispatchView => ({
        id, orgId: 'o', roomId: 'r', triggerMessageId: 'ask', agentId: id, agentDisplayName: id,
        agentHandle: id, ownerAccountId: 'me', sessionId: null, targetMachineId: null, status,
        chainDepth: 1, error: null, replyMessageId: null, createdAt: 1, updatedAt,
    });
    const event = (payload: OrgRoomDispatchView): OrgRoomRealtimeEvent => ({
        type: 'org-room-event', orgId: 'o', roomId: 'r', kind: 'dispatch', payload,
    });
    const view = (): OrgRoomDetailView => ({
        room: {
            id: 'r', orgId: 'o', name: 'Research', slug: 'research', description: null, visibility: 'org',
            participantCount: 2, agentHandles: ['a', 'b'], lastMessageSeq: 2, unreadCount: 0,
            lastMessageAt: null, lastMessagePreview: null, createdAt: 1,
        },
        participants: [],
        messages: ['ask', 'other'].map((id, index) => ({
            id, roomId: 'r', seq: index + 1, senderKind: 'human', senderAccountId: 'me', senderAgentId: null,
            senderName: 'Alex', senderHandle: null, body: id, mentions: [], replyToMessageId: null,
            linkedSessionId: null, chainDepth: 0, createdAt: index + 1,
        })),
        activeDispatches: [job('b', 2), job('a', 2)],
    });

    it('keeps siblings stable across progress, timestamp corrections and later messages', () => {
        const next = reduceOrgRoomEvent(view(), event({ ...job('b', 3), createdAt: 0 }))!;
        const last = reduceOrgRoomEvent(next, event(job('a', 4)))!;
        const cards = indexRoomDispatches(last.messages, last.activeDispatches);
        expect(cards.get('ask')?.map(d => d.id)).toEqual(['a', 'b']);
        expect(cards.has('other')).toBe(false);
        expect(indexRoomDispatches([], last.activeDispatches).get(null)).toHaveLength(2);
        expect(reduceOrgRoomEvent(last, event(job('a', 1, 'queued')))).toBe(last);
    });

    it('replays progress during a slow fetch, preserving loaded history and removing completed work once', () => {
        const prev = view();
        const done = event(job('a', 4, 'completed'));
        const live = reduceOrgRoomEvent(prev, done)!;
        const olderPage = { ...prev, messages: prev.messages.slice(1) };
        const merged = reconcileRoomSnapshot(olderPage, live, [done, event(job('b', 5, 'awaiting_input'))])!;
        expect(merged.messages.map(m => m.id)).toEqual(['ask', 'other']);
        expect(merged.activeDispatches.map(d => d.id)).toEqual(['b']);
        expect(roomActivity(live.activeDispatches)).toBe('working');
        expect(roomActivity(merged.activeDispatches)).toBe('awaiting_input');
        expect(reduceOrgRoomEvent(merged, event(job('a', 1, 'queued')))).toBe(merged);
    });

    it('leaves timed-out work available for an explicit retry', () => {
        const current = { ...view(), activeDispatches: [] };
        const timedOut = reduceOrgRoomEvent(current, event(job('a', 4, 'timed_out')))!;
        expect(roomActivity(timedOut.activeDispatches)).toBe('failed');
        const retry = reduceOrgRoomEvent(timedOut, event(job('a', 5, 'queued')))!;
        expect(roomActivity(retry.activeDispatches)).toBe('working');
        expect(retry.activeDispatches).toHaveLength(1);
    });
});

it('late messages below an acknowledged sequence stay read for that account and room only', () => {
    noteRoomReceipt('a', 'room', 12);
    noteRoomReceipt('a', 'room', 2);
    expect(roomMessageAlreadyRead('a', 'room', 11)).toBe(true);
    expect(roomMessageAlreadyRead('b', 'room', 11)).toBe(false);
    expect(roomMessageAlreadyRead('a', 'other', 11)).toBe(false);
    expect(roomMessageAlreadyRead('a', 'room', 13)).toBe(false);
});

describe('direct Bot request notifications', () => {
    const evt = { type: 'org-handoff-event' as const, orgSlug: 'csv', orgId: 'org', handoffId: 'task/a&b',
        status: 'completed', agentHandle: 'dates', intent: 'private question', resultSummary: 'private reply', resultSessionId: 'private session' };
    it('links exactly one request without caching private contents', () => {
        expect(handoffNotice(evt, true)).toBeNull();
        const result = handoffNotice({ ...evt, notify: true }, true);
        expect(result?.href).toBe('/org/csv?tab=todos&handoffId=task%2Fa%26b');
        expect(result?.title).toContain('查看结果');
        expect(JSON.stringify(result)).not.toContain('private');
        expect(handoffNotice({ ...evt, status: 'pending_approval' }, false)?.href).toBe(orgHandoffPath('csv', evt.handoffId));
        expect(handoffNotice({ ...evt, status: 'running', notify: true }, false)).toBeNull();
    });
});

it('does not tell the requester to approve their own room mention', () => {
    expect(handoffNotice({ type: 'org-handoff-event', orgId: 'o', handoffId: 'h', status: 'pending_approval', notify: false }, true)).toBeNull();
});

it('keeps a second prompt distinct while deduplicating replays of the same input request', () => {
    const prompt = (timestamp: number) => handoffNotice({ type: 'org-handoff-event', orgId: 'o', handoffId: 'h',
        status: 'awaiting_input', timestamp, notify: true }, true)!;
    expect(prompt(10).key).toBe(prompt(10).key);
    expect(prompt(10).key).not.toBe(prompt(30).key);
});
