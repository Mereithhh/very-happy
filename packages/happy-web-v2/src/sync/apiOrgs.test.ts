import { describe, expect, it } from 'vitest';
import type { OrgRoomDetailView } from '@slopus/happy-wire';
import {
    dispatchOrgRoomRealtimeEvent,
    extractActiveMentionQuery,
    insertMentionHandle,
    reduceOrgRoomEvent,
    subscribeOrgRoomEvents,
} from './orgRoomHelpers';

describe('B-1034 apiOrgs helpers', () => {
    it('extracts active @mention query at cursor and ignores emails', () => {
        expect(extractActiveMentionQuery('hello @inf', 10)).toEqual({ start: 6, query: 'inf' });
        expect(extractActiveMentionQuery('@', 1)).toEqual({ start: 0, query: '' });
        expect(extractActiveMentionQuery('mail alice@acme', 17)).toBeNull();
        expect(extractActiveMentionQuery('hello world', 11)).toBeNull();
    });

    it('inserts @handle at cursor preserving suffix text', () => {
        const res = insertMentionHandle('hey @in please check', 4, 7, 'infra-bot');
        expect(res.nextText).toBe('hey @infra-bot  please check');
        expect(res.nextCursor).toBe(15);
    });

    it('folds real-time message and dispatch WS events into OrgRoomDetailView idempotently', () => {
        const base: OrgRoomDetailView = {
            room: {
                id: 'r1',
                orgId: 'o1',
                slug: 'war-room',
                name: 'War Room',
                description: null,
                visibility: 'org',
                participantCount: 2,
                agentHandles: ['infra-bot'],
                lastMessageAt: null,
                lastMessagePreview: null,
                createdAt: 100,
            },
            participants: [],
            messages: [{
                id: 'm1',
                roomId: 'r1',
                seq: 1,
                senderKind: 'human',
                senderAccountId: 'u1',
                senderAgentId: null,
                senderName: 'Alice',
                senderHandle: null,
                body: 'hi',
                mentions: [],
                replyToMessageId: null,
                linkedSessionId: null,
                chainDepth: 0,
                createdAt: 100,
            }],
            activeDispatches: [],
        };

        const m2 = { ...base.messages[0], id: 'm2', seq: 2, body: 'pong' };
        const afterMsg = reduceOrgRoomEvent(base, {
            type: 'org-room-event',
            orgId: 'o1',
            roomId: 'r1',
            event: 'message',
            payload: m2,
        });
        expect(afterMsg?.messages.map(m => m.id)).toEqual(['m1', 'm2']);

        // Duplicate message ignored
        const afterDup = reduceOrgRoomEvent(afterMsg, {
            type: 'org-room-event',
            orgId: 'o1',
            roomId: 'r1',
            event: 'message',
            payload: m2,
        });
        expect(afterDup?.messages).toHaveLength(2);

        // Active dispatch added then cleared upon completion
        const runningDispatch = {
            id: 'd1',
            roomId: 'r1',
            orgId: 'o1',
            agentId: 'ag1',
            agentHandle: 'infra-bot',
            agentDisplayName: 'Infra Bot',
            ownerAccountId: 'u1',
            triggerMessageId: 'm1',
            targetMachineId: 'mach1',
            sessionId: 's1',
            status: 'running',
            chainDepth: 1,
            error: null,
            replyMessageId: null,
            createdAt: 100,
            updatedAt: 100,
        };
        const withDispatch = reduceOrgRoomEvent(afterDup, {
            type: 'org-room-event',
            orgId: 'o1',
            roomId: 'r1',
            event: 'dispatch',
            payload: runningDispatch,
        });
        expect(withDispatch?.activeDispatches).toHaveLength(1);

        const cleared = reduceOrgRoomEvent(withDispatch, {
            type: 'org-room-event',
            orgId: 'o1',
            roomId: 'r1',
            event: 'dispatch',
            payload: { ...runningDispatch, status: 'completed' },
        });
        expect(cleared?.activeDispatches).toHaveLength(0);
    });

    it('subscribes and unsubscribes org room realtime listeners', () => {
        const received: string[] = [];
        const unsub = subscribeOrgRoomEvents((e) => received.push(e.roomId));
        dispatchOrgRoomRealtimeEvent({ type: 'org-room-event', orgId: 'o1', roomId: 'r1', event: 'participant', payload: {} });
        unsub();
        dispatchOrgRoomRealtimeEvent({ type: 'org-room-event', orgId: 'o1', roomId: 'r2', event: 'participant', payload: {} });
        expect(received).toEqual(['r1']);
    });
});
