import { beforeEach, describe, expect, it } from 'vitest';
import { parseTrackableRoute, tabBelongsToWorkspace, useWorkbenchTabsStore, workbenchTabsEnabled } from './workbenchTabsStore';

describe('B-1040 / B-1046 workbenchTabsStore', () => {
    it('B-1057: resolves a pending tab and split pane in place without stealing focus or reviving closed tabs', () => {
        const st = useWorkbenchTabsStore.getState();
        const pending = st.touchRoute('/session/pending-p', '?org=demo&panel=changes')!;
        st.togglePinTab(pending.id);
        st.openSplitPeek({ sessionId: 'pending-p' });
        const active = st.touchRoute('/session/keep')!;
        st.resolvePending('pending-p', 'live');
        expect(useWorkbenchTabsStore.getState()).toMatchObject({
            tabs: [{ sessionId: 'live', pinned: true, path: '/session/live?org=demo&panel=changes' }, { id: active.id }],
            activeTabId: active.id, splitPeek: { sessionId: 'live' },
        });
        const another = st.touchRoute('/session/pending-two')!;
        st.closeTab(another.id);
        st.resolvePending('pending-two', 'two');
        expect(useWorkbenchTabsStore.getState().tabs).toHaveLength(2);
        expect(st.reopenClosedTab({ kind: 'personal' })?.sessionId).toBe('two');
    });

    beforeEach(() => {
        useWorkbenchTabsStore.setState({
            tabs: [],
            closedTabs: [],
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
        expect(parseTrackableRoute('/session/%E0%')).toBeNull();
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

describe('workspace-local tab navigation', () => {
    const state = useWorkbenchTabsStore.getState;
    const org = { kind: 'org', slug: 'alpha' } as const;
    const personal = { kind: 'personal' } as const;
    const ids = () => state().tabs.map((t) => t.id);
    beforeEach(() => {
        useWorkbenchTabsStore.setState({ tabs: [], closedTabs: [], activeTabId: null });
        for (const path of ['/session/s', '/org/alpha/rooms/a', '/org/beta/rooms/b', '/org/alpha/rooms/c']) {
            state().touchRoute(path);
        }
    });

    it('never closes or selects a hidden neighbour, including on the last close', () => {
        expect(state().closeTab('room:c')?.id).toBe('room:a');
        expect(state().closeTab('room:a')).toBeNull();
        expect(state().activeTabId).toBeNull();
        expect(state().reopenClosedTab(personal)).toBeNull();
        expect(state().reopenClosedTab(org)?.id).toBe('room:a');
    });

    it('closes right and others locally, protects pins and updates the actual active id', () => {
        expect(state().closeTabsToRight('room:a')?.id).toBe('room:a');
        expect(ids()).toEqual(['session:s', 'room:a', 'room:b']);
        state().reopenClosedTab(org);
        state().closeOtherTabs('room:a');
        expect(state().activeTabId).toBe('room:a');
        state().togglePinTab('room:a');
        state().reopenClosedTab(org);
        expect(state().closeAllUnpinned(org)?.id).toBe('room:a');
        expect(ids()).toEqual(['room:a', 'session:s', 'room:b']);
    });

    it('retains independent shared tabs and only safe navigation parameters', () => {
        const shared = state().touchRoute('/session/s', '?org=alpha&panel=browse&once=discard')!;
        expect(shared.path).toBe('/session/s?org=alpha&panel=browse');
        expect(tabBelongsToWorkspace(shared, org)).toBe(true);
        expect(ids()).toContain('session:s');
        expect(state().touchRoute('/main-agent', '?inbox=1&once=discard')?.path).toBe('/main-agent?inbox=1');
        for (let i = 0; i < 14; i++) state().touchRoute('/org/alpha/rooms/r' + i);
        expect(ids()).toContain('room:b');
        expect(ids()).toContain('session:s');
        expect(state().tabs.filter((t) => tabBelongsToWorkspace(t, org))).toHaveLength(12);
    });

    it('B-1063: resolves workbenchTabsEnabled per workspace scope', () => {
        const defaults = { workbenchTabsPersonal: false, workbenchTabsOrg: true };
        expect(workbenchTabsEnabled(personal, defaults)).toBe(false);
        expect(workbenchTabsEnabled(org, defaults)).toBe(true);
        const flipped = { workbenchTabsPersonal: true, workbenchTabsOrg: false };
        expect(workbenchTabsEnabled(personal, flipped)).toBe(true);
        expect(workbenchTabsEnabled(org, flipped)).toBe(false);
    });
});
