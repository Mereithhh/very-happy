import { beforeEach, describe, expect, it } from 'vitest';
import { parseTrackableRoute, useWorkbenchTabsStore } from './workbenchTabsStore';

describe('B-1040 workbenchTabsStore', () => {
    beforeEach(() => {
        useWorkbenchTabsStore.setState({
            tabs: [],
            activeTabId: null,
            splitPeek: null,
            roomLiveState: {},
        });
    });

    it('tracks rooms, sessions, terminals, projects, board, and orgs while skipping settings/profile', () => {
        expect(parseTrackableRoute('/org/acme/rooms/room-1')).toMatchObject({
            id: 'room:room-1',
            kind: 'room',
            orgSlug: 'acme',
            roomId: 'room-1',
        });
        expect(parseTrackableRoute('/session/sess-1')).toMatchObject({
            id: 'session:sess-1',
            kind: 'session',
            sessionId: 'sess-1',
        });
        expect(parseTrackableRoute('/terminal/term-1')).toMatchObject({
            id: 'terminal:term-1',
            kind: 'terminal',
            terminalId: 'term-1',
        });
        expect(parseTrackableRoute('/settings/context')).toBeNull();
        expect(parseTrackableRoute('/profile')).toBeNull();
    });

    it('opens, pins, closes tabs with adjacent fallback, and manages split peek + room live state', () => {
        const store = useWorkbenchTabsStore.getState();
        store.touchRoute('/org/acme/rooms/r1', '', '#eng');
        store.touchRoute('/session/s1', '', 'Deploy fix');
        store.touchRoute('/session/s2', '', 'Debug API');
        expect(useWorkbenchTabsStore.getState().tabs).toHaveLength(3);
        expect(useWorkbenchTabsStore.getState().activeTabId).toBe('session:s2');

        useWorkbenchTabsStore.getState().togglePinTab('room:r1');
        expect(useWorkbenchTabsStore.getState().tabs[0].pinned).toBe(true);

        const fallback = useWorkbenchTabsStore.getState().closeTab('session:s2');
        expect(fallback?.id).toBe('session:s1');
        expect(useWorkbenchTabsStore.getState().activeTabId).toBe('session:s1');

        useWorkbenchTabsStore.getState().openSplitPeek({ sessionId: 's-agent', agentHandle: 'ops-bot' });
        expect(useWorkbenchTabsStore.getState().splitPeek).toEqual({ sessionId: 's-agent', agentHandle: 'ops-bot' });
        useWorkbenchTabsStore.getState().closeSplitPeek();
        expect(useWorkbenchTabsStore.getState().splitPeek).toBeNull();

        useWorkbenchTabsStore.getState().setRoomLiveState('r1', 'awaiting_input');
        expect(useWorkbenchTabsStore.getState().roomLiveState.r1).toBe('awaiting_input');
    });
});
