import { create } from 'zustand';
import type { ActiveWorkspace } from './workspaceStore';

export function workspaceHome(ws: ActiveWorkspace): string {
    return ws.kind === 'org' ? `/org/${encodeURIComponent(ws.slug)}` : '/';
}

export function orgSessionPath(slug: string, sessionId: string): string {
    return `/session/${encodeURIComponent(sessionId)}?org=${encodeURIComponent(slug)}`;
}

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
    activeWorkspace: ActiveWorkspace,
): boolean {
    if (activeWorkspace.kind === 'org') {
        return tab.orgSlug === activeWorkspace.slug;
    }
    return !tab.orgSlug && tab.workspaceScope !== 'org';
}

export function workbenchTabsEnabled(
    activeWorkspace: ActiveWorkspace,
    prefs: { workbenchTabsPersonal: boolean; workbenchTabsOrg: boolean },
): boolean {
    return activeWorkspace.kind === 'org' ? prefs.workbenchTabsOrg : prefs.workbenchTabsPersonal;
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
    try {
        return parseTabPath(pathname, search);
    } catch (error) {
        if (error instanceof URIError) return null;
        throw error;
    }
}

function parseTabPath(pathname: string, search: string): Omit<WorkbenchTab, 'lastActiveAt'> | null {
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
        const query = new URLSearchParams(search);
        const orgSlug = query.get('org') || '';
        const scoped = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(orgSlug);
        // A share and the owner's original session can be open independently.
        // Never persist one-shot actions or arbitrary link parameters.
        const params = new URLSearchParams();
        if (scoped) params.set('org', orgSlug);
        for (const key of ['panel', 'sub', 'art', 'wp', 'review']) {
            const value = query.get(key);
            if (value) params.set(key, value);
        }
        return {
            id: scoped ? `org:${orgSlug}:session:${sessionId}` : `session:${sessionId}`,
            kind: 'session',
            path: params.size ? `${cleanPath}?${params}` : cleanPath,
            title: sessionId.slice(0, 12),
            sessionId,
            ...(scoped ? { orgSlug } : {}),
            workspaceScope: scoped ? 'org' : 'personal',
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
            path: new URLSearchParams(search).get('inbox') === '1' ? '/main-agent?inbox=1' : '/main-agent',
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
        ).filter((t) => t.workspaceScope !== 'org' || Boolean(t.orgSlug));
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
    const slug = tabs.find((t) => t.id === keepId)?.orgSlug;
    const unpinned = tabs.filter((t) => !t.pinned && t.orgSlug === slug);
    if (unpinned.length <= MAX_UNPINNED_TABS) return tabs;
    const removable = unpinned
        .filter((t) => t.id !== keepId)
        .sort((a, b) => a.lastActiveAt - b.lastActiveAt);
    const dropCount = unpinned.length - MAX_UNPINNED_TABS;
    const dropIds = new Set(removable.slice(0, dropCount).map((t) => t.id));
    return tabs.filter((t) => !dropIds.has(t.id));
}

function rememberClosed(history: WorkbenchTab[], removed: WorkbenchTab[]): WorkbenchTab[] {
    if (!removed.length) return history;
    const slug = removed[0].orgSlug;
    const local = history.filter((t) => t.orgSlug === slug && !removed.some((r) => r.id === t.id));
    return [...[...removed].reverse().concat(local).slice(0, MAX_CLOSED_HISTORY), ...history.filter((t) => t.orgSlug !== slug)];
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
    resolvePending: (pendingId: string, realId: string) => void;
    openTab: (tab: Omit<WorkbenchTab, 'lastActiveAt'>) => void;
    closeTab: (id: string) => WorkbenchTab | null;
    reopenClosedTab: (workspace: ActiveWorkspace) => WorkbenchTab | null;
    closeOtherTabs: (id: string) => void;
    closeTabsToRight: (id: string) => WorkbenchTab | null;
    closeAllUnpinned: (workspace: ActiveWorkspace) => WorkbenchTab | null;
    togglePinTab: (id: string) => void;
    updateTabTitle: (id: string, title: string) => void;
    openSplitPeek: (target: SplitPeekTarget) => void;
    closeSplitPeek: () => void;
    setRoomLiveState: (roomId: string, state: RoomDispatchLiveState) => void;
}

function closeMatching(
    get: () => WorkbenchTabsState,
    set: (patch: Partial<WorkbenchTabsState>) => void,
    matches: (t: WorkbenchTab, index: number) => boolean,
    adjacent?: WorkbenchTab,
) {
    const { tabs, closedTabs, activeTabId } = get();
    const removed = tabs.filter((t, i) => !t.pinned && matches(t, i));
    if (!removed.length) return null;
    const next = tabs.filter((t) => !removed.includes(t));
    const active = removed.find((t) => t.id === activeTabId);
    const fallback = active ? adjacent ?? next.filter((t) => t.orgSlug === active.orgSlug).at(-1) ?? null : null;
    persistTabs(next);
    set({
        tabs: next,
        closedTabs: rememberClosed(closedTabs, removed),
        ...(active ? { activeTabId: fallback?.id ?? null } : {}),
    });
    return fallback;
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

    resolvePending: (pendingId, realId) => {
        const { tabs, activeTabId, closedTabs, splitPeek } = get();
        const replacements = new Map<string, WorkbenchTab>();
        for (const tab of [...closedTabs, ...tabs]) {
            if (tab.kind !== 'session' || tab.sessionId !== pendingId) continue;
            const parsed = parseTrackableRoute('/session/' + encodeURIComponent(realId), tab.path.split('?')[1]);
            if (parsed) replacements.set(tab.id, { ...tab, ...parsed });
        }
        if (!replacements.size && splitPeek?.sessionId !== pendingId) return;
        function migrate(list: WorkbenchTab[]) {
            const unique = new Map<string, WorkbenchTab>();
            for (const tab of list) {
                const updated = replacements.get(tab.id) ?? tab;
                const prev = unique.get(updated.id);
                unique.set(updated.id, prev ? { ...updated, pinned: prev.pinned || updated.pinned, lastActiveAt: Math.max(prev.lastActiveAt, updated.lastActiveAt) } : updated);
            }
            return [...unique.values()];
        }
        const next = migrate(tabs);
        persistTabs(next);
        set({
            tabs: next,
            closedTabs: migrate(closedTabs).filter((t) => !next.some((open) => open.id === t.id)),
            activeTabId: (activeTabId && replacements.get(activeTabId)?.id) || activeTabId,
            splitPeek: splitPeek?.sessionId === pendingId ? { ...splitPeek, sessionId: realId } : splitPeek,
        });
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
        const scoped = prev.filter((t) => t.orgSlug === closed.orgSlug);
        const pos = scoped.indexOf(closed);
        const fallback = wasActive ? (scoped[pos + 1] ?? scoped[pos - 1] ?? null) : null;
        const nextClosed = rememberClosed(get().closedTabs, [closed]);
        persistTabs(nextTabs);
        set({
            tabs: nextTabs,
            closedTabs: nextClosed,
            ...(wasActive ? { activeTabId: fallback?.id ?? null } : {}),
        });
        return fallback;
    },

    reopenClosedTab: (workspace) => {
        const { tabs, closedTabs } = get();
        const latest = closedTabs.find((t) => tabBelongsToWorkspace(t, workspace) && !tabs.some((open) => open.id === t.id));
        if (!latest) return null;
        const rest = closedTabs.filter((t) => t.id !== latest.id);
        const now = Date.now();
        const restored: WorkbenchTab = { ...latest, lastActiveAt: now };
        const prev = get().tabs.filter((t) => t.id !== restored.id);
        const nextTabs = enforceCap([...prev, restored], restored.id);
        persistTabs(nextTabs);
        set({ tabs: nextTabs, closedTabs: rest, activeTabId: restored.id });
        return restored;
    },

    closeOtherTabs: (id) => {
        const anchor = get().tabs.find((t) => t.id === id);
        if (anchor) closeMatching(get, set, (t) => t.id !== id && t.orgSlug === anchor.orgSlug, anchor);
    },

    closeTabsToRight: (id) => {
        const tabs = get().tabs;
        const idx = tabs.findIndex((t) => t.id === id);
        if (idx < 0) return null;
        return closeMatching(get, set, (t, i) => i > idx && t.orgSlug === tabs[idx].orgSlug, tabs[idx]);
    },

    closeAllUnpinned: (ws) => closeMatching(get, set, (t) => tabBelongsToWorkspace(t, ws)),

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
