import { describe, expect, it } from 'vitest';
import type { OrgRoomDetailView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { computeMessageReadStatus, reduceOrgRoomEvent } from './orgRoomHelpers';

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
});
