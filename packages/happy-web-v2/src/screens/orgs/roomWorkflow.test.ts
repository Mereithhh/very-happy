import { roomSystemText } from './roomSystemText';
import { expect, it } from 'vitest';
import type { OrgRoomDetailView, OrgRoomSummaryView } from '@slopus/happy-wire';
import { acknowledge, roomComposer, type RoomDrafts } from './roomDrafts';
import { inboxRooms } from './inboxRows';
import { mergeRoomHistory } from '@/sync/orgRoomHelpers';

it('orders pinned and recent rooms without changing the shared array and scopes search to unread mentions', () => {
    const rooms = [
        { id: '1', name: 'Lab', createdAt: 1, unreadCount: 0 },
        { id: '2', name: 'Lab Review', createdAt: 3, unreadCount: 4, hasUnreadMention: true },
        { id: '3', name: 'Ops', createdAt: 4, unreadCount: 1 },
    ] as OrgRoomSummaryView[];
    expect(inboxRooms(rooms, ['1'], 'all', '').map(r => r.id)).toEqual(['1', '3', '2']);
    expect(inboxRooms(rooms, [], 'mentions', ' #LAB ').map(r => r.id)).toEqual(['2']);
    expect(inboxRooms(rooms, [], 'unread', '').map(r => r.id)).toEqual(['3', '2']);
    expect(rooms.map(r => r.id)).toEqual(['1', '2', '3']);
});

it('isolates the room and individual thread drafts even across an in-flight reply', () => {
    const drafts: RoomDrafts = new Map();
    const first = roomComposer(drafts, 'a', 'thread');
    first.setState({ draft: 'sent', sending: true });
    const sent = first.getState();
    const next = roomComposer(drafts, 'a', 'other');
    expect(next.getState().draft).toBe('');
    next.setState({ draft: 'typed elsewhere' });
    expect(roomComposer(drafts, 'a').getState().sending).toBe(false);
    expect(roomComposer(drafts, 'b', 'thread').getState().draft).toBe('');
    roomComposer(drafts, 'a', 'thread').setState({ draft: 'new text' });
    acknowledge(first, sent);
    expect(next.getState().draft).toBe('typed elsewhere');
    expect(first.getState().draft).toBe('new text');
    acknowledge(first, first.getState());
    expect(first.getState().draft).toBe('');
});

it('merges only the same room history, deduplicating overlap and keeping current reactions and Bot state', () => {
    const live = {
        room: { id: 'r', orgId: 'org' }, messages: [{ id: 'm2', seq: 2, body: 'new' }],
        activeDispatches: [{ id: 'job' }],
    } as OrgRoomDetailView;
    const history: OrgRoomDetailView = {
        ...live, activeDispatches: [], participants: [],
        messages: [
            { ...live.messages[0], id: 'm1', seq: 1, body: 'first' },
            { ...live.messages[0], body: 'old' },
        ],
    };
    expect(mergeRoomHistory(live, history)?.messages.map(m => m.body)).toEqual(['first', 'new']);
    expect(mergeRoomHistory(live, history)?.activeDispatches).toBe(live.activeDispatches);
    expect(mergeRoomHistory(live, { ...history, room: { ...live.room, orgId: 'other' } })).toBe(live);
});

it('localizes room notices without rewriting a human message or splitting names', () => {
    const body = 'A, B created the room and invited @bot, C';
    expect(roomSystemText({ body, senderKind: 'system' }, true)).toBe('A, B 创建了群聊，邀请了 @bot, C');
    expect(roomSystemText({ body, senderKind: 'human' }, true)).toBe(body);
    expect(roomSystemText({ body, senderKind: 'system' }, false)).toBe(body);
    const ambiguous = 'A invited B invited C';
    expect(roomSystemText({ body: ambiguous, senderKind: 'system' }, true)).toBe(ambiguous);
});
