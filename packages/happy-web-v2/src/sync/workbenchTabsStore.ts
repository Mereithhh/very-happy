import { create } from 'zustand';

export type WorkbenchTabKind = 'room' | 'session' | 'terminal' | 'project' | 'board' | 'main-agent' | 'org';

export interface WorkbenchTab {
    id: string;
    kind: WorkbenchTabKind;
    path: string;
    title: string;
    orgSlug?: string;
    roomId?: string;
    sessionId?: string;
    terminalId?: string;
    projectId?: string;
    orgTab?: string;
    orgTeamId?: string;
    workspaceScope?: 'personal' | 'org';
    pinned?: boolean;
    lastActiveAt: number;
}

export function tabBelongsToWorkspace(
    tab: WorkbenchTab,
    activeWorkspace: { kind: 'personal' } | { kind: 'org'; slug: string },
): boolean {
    if (activeWorkspace.kind === 'org') {
        return tab.orgSlug === activeWorkspace.slug;
    }
    return !tab.orgSlug && tab.workspaceScope !== 'org';
}

export interface SplitPeekTarget {
    sessionId: string;
    title?: string;
    agentHandle?: string;
}

export type RoomDispatchLiveState = 'idle' | 'working' | 'awaiting_input' | 'failed';

const STORAGE_KEY = 'vh.workbench.tabs.v1';
const MAX_UNPINNED_TABS = 12;
const MAX_CLOSED_HISTORY = 15;

export function parseTrackableRoute(pathname: string, search = ''): Omit<WorkbenchTab, 'lastActiveAt'> | null {
    const cleanPath = pathname.replace(/\/+$/, '') || '/';
    const roomMatch = /^\/org\/([^/]+)\/rooms\/([^/]+)$/.exec(cleanPath);
    if (roomMatch) {
        const orgSlug = decodeURIComponent(roomMatch[1]);
        const roomId = decodeURIComponent(roomMatch[2]);
        return {
            id: `room:${roomId}`,
            kind: 'room',
            path: cleanPath,
            title: `#${roomId.slice(0, 8)}`,
            orgSlug,
            roomId,
            workspaceScope: 'org',
        };
    }

    const sessionMatch = /^\/session\/([^/]+)$/.exec(cleanPath);
    if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        return {
            id: `session:${sessionId}`,
            kind: 'session',
            path: cleanPath,
            title: sessionId.slice(0, 12),
            sessionId,
            workspaceScope: 'personal',
        };
    }

    const terminalMatch = /^\/terminal\/([^/]+)$/.exec(cleanPath);
    if (terminalMatch) {
        const machineId = decodeURIComponent(terminalMatch[1]);
        const params = new URLSearchParams(search);
        const tid = params.get('tid')?.trim() || '';
        const terminalId = tid || machineId;
        const fullPath = tid ? `${cleanPath}?tid=${encodeURIComponent(tid)}` : cleanPath;
        return {
            id: `terminal:${terminalId}`,
            kind: 'terminal',
            path: fullPath,
            title: 'Terminal',
            terminalId,
            workspaceScope: 'personal',
        };
    }

    const projectMatch = /^\/projects?\/([^/]+)$/.exec(cleanPath);
    if (projectMatch) {
        const projectId = decodeURIComponent(projectMatch[1]);
        return {
            id: `project:${projectId}`,
            kind: 'project',
            path: cleanPath,
            title: 'Project',
            projectId,
            workspaceScope: 'personal',
        };
    }

    if (cleanPath === '/main-agent') {
        return {
            id: 'main-agent',
            kind: 'main-agent',
            path: '/main-agent',
            title: 'Main Agent',
            workspaceScope: 'personal',
        };
    }

    if (cleanPath === '/board') {
        return {
            id: 'board',
            kind: 'board',
            path: '/board',
            title: 'Task Board',
            workspaceScope: 'personal',
        };
    }

    // B-1046: Only track active work objects (rooms, sessions, terminals, projects, main-agent, board).
    // Org admin/settings/people/security/context sub-pages do NOT pollute the workbench tab bar.
    return null;
}

function loadInitialTabs(): WorkbenchTab[] {
    try {
        const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY) : null;
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (t: unknown): t is WorkbenchTab =>
                Boolean(t && typeof t === 'object' && typeof (t as WorkbenchTab).id === 'string' && typeof (t as WorkbenchTab).path === 'string'),
        ).slice(0, MAX_UNPINNED_TABS + 8);
    } catch {
        return [];
    }
}

function persistTabs(tabs: WorkbenchTab[]): void {
    try {
        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(STORAGE_KEY, JSON.stringify(tabs));
        }
    } catch {
        // Ignore private browsing / quota errors.
    }
}

function enforceCap(tabs: WorkbenchTab[], keepId: string): WorkbenchTab[] {
    const pinned = tabs.filter((t) => t.pinned);
    const unpinned = tabs.filter((t) => !t.pinned);
    if (unpinned.length <= MAX_UNPINNED_TABS) return tabs;
    const removable = unpinned
        .filter((t) => t.id !== keepId)
        .sort((a, b) => a.lastActiveAt - b.lastActiveAt);
    const dropCount = unpinned.length - MAX_UNPINNED_TABS;
    const dropIds = new Set(removable.slice(0, dropCount).map((t) => t.id));
    return [...pinned, ...unpinned.filter((t) => !dropIds.has(t.id))];
}

interface WorkbenchTabsState {
    tabs: WorkbenchTab[];
    closedTabs: WorkbenchTab[];
    activeTabId: string | null;
    tabBarVisible: boolean;
    splitPeek: SplitPeekTarget | null;
    roomLiveState: Record<string, RoomDispatchLiveState>;
    setTabBarVisible: (visible: boolean) => void;
    touchRoute: (pathname: string, search?: string, titleOverride?: string) => WorkbenchTab | null;
    openTab: (tab: Omit<WorkbenchTab, 'lastActiveAt'>) => void;
    closeTab: (id: string) => WorkbenchTab | null;
    reopenClosedTab: () => WorkbenchTab | null;
    closeOtherTabs: (id: string) => void;
    closeTabsToRight: (id: string) => void;
    closeAllUnpinned: () => WorkbenchTab | null;
    togglePinTab: (id: string) => void;
    updateTabTitle: (id: string, title: string) => void;
    openSplitPeek: (target: SplitPeekTarget) => void;
    closeSplitPeek: () => void;
    setRoomLiveState: (roomId: string, state: RoomDispatchLiveState) => void;
}

export const useWorkbenchTabsStore = create<WorkbenchTabsState>((set, get) => ({
    tabs: loadInitialTabs().filter((t) => t.kind !== 'org'),
    closedTabs: [],
    activeTabId: null,
    tabBarVisible: false,
    splitPeek: null,
    roomLiveState: {},

    setTabBarVisible: (visible) => {
        if (get().tabBarVisible !== visible) set({ tabBarVisible: visible });
    },

    touchRoute: (pathname, search = '', titleOverride) => {
        const parsed = parseTrackableRoute(pathname, search);
        if (!parsed) {
            if (get().activeTabId !== null) set({ activeTabId: null });
            return null;
        }
        const now = Date.now();
        const prev = get().tabs;
        const existingIdx = prev.findIndex((t) => t.id === parsed.id);
        let nextTabs: WorkbenchTab[];
        let active: WorkbenchTab;
        if (existingIdx >= 0) {
            const cur = prev[existingIdx];
            active = {
                ...cur,
                path: parsed.path,
                title: titleOverride || cur.title || parsed.title,
                lastActiveAt: now,
            };
            nextTabs = prev.map((t, i) => (i === existingIdx ? active : t));
        } else {
            active = {
                ...parsed,
                title: titleOverride || parsed.title,
                lastActiveAt: now,
            };
            nextTabs = enforceCap([...prev, active], active.id);
        }
        persistTabs(nextTabs);
        set({ tabs: nextTabs, activeTabId: active.id });
        return active;
    },

    openTab: (tab) => {
        const now = Date.now();
        const prev = get().tabs;
        const existingIdx = prev.findIndex((t) => t.id === tab.id);
        let nextTabs: WorkbenchTab[];
        if (existingIdx >= 0) {
            nextTabs = prev.map((t, i) => (i === existingIdx ? { ...t, ...tab, lastActiveAt: now } : t));
        } else {
            nextTabs = enforceCap([...prev, { ...tab, lastActiveAt: now }], tab.id);
        }
        persistTabs(nextTabs);
        set({ tabs: nextTabs, activeTabId: tab.id });
    },

    closeTab: (id) => {
        const prev = get().tabs;
        const idx = prev.findIndex((t) => t.id === id);
        if (idx < 0) return null;
        const closed = prev[idx]!;
        const nextTabs = prev.filter((t) => t.id !== id);
        const wasActive = get().activeTabId === id;
        const fallback = wasActive ? (nextTabs[idx] ?? nextTabs[idx - 1] ?? null) : null;
        const nextClosed = [closed, ...get().closedTabs.filter((t) => t.id !== closed.id)].slice(0, MAX_CLOSED_HISTORY);
        persistTabs(nextTabs);
        set({
            tabs: nextTabs,
            closedTabs: nextClosed,
            ...(wasActive ? { activeTabId: fallback?.id ?? null } : {}),
        });
        return fallback;
    },

    reopenClosedTab: () => {
        const [latest, ...rest] = get().closedTabs;
        if (!latest) return null;
        const now = Date.now();
        const restored: WorkbenchTab = { ...latest, lastActiveAt: now };
        const prev = get().tabs.filter((t) => t.id !== restored.id);
        const nextTabs = enforceCap([...prev, restored], restored.id);
        persistTabs(nextTabs);
        set({ tabs: nextTabs, closedTabs: rest, activeTabId: restored.id });
        return restored;
    },

    closeOtherTabs: (id) => {
        const prev = get().tabs;
        const removed = prev.filter((t) => t.id !== id && !t.pinned);
        const nextTabs = prev.filter((t) => t.id === id || t.pinned);
        const nextClosed = [...removed.reverse(), ...get().closedTabs.filter((c) => !removed.some((r) => r.id === c.id))].slice(0, MAX_CLOSED_HISTORY);
        persistTabs(nextTabs);
        set({ tabs: nextTabs, closedTabs: nextClosed });
    },

    closeTabsToRight: (id) => {
        const prev = get().tabs;
        const idx = prev.findIndex((t) => t.id === id);
        if (idx < 0) return;
        const removed = prev.filter((t, i) => i > idx && !t.pinned);
        const nextTabs = prev.filter((t, i) => i <= idx || t.pinned);
        const nextClosed = [...removed.reverse(), ...get().closedTabs.filter((c) => !removed.some((r) => r.id === c.id))].slice(0, MAX_CLOSED_HISTORY);
        const curActive = get().activeTabId;
        const stillHasActive = curActive ? nextTabs.some((t) => t.id === curActive) : false;
        persistTabs(nextTabs);
        set({
            tabs: nextTabs,
            closedTabs: nextClosed,
            ...(!stillHasActive ? { activeTabId: id } : {}),
        });
    },

    closeAllUnpinned: () => {
        const prev = get().tabs;
        const removed = prev.filter((t) => !t.pinned);
        if (removed.length === 0) return get().tabs[0] ?? null;
        const nextTabs = prev.filter((t) => t.pinned);
        const nextClosed = [...removed.reverse(), ...get().closedTabs.filter((c) => !removed.some((r) => r.id === c.id))].slice(0, MAX_CLOSED_HISTORY);
        const curActive = get().activeTabId;
        const stillHasActive = curActive ? nextTabs.some((t) => t.id === curActive) : false;
        const fallback = stillHasActive ? (nextTabs.find((t) => t.id === curActive) ?? null) : (nextTabs[nextTabs.length - 1] ?? null);
        persistTabs(nextTabs);
        set({
            tabs: nextTabs,
            closedTabs: nextClosed,
            ...(!stillHasActive ? { activeTabId: fallback?.id ?? null } : {}),
        });
        return fallback;
    },

    togglePinTab: (id) => {
        const prev = get().tabs;
        const target = prev.find((t) => t.id === id);
        if (!target) return;
        const flipped = { ...target, pinned: !target.pinned };
        const others = prev.filter((t) => t.id !== id);
        const pinned = others.filter((t) => t.pinned);
        const unpinned = others.filter((t) => !t.pinned);
        const nextTabs = flipped.pinned ? [...pinned, flipped, ...unpinned] : [...pinned, flipped, ...unpinned];
        persistTabs(nextTabs);
        set({ tabs: nextTabs });
    },

    updateTabTitle: (id, title) => {
        if (!title) return;
        const prev = get().tabs;
        const target = prev.find((t) => t.id === id);
        if (!target || target.title === title) return;
        const nextTabs = prev.map((t) => (t.id === id ? { ...t, title } : t));
        persistTabs(nextTabs);
        set({ tabs: nextTabs });
    },

    openSplitPeek: (target) => set({ splitPeek: target }),
    closeSplitPeek: () => set({ splitPeek: null }),

    setRoomLiveState: (roomId, state) =>
        set((prev) => {
            if (prev.roomLiveState[roomId] === state) return prev;
            return { roomLiveState: { ...prev.roomLiveState, [roomId]: state } };
        }),
}));
