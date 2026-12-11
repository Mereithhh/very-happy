import { useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
    Building2,
    Columns2,
    Copy,
    FolderKanban,
    Hash,
    LayoutGrid,
    MessageSquare,
    Pin,
    PinOff,
    TerminalSquare,
    X,
} from 'lucide-react';
import { ActionContextMenu, type MenuItemDef } from '@/ui/Menu';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { toast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { useSessions } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { useProjects } from '@/sync/projects';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { getSessionName } from '@/utils/sessionUtils';
import { isImeGuardedEvent } from '@/utils/ime';
import {
    useWorkbenchTabsStore,
    type WorkbenchTab,
    type RoomDispatchLiveState,
} from '@/sync/workbenchTabsStore';
import './workbenchTabs.css';

function tabIcon(tab: WorkbenchTab, session?: Session) {
    switch (tab.kind) {
        case 'room': return <Hash size={12} aria-hidden />;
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
        case 'org': return <Building2 size={12} aria-hidden />;
    }
}

/**
 * B-1040: Desktop Workbench Tab Bar (36px CDS surface).
 * Lets users keep rooms, live agent sessions, personal sessions, and terminals
 * side-by-side with Orca-aligned status indicators and Alt+1..9 switching.
 */
export function WorkbenchTabBar() {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const location = useLocation();
    const navigate = useNavigate();

    const tabs = useWorkbenchTabsStore((s) => s.tabs);
    const activeTabId = useWorkbenchTabsStore((s) => s.activeTabId);
    const splitPeek = useWorkbenchTabsStore((s) => s.splitPeek);
    const roomLiveState = useWorkbenchTabsStore((s) => s.roomLiveState);
    const touchRoute = useWorkbenchTabsStore((s) => s.touchRoute);
    const closeTab = useWorkbenchTabsStore((s) => s.closeTab);
    const closeOtherTabs = useWorkbenchTabsStore((s) => s.closeOtherTabs);
    const closeTabsToRight = useWorkbenchTabsStore((s) => s.closeTabsToRight);
    const togglePinTab = useWorkbenchTabsStore((s) => s.togglePinTab);
    const openSplitPeek = useWorkbenchTabsStore((s) => s.openSplitPeek);
    const closeSplitPeek = useWorkbenchTabsStore((s) => s.closeSplitPeek);

    const sessions = useSessions();
    const terminals = useTerminalSessions((s) => s.terminals);
    const projects = useProjects().projects;
    const orgs = useWorkspaceStore((s) => s.orgs);
    const roomsByOrgId = useWorkspaceStore((s) => s.roomsByOrgId);
    const teamsByOrgId = useWorkspaceStore((s) => s.teamsByOrgId);
    const selectOrg = useWorkspaceStore((s) => s.selectOrg);
    const selectPersonal = useWorkspaceStore((s) => s.selectPersonal);

    const sessionMap = useMemo(() => {
        const m = new Map<string, Session>();
        for (const item of sessions ?? []) {
            if (typeof item === 'object' && item !== null && 'id' in item) {
                m.set(item.id, item as Session);
            }
        }
        return m;
    }, [sessions]);

    const roomMap = useMemo(() => {
        const m = new Map<string, { name: string; unread: number; mention: boolean }>();
        for (const list of Object.values(roomsByOrgId)) {
            for (const r of list) {
                m.set(r.id, { name: r.name, unread: r.unreadCount ?? 0, mention: Boolean(r.hasUnreadMention) });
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

    // Sync route changes into the tab bar cleanly.
    useEffect(() => {
        touchRoute(location.pathname, location.search);
    }, [location.pathname, location.search, touchRoute]);

    // Alt+1..9 switches workbench tabs without colliding with browser Cmd+1..9.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
            if (isImeGuardedEvent(e)) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
            const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
            if (!digit) return;
            const idx = Number(digit) - 1;
            const tab = useWorkbenchTabsStore.getState().tabs[idx];
            if (!tab) return;
            e.preventDefault();
            navigate(tab.path);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [navigate]);

    if (tabs.length === 0 && !splitPeek) return null;

    const resolveTitle = (tab: WorkbenchTab): string => {
        if (tab.kind === 'room' && tab.roomId) {
            return roomMap.get(tab.roomId)?.name || tab.title;
        }
        if (tab.kind === 'session' && tab.sessionId) {
            const s = sessionMap.get(tab.sessionId);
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
                    handoffs: '待处理',
                    teams: '团队',
                    people: '成员与 Bot',
                    shared: '项目与共享',
                    context: '组织上下文',
                    security: '安全与熔断',
                    rooms: '协作群',
                }
                : {
                    handoffs: 'Inbox',
                    teams: 'Teams',
                    people: 'People & Bots',
                    shared: 'Projects',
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
        return tab.title;
    };

    const resolveSignal = (tab: WorkbenchTab): { kind: 'working' | 'needs_you' | 'failed' | 'unread' | null; count?: number } => {
        if (tab.kind === 'session' && tab.sessionId) {
            const s = sessionMap.get(tab.sessionId);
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
        if (tab.orgSlug) {
            selectOrg(tab.orgSlug);
        } else if (tab.workspaceScope !== 'org') {
            selectPersonal();
        }
        navigate(tab.path);
    };

    const handleCloseTab = (e: React.MouseEvent, tab: WorkbenchTab) => {
        e.stopPropagation();
        e.preventDefault();
        const fallback = closeTab(tab.id);
        if (activeTabId === tab.id) {
            navigate(fallback ? fallback.path : '/');
        }
    };

    return (
        <div className="wb-tabbar" role="tablist" aria-label={zh ? '工作区标签页' : 'Workbench tabs'} data-workbench-tabbar>
            <div className="wb-tabbar-scroll">
                {tabs.map((tab, index) => {
                    const isActive = tab.id === activeTabId;
                    const title = resolveTitle(tab);
                    const sig = resolveSignal(tab);
                    const tabSession = tab.sessionId ? sessionMap.get(tab.sessionId) : undefined;
                    const hasRightTabs = tabs.slice(index + 1).some((t) => !t.pinned);
                    const hasOtherTabs = tabs.some((t) => t.id !== tab.id && !t.pinned);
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
                            onSelect: () => {
                                const fallback = closeTab(tab.id);
                                if (activeTabId === tab.id) navigate(fallback ? fallback.path : '/');
                            },
                        }] : []),
                        ...(hasOtherTabs ? [{
                            key: 'close-others',
                            label: zh ? '关闭其他标签页' : 'Close other tabs',
                            icon: X,
                            onSelect: () => {
                                closeOtherTabs(tab.id);
                                if (activeTabId !== tab.id) navigate(tab.path);
                            },
                        }] : []),
                        ...(hasRightTabs ? [{
                            key: 'close-right',
                            label: zh ? '关闭右侧标签页' : 'Close tabs to the right',
                            icon: X,
                            onSelect: () => closeTabsToRight(tab.id),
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
                                title={`${title}${index < 9 ? ` (⌥${index + 1})` : ''} · ${zh ? '右键更多操作 / 双击固定 / 中键关闭' : 'Right-click for menu / Double-click to pin / Middle-click to close'}`}
                                onClick={() => handleSelectTab(tab)}
                                onDoubleClick={() => togglePinTab(tab.id)}
                                onAuxClick={(e) => {
                                    if (e.button === 1 && !tab.pinned) handleCloseTab(e, tab);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        handleSelectTab(tab);
                                    }
                                }}
                            >
                                {tab.pinned && <Pin size={10} className="wb-tab-pin" aria-hidden />}
                                <span className="wb-tab-icon">{tabIcon(tab, tabSession)}</span>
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
