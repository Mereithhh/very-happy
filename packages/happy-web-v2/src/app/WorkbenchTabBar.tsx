import { NewProjectChat } from './NewProjectChat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
    Bot,
    Building2,
    Columns2,
    Copy,
    EyeOff,
    FolderKanban,
    Hash,
    LayoutGrid,
    MessageSquare,
    MoreHorizontal,
    Pin,
    PinOff,
    RotateCcw,
    TerminalSquare,
    X,
} from 'lucide-react';
import { ActionContextMenu, ActionDropdownMenu, type MenuItemDef } from '@/ui/Menu';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { toast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { storage, useLocalSetting } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { useProjects } from '@/sync/projects';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { getSessionName } from '@/utils/sessionUtils';
import { isImeGuardedEvent } from '@/utils/ime';
import {
    parseTrackableRoute,
    tabBelongsToWorkspace,
    workbenchTabsEnabled,
    workspaceHome,
    useWorkbenchTabsStore,
    type WorkbenchTab,
    type RoomDispatchLiveState,
} from '@/sync/workbenchTabsStore';
import { navigateAfterTabClose } from './closeLanding';
import './workbenchTabs.css';

function tabIcon(tab: WorkbenchTab, session?: Session, roomEmoji?: string | null) {
    switch (tab.kind) {
        case 'room': return roomEmoji ? <span aria-hidden style={{ fontSize: 12, lineHeight: 1 }}>{roomEmoji}</span> : <Hash size={12} aria-hidden />;
        case 'session': {
            const flavor = session?.metadata?.flavor;
            const model = session?.modelMode;
            if (flavor || model) {
                return <ProviderLogo flavor={flavor} model={model} size={13} />;
            }
            return <MessageSquare size={12} aria-hidden />;
        }
        case 'terminal': return <TerminalSquare size={12} aria-hidden />;
        case 'project': return <FolderKanban size={12} aria-hidden />;
        case 'board': return <LayoutGrid size={12} aria-hidden />;
        case 'main-agent': return <Bot size={12} aria-hidden />;
        case 'org': return <Building2 size={12} aria-hidden />;
    }
}

/**
 * B-1040: Desktop Workbench Tab Bar (36px CDS surface).
 * Lets users keep rooms, live agent sessions, personal sessions, and terminals
 * side-by-side with Orca-aligned status indicators and Alt+1..9 switching.
 */
export function WorkbenchTabBar() {
    const { lang, t } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const location = useLocation();
    const navigate = useNavigate();

    const tabs = useWorkbenchTabsStore((s) => s.tabs);
    const closedTabs = useWorkbenchTabsStore((s) => s.closedTabs);
    const activeTabId = useWorkbenchTabsStore((s) => s.activeTabId);
    const splitPeek = useWorkbenchTabsStore((s) => s.splitPeek);
    const roomLiveState = useWorkbenchTabsStore((s) => s.roomLiveState);
    const touchRoute = useWorkbenchTabsStore((s) => s.touchRoute);
    const closeTab = useWorkbenchTabsStore((s) => s.closeTab);
    const reopenClosedTab = useWorkbenchTabsStore((s) => s.reopenClosedTab);
    const closeOtherTabs = useWorkbenchTabsStore((s) => s.closeOtherTabs);
    const closeTabsToRight = useWorkbenchTabsStore((s) => s.closeTabsToRight);
    const closeAllUnpinned = useWorkbenchTabsStore((s) => s.closeAllUnpinned);
    const togglePinTab = useWorkbenchTabsStore((s) => s.togglePinTab);
    const openSplitPeek = useWorkbenchTabsStore((s) => s.openSplitPeek);
    const closeSplitPeek = useWorkbenchTabsStore((s) => s.closeSplitPeek);

    // O(1) Record lookup instead of rebuilding a Map from useSessions() on every list update
    const sessionsById = storage((s) => s.sessions);
    const terminals = useTerminalSessions((s) => s.terminals);
    const projects = useProjects().projects;
    const loaded = useWorkspaceStore((s) => s.loaded);
    const orgs = useWorkspaceStore((s) => s.orgs);
    const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
    const roomsByOrgId = useWorkspaceStore((s) => s.roomsByOrgId);
    const teamsByOrgId = useWorkspaceStore((s) => s.teamsByOrgId);
    const setTabBarVisible = useWorkbenchTabsStore((s) => s.setTabBarVisible);
    const workbenchTabsPersonal = useLocalSetting('workbenchTabsPersonal');
    const workbenchTabsOrg = useLocalSetting('workbenchTabsOrg');
    const tabsEnabled = workbenchTabsEnabled(activeWorkspace, { workbenchTabsPersonal, workbenchTabsOrg });

    // B-1046: Workspace-scoped tabs — Personal space only shows Personal tabs, each Org only shows its own tabs,
    // so clicking a tab NEVER violently flips the left sidebar.
    const visibleTabs = useMemo(
        () => tabs.filter((t) => tabBelongsToWorkspace(t, activeWorkspace)),
        [tabs, activeWorkspace],
    );
    const canRestore = closedTabs.some((t) => tabBelongsToWorkspace(t, activeWorkspace)
        && !visibleTabs.some((open) => open.id === t.id));
    // Leave a way to undo a close on touch devices even when only one tab remains.
    const shouldShowBar = tabsEnabled && (visibleTabs.length > 1 || Boolean(splitPeek) || canRestore);
    useEffect(() => {
        setTabBarVisible(shouldShowBar);
        return () => setTabBarVisible(false);
    }, [shouldShowBar, setTabBarVisible]);

    const scrollRef = useRef<HTMLDivElement | null>(null);
    const [overflowState, setOverflowState] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });

    const updateOverflow = useCallback(() => {
        const el = scrollRef.current;
        if (!el) return;
        const left = el.scrollLeft > 4;
        const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
        setOverflowState((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    }, []);

    useEffect(() => {
        updateOverflow();
        const el = scrollRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(updateOverflow);
        ro.observe(el);
        return () => ro.disconnect();
    }, [visibleTabs, shouldShowBar, updateOverflow]);

    // Keep the active tab scrolled cleanly into view when switching via sidebar or shortcuts
    useEffect(() => {
        if (!activeTabId || !scrollRef.current) return;
        const activeEl = scrollRef.current.querySelector<HTMLElement>(`[data-workbench-tab="${CSS.escape(activeTabId)}"]`);
        if (activeEl) {
            const strip = scrollRef.current;
            const bounds = strip.getBoundingClientRect();
            const rect = activeEl.getBoundingClientRect();
            if (rect.left < bounds.left) strip.scrollLeft += rect.left - bounds.left;
            else if (rect.right > bounds.right) strip.scrollLeft += rect.right - bounds.right;
        }
        updateOverflow();
    }, [activeTabId, shouldShowBar, updateOverflow]);

    const roomMap = useMemo(() => {
        const m = new Map<string, { name: string; unread: number; mention: boolean; avatarEmoji?: string | null }>();
        for (const list of Object.values(roomsByOrgId)) {
            for (const r of list) {
                m.set(r.id, { name: r.name, unread: r.unreadCount ?? 0, mention: Boolean(r.hasUnreadMention), avatarEmoji: r.avatarEmoji });
            }
        }
        return m;
    }, [roomsByOrgId]);

    const teamNameMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const list of Object.values(teamsByOrgId)) {
            for (const tm of list) m.set(tm.id, `${tm.keyPrefix} · ${tm.name}`);
        }
        return m;
    }, [teamsByOrgId]);

    const orgBySlug = useMemo(() => {
        const m = new Map<string, string>();
        for (const o of orgs) m.set(o.slug, o.name);
        return m;
    }, [orgs]);

    const terminalMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const tm of terminals) m.set(tm.id, tm.title || 'Terminal');
        return m;
    }, [terminals]);

    const projectMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of projects) m.set(p.id, p.name);
        return m;
    }, [projects]);

    // Sync route changes into the tab bar cleanly when tabs are enabled for the active space.
    useEffect(() => {
        if (!tabsEnabled) return;
        const route = parseTrackableRoute(location.pathname, location.search);
        if (route?.kind === 'session' && route.orgSlug && (!loaded || !orgs.some((org) => org.slug === route.orgSlug))) return;
        touchRoute(location.pathname, location.search);
    }, [tabsEnabled, location.pathname, location.search, touchRoute, loaded, orgs]);

    // Alt+1..9 switches workbench tabs without colliding with browser Cmd+1..9.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
            if (isImeGuardedEvent(e)) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
            const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
            if (!digit) return;
            const ws = useWorkspaceStore.getState().activeWorkspace;
            if (!workbenchTabsEnabled(ws, storage.getState().localSettings)) return;
            const idx = Number(digit) - 1;
            const scoped = useWorkbenchTabsStore.getState().tabs.filter((t) => tabBelongsToWorkspace(t, ws));
            const tab = scoped[idx];
            if (!tab) return;
            e.preventDefault();
            navigate(tab.path);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [navigate]);

    const hasMixedSpaces = false;

    if (!shouldShowBar) return null;

    const resolveTitle = (tab: WorkbenchTab): string => {
        if (tab.kind === 'room' && tab.roomId) {
            return roomMap.get(tab.roomId)?.name || tab.title;
        }
        if (tab.kind === 'session' && tab.sessionId) {
            const s = sessionsById[tab.sessionId];
            return s ? getSessionName(s) : tab.title;
        }
        if (tab.kind === 'terminal' && tab.terminalId) {
            return terminalMap.get(tab.terminalId) || tab.title;
        }
        if (tab.kind === 'project' && tab.projectId) {
            return projectMap.get(tab.projectId) || tab.title;
        }
        if (tab.kind === 'org' && tab.orgSlug) {
            const orgName = orgBySlug.get(tab.orgSlug) || tab.title;
            if (tab.orgTeamId && teamNameMap.has(tab.orgTeamId)) {
                return teamNameMap.get(tab.orgTeamId)!;
            }
            const subLabels: Record<string, string> = zh
                ? {
                    todos: '组织待办',
                    handoffs: '组织待办',
                    teams: '团队',
                    people: '成员与 Bot',
                    shared: '组织项目',
                    context: '组织上下文',
                    security: '安全与熔断',
                    rooms: '协作群',
                }
                : {
                    todos: 'Org Todos',
                    handoffs: 'Org Todos',
                    teams: 'Teams',
                    people: 'People & Bots',
                    shared: 'Org Projects',
                    context: 'Context',
                    security: 'Security',
                    rooms: 'Rooms',
                };
            const suffix = tab.orgTab ? subLabels[tab.orgTab] : undefined;
            return suffix ? `${orgName} · ${suffix}` : orgName;
        }
        if (tab.kind === 'board') {
            return zh ? '任务看板' : 'Task Board';
        }
        if (tab.kind === 'main-agent') {
            return zh ? '主 Agent' : 'Main Agent';
        }
        return tab.title;
    };

    const resolveSignal = (tab: WorkbenchTab): { kind: 'working' | 'needs_you' | 'failed' | 'unread' | null; count?: number } => {
        if (tab.kind === 'session' && tab.sessionId) {
            const s = sessionsById[tab.sessionId];
            if (!s) return { kind: null };
            const pendingReqs = s.agentState?.requests ? Object.keys(s.agentState.requests).length : 0;
            if (s.active && pendingReqs > 0) return { kind: 'needs_you' };
            if (s.active && s.thinking) return { kind: 'working' };
            return { kind: null };
        }
        if (tab.kind === 'room' && tab.roomId) {
            const live: RoomDispatchLiveState | undefined = roomLiveState[tab.roomId];
            if (live === 'awaiting_input') return { kind: 'needs_you' };
            if (live === 'working') return { kind: 'working' };
            if (live === 'failed') return { kind: 'failed' };
            const r = roomMap.get(tab.roomId);
            if (r && r.unread > 0) return { kind: 'unread', count: r.unread };
        }
        return { kind: null };
    };

    const handleSelectTab = (tab: WorkbenchTab) => {
        navigate(tab.path);
    };

    const closeAndNavigate = (tab: WorkbenchTab) => {
        const fallback = closeTab(tab.id);
        if (activeTabId === tab.id) navigateAfterTabClose(navigate, fallback?.path ?? workspaceHome(activeWorkspace));
    };

    const handleCloseTab = (e: React.MouseEvent, tab: WorkbenchTab) => {
        e.stopPropagation();
        e.preventDefault();
        closeAndNavigate(tab);
    };

    const barMenuItems: MenuItemDef[] = [
        ...(canRestore ? [{
            key: 'reopen-closed',
            label: zh ? '恢复刚关闭的标签页 (⌥⇧T)' : 'Reopen closed tab (⌥⇧T)',
            icon: RotateCcw,
            onSelect: () => {
                const restored = reopenClosedTab(activeWorkspace);
                if (restored) handleSelectTab(restored);
            },
        }] : []),
        ...(activeTabId && visibleTabs.some((t) => t.id === activeTabId) && visibleTabs.some((t) => t.id !== activeTabId && !t.pinned) ? [{
            key: 'close-others-bar',
            label: zh ? '关闭其他未固定标签' : 'Close other unpinned tabs',
            icon: X,
            separatorBefore: canRestore,
            onSelect: () => closeOtherTabs(activeTabId),
        }] : []),
        ...(visibleTabs.some((t) => !t.pinned) ? [{
            key: 'close-all-unpinned',
            label: zh ? '关闭全部未固定标签' : 'Close all unpinned tabs',
            icon: X,
            onSelect: () => {
                const closingActive = visibleTabs.some((t) => t.id === activeTabId && !t.pinned);
                const fallback = closeAllUnpinned(activeWorkspace);
                if (closingActive) navigateAfterTabClose(navigate, fallback?.path ?? workspaceHome(activeWorkspace));
            },
        }] : []),
        {
            key: 'turn-off-space-tabs',
            label: activeWorkspace.kind === 'org'
                ? t('settingsAppearance.workbenchTabsTurnOffOrg')
                : t('settingsAppearance.workbenchTabsTurnOffPersonal'),
            icon: EyeOff,
            separatorBefore: canRestore || visibleTabs.some((tb) => !tb.pinned),
            onSelect: () => {
                storage.getState().applyLocalSettings(
                    activeWorkspace.kind === 'org'
                        ? { workbenchTabsOrg: false }
                        : { workbenchTabsPersonal: false },
                );
                toast.show(t('settingsAppearance.workbenchTabsHiddenToast'), 'info');
            },
        },
    ];

    return (
        <div
            className={`wb-tabbar${overflowState.left ? ' has-overflow-left' : ''}${overflowState.right ? ' has-overflow-right' : ''}`}
            role="tablist"
            aria-label={zh ? '工作区标签页' : 'Workbench tabs'}
            data-workbench-tabbar
        >
            <div className="wb-tabbar-scroll" ref={scrollRef} onScroll={updateOverflow}>
                {visibleTabs.map((tab, index) => {
                    const isActive = tab.id === activeTabId;
                    const title = resolveTitle(tab);
                    const sig = resolveSignal(tab);
                    const tabSession = tab.sessionId ? sessionsById[tab.sessionId] : undefined;
                    const tabOrgName = tab.orgSlug ? orgBySlug.get(tab.orgSlug) : undefined;
                    const hasRightTabs = visibleTabs.slice(index + 1).some((t) => !t.pinned);
                    const hasOtherTabs = visibleTabs.some((t) => t.id !== tab.id && !t.pinned);
                    const menuItems: MenuItemDef[] = [
                        {
                            key: 'pin',
                            label: tab.pinned ? (zh ? '取消固定' : 'Unpin tab') : (zh ? '固定标签页' : 'Pin tab'),
                            icon: tab.pinned ? PinOff : Pin,
                            onSelect: () => togglePinTab(tab.id),
                        },
                        ...(tab.kind === 'session' && tab.sessionId ? [{
                            key: 'split-peek',
                            label: zh ? '在右侧分屏打开' : 'Open in Split Peek',
                            icon: Columns2,
                            onSelect: () => openSplitPeek({ sessionId: tab.sessionId!, title }),
                        }] : []),
                        {
                            key: 'copy-link',
                            label: zh ? '复制页面链接' : 'Copy link',
                            icon: Copy,
                            onSelect: () => {
                                const url = `${window.location.origin}${tab.path}`;
                                navigator.clipboard?.writeText(url).catch(() => {});
                                toast.success(zh ? '已复制链接' : 'Link copied');
                            },
                        },
                        ...(!tab.pinned ? [{
                            key: 'close',
                            label: zh ? '关闭标签页' : 'Close tab',
                            icon: X,
                            separatorBefore: true,
                            onSelect: () => closeAndNavigate(tab),
                        }] : []),
                        ...(hasOtherTabs ? [{
                            key: 'close-others',
                            label: zh ? '关闭其他标签页' : 'Close other tabs',
                            icon: X,
                            onSelect: () => {
                                closeOtherTabs(tab.id);
                                if (activeTabId !== tab.id && visibleTabs.some((t) => t.id === activeTabId && !t.pinned)) navigateAfterTabClose(navigate, tab.path);
                            },
                        }] : []),
                        ...(hasRightTabs ? [{
                            key: 'close-right',
                            label: zh ? '关闭右侧标签页' : 'Close tabs to the right',
                            icon: X,
                            onSelect: () => {
                                const fallback = closeTabsToRight(tab.id);
                                if (fallback) navigateAfterTabClose(navigate, fallback.path);
                            },
                        }] : []),
                    ];
                    return (
                        /* touch-parity-allow: desktop-only workbench tab bar with visible close button */
                        <ActionContextMenu key={tab.id} items={menuItems} sheetTitle={title}>
                            <div
                                role="tab"
                                aria-selected={isActive}
                                tabIndex={0}
                                className={`wb-tab${isActive ? ' is-active' : ''}${tab.pinned ? ' is-pinned' : ''}`}
                                data-workbench-tab={tab.id}
                                title={`${tabOrgName ? `[${tabOrgName}] ` : ''}${title}${index < 9 ? ` (⌥${index + 1})` : ''} · ${zh ? '⌘W/⌥W 关闭 · 右键更多 / 双击固定 / 中键关闭' : '⌘W/⌥W close · Right-click menu / Double-click pin / Middle-click close'}`}
                                onClick={() => handleSelectTab(tab)}
                                onDoubleClick={() => togglePinTab(tab.id)}
                                onAuxClick={(e) => {
                                    if (e.button === 1 && !tab.pinned) handleCloseTab(e, tab);
                                }}
                                onKeyDown={(e) => {
                                    if (e.target !== e.currentTarget) return;
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        handleSelectTab(tab);
                                    }
                                }}
                            >
                                {tab.pinned && <Pin size={10} className="wb-tab-pin" aria-hidden />}
                                {hasMixedSpaces && tabOrgName && (
                                    <span className="wb-tab-org-mark" title={tabOrgName}>{tabOrgName.slice(0, 1).toUpperCase()}</span>
                                )}
                                <span className="wb-tab-icon">{tabIcon(tab, tabSession, tab.roomId ? roomMap.get(tab.roomId)?.avatarEmoji : null)}</span>
                                <span className="wb-tab-title">{title}</span>
                                {sig.kind === 'working' && (
                                    <span className="wb-tab-dot wb-tab-dot--working" title={zh ? '运行中' : 'Working'} aria-label={zh ? '运行中' : 'Working'} />
                                )}
                                {sig.kind === 'needs_you' && (
                                    <span className="wb-tab-needs" title={zh ? '等待你确认' : 'Needs your input'} aria-label={zh ? '等待你确认' : 'Needs you'}>?</span>
                                )}
                                {sig.kind === 'failed' && (
                                    <span className="wb-tab-dot wb-tab-dot--failed" title={zh ? '执行失败' : 'Failed'} />
                                )}
                                {sig.kind === 'unread' && sig.count && !isActive && (
                                    <span className="wb-tab-unread mono">{sig.count > 99 ? '99+' : sig.count}</span>
                                )}
                                {!tab.pinned && (
                                    <button
                                        type="button"
                                        className="wb-tab-close"
                                        title={zh ? '关闭标签页，保留后台任务' : 'Close tab and keep work running'}
                                        aria-label={zh ? `关闭 ${title}` : `Close ${title}`}
                                        onClick={(e) => handleCloseTab(e, tab)}
                                    >
                                        <X size={11} />
                                    </button>
                                )}
                            </div>
                        </ActionContextMenu>
                    );
                })}
            </div>
            {activeWorkspace.kind === 'personal' && <NewProjectChat />}
            {barMenuItems.length > 0 && (
                <ActionDropdownMenu items={barMenuItems} align="end" sheetTitle={zh ? '标签页操作' : 'Tab actions'}>
                    <button
                        type="button"
                        className="wb-tabbar-more"
                        data-wb-tabbar-more
                        aria-label={zh ? '更多标签页操作' : 'More tab actions'}
                        title={zh ? '更多标签页操作' : 'More tab actions'}
                    >
                        <MoreHorizontal size={14} />
                    </button>
                </ActionDropdownMenu>
            )}
            {splitPeek && (
                <button
                    type="button"
                    className="wb-peek-pill"
                    data-wb-peek-indicator
                    onClick={closeSplitPeek}
                    title={zh ? '关闭右侧分屏旁观' : 'Close split peek'}
                >
                    <Columns2 size={12} aria-hidden />
                    <span>{splitPeek.agentHandle ? `@${splitPeek.agentHandle}` : (zh ? '分屏旁观' : 'Split peek')}</span>
                    <X size={11} aria-hidden />
                </button>
            )}
        </div>
    );
}
