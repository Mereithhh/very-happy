import { beforeEach, describe, expect, it } from 'vitest';
import { parseTrackableRoute, tabBelongsToWorkspace, useWorkbenchTabsStore } from './workbenchTabsStore';

describe('B-1040 / B-1046 workbenchTabsStore', () => {
    beforeEach(() => {
        useWorkbenchTabsStore.setState({
            tabs: [],
            activeTabId: null,
            tabBarVisible: false,
            splitPeek: null,
            roomLiveState: {},
        });
    });

    it('tracks active work objects (rooms, sessions, terminals with ?tid=, projects, main-agent, board) and skips admin/settings pages', () => {
        expect(parseTrackableRoute('/org/acme/rooms/room-1')).toMatchObject({
            id: 'room:room-1',
            kind: 'room',
            orgSlug: 'acme',
            roomId: 'room-1',
            workspaceScope: 'org',
        });
        expect(parseTrackableRoute('/session/sess-1')).toMatchObject({
            id: 'session:sess-1',
            kind: 'session',
            sessionId: 'sess-1',
            workspaceScope: 'personal',
        });
        expect(parseTrackableRoute('/terminal/mac-1', '?tid=term-99')).toMatchObject({
            id: 'terminal:term-99',
            kind: 'terminal',
            terminalId: 'term-99',
            path: '/terminal/mac-1?tid=term-99',
        });
        expect(parseTrackableRoute('/projects/proj-42')).toMatchObject({
            id: 'project:proj-42',
            kind: 'project',
            projectId: 'proj-42',
        });
        expect(parseTrackableRoute('/main-agent')).toMatchObject({
            id: 'main-agent',
            kind: 'main-agent',
            workspaceScope: 'personal',
        });
        // Org admin sub-pages & settings/profile do NOT pollute workbench tabs
        expect(parseTrackableRoute('/org/acme', '?tab=security')).toBeNull();
        expect(parseTrackableRoute('/settings/context')).toBeNull();
        expect(parseTrackableRoute('/profile')).toBeNull();
    });

    it('scopes tabs strictly to the active workspace so personal and org tabs never cross-flip', () => {
        const store = useWorkbenchTabsStore.getState();
        const r = store.touchRoute('/org/acme/rooms/r1', '', '#eng')!;
        const s = store.touchRoute('/session/s1', '', 'Deploy fix')!;
        expect(tabBelongsToWorkspace(r, { kind: 'org', slug: 'acme' })).toBe(true);
        expect(tabBelongsToWorkspace(r, { kind: 'org', slug: 'other' })).toBe(false);
        expect(tabBelongsToWorkspace(r, { kind: 'personal' })).toBe(false);
        expect(tabBelongsToWorkspace(s, { kind: 'personal' })).toBe(true);
        expect(tabBelongsToWorkspace(s, { kind: 'org', slug: 'acme' })).toBe(false);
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
