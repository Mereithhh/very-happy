import { useOrgLevel } from '../orgs/orgLevel';
import { useMemo, useState } from 'react';
import {
    Bell,
    BellOff,
    BookOpen,
    Bot,
    CheckSquare,
    ChevronDown,
    ChevronRight,
    Compass,
    Copy,
    ExternalLink,
    FolderKanban,
    Hash,
    Lock,
    Pin,
    PinOff,
    Plus,
    ShieldAlert,
    Users,
} from 'lucide-react';
import type {
    OrgAgentView,
    OrgRoomSummaryView,
    OrgSessionShareView,
    OrgSummaryView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';
import { storage, useLocalSetting, useSessions } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { getSessionName } from '@/utils/sessionUtils';
import { ActionContextMenu, Spinner, toast, type MenuItemDef } from '@/ui';
import { formatShortTime } from '@/screens/orgs/inboxRows';
import { RoomAvatar } from '@/screens/orgs/RoomAvatar';

interface OrgSidebarBodyProps {
    org: OrgSummaryView;
    rooms: readonly OrgRoomSummaryView[];
    teams?: readonly OrgTeamSummaryView[];
    agents?: readonly OrgAgentView[];
    sharedSessions?: readonly OrgSessionShareView[];
    pendingAttentionCount?: number;
    projectCount?: number;
    frozen?: boolean;
    loading: boolean;
    pathname: string;
    search: string;
    onNavigate: (path: string) => void;
}

/**
 * B-1042: Streamlined pure-CDS Organization & Team Sidebar.
 * Replaces the old 3x2 capsule pill grid with a clean, scale-proof hierarchy:
 *   1. Compact Org bar (+ New room, Invite)
 *   2. Unified Inbox (`待处理` — Handoffs, Issue claims/reviews, pending bots)
 *   3. Teams (1 row per Team; expands ONLY for active Issue War Rooms)
 *   4. Channels (pinned/unread first, collapsible overflow)
 *   5. Org Shared Sessions (real session titles, shown when non-empty)
 *   6. Collapsible Management & Policies at bottom of scroll (never crowds regular members)
 */
export function OrgSidebarBody({
    org,
    rooms,
    teams = [],
    agents = [],
    sharedSessions = [],
    pendingAttentionCount = 0,
    projectCount = 0,
    frozen = false,
    loading,
    pathname,
    search,
    onNavigate,
}: OrgSidebarBodyProps) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const pinnedRoomIds = useRoomPrefsStore((s) => s.pinnedRoomIds);
    const mutedRoomIds = useRoomPrefsStore((s) => s.mutedRoomIds);
    const togglePinRoom = useRoomPrefsStore((s) => s.togglePin);
    const toggleMuteRoom = useRoomPrefsStore((s) => s.toggleMute);
    const openTab = useWorkbenchTabsStore((s) => s.openTab);
    const orgTabsEnabled = useLocalSetting('workbenchTabsOrg');
    const sessions = useSessions();

    const [showAllChannels, setShowAllChannels] = useState(false);
    const [showManage, setShowManage] = useState(() => frozen);
    const [expandedTeamIds, setExpandedTeamIds] = useState<Record<string, boolean>>({});

    const sessionNameMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const item of sessions ?? []) {
            if (typeof item === 'object' && item !== null && 'id' in item) {
                m.set(item.id, getSessionName(item as Session));
            }
        }
        return m;
    }, [sessions]);

    const base = `/org/${encodeURIComponent(org.slug)}`;
    const params = new URLSearchParams(search);
    const level = useOrgLevel(storage(s => s.profile?.id), org.id);
    const activeTab = params.get('tab') ?? 'todos';
    const activeTeamParam = params.get('team') ?? null;
    const roomMatch = /^\/org\/[^/]+\/rooms\/([^/?#]+)/.exec(pathname);
    const activeRoomId = roomMatch ? decodeURIComponent(roomMatch[1]) : null;
    const activeSessionMatch = /^\/session\/([^/?#]+)/.exec(pathname);
    const activeSessionId = activeSessionMatch ? decodeURIComponent(activeSessionMatch[1]) : null;

    const onlineAgentCount = agents.filter((a) => a.enabled && a.online).length;

    const copyJoinLink = () => {
        const url = `${window.location.origin}/join/${org.slug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(zh ? `已复制加入链接：${url}` : `Copied join link: ${url}`);
    };

    const pinnedSet = new Set(pinnedRoomIds);
    const mutedSet = new Set(mutedRoomIds);

    const teamIdSet = useMemo(() => new Set(teams.map((t) => t.id)), [teams]);
    const warRoomsByTeamId = useMemo(() => {
        const map = new Map<string, OrgRoomSummaryView[]>();
        for (const r of rooms) {
            if (r.kind === 'issue' && r.teamId && teamIdSet.has(r.teamId)) {
                const list = map.get(r.teamId) ?? [];
                list.push(r);
                map.set(r.teamId, list);
            }
        }
        return map;
    }, [rooms, teamIdSet]);

    const channelRooms = useMemo(() => {
        const list = rooms.filter((r) => !(r.kind === 'issue' && r.teamId && teamIdSet.has(r.teamId)));
        return list.sort((a, b) => {
            const aPin = pinnedSet.has(a.id) ? 1 : 0;
            const bPin = pinnedSet.has(b.id) ? 1 : 0;
            if (aPin !== bPin) return bPin - aPin;
            const aUnread = (a.unreadCount ?? 0) > 0 ? 1 : 0;
            const bUnread = (b.unreadCount ?? 0) > 0 ? 1 : 0;
            if (aUnread !== bUnread) return bUnread - aUnread;
            return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
        });
    }, [rooms, teamIdSet, pinnedSet]);

    const CHANNEL_COLLAPSE_LIMIT = 8;
    const visibleChannels = showAllChannels || channelRooms.length <= CHANNEL_COLLAPSE_LIMIT
        ? channelRooms
        : channelRooms.slice(0, CHANNEL_COLLAPSE_LIMIT);
    const activeChannel = channelRooms.find(r => r.id === activeRoomId);
    if (activeChannel && !visibleChannels.includes(activeChannel)) visibleChannels.push(activeChannel);
    const hiddenChannelCount = Math.max(0, channelRooms.length - visibleChannels.length);

    const renderRoomRow = (r: OrgRoomSummaryView, indented = false) => {
        const isCurrent = activeRoomId === r.id;
        const isPinned = pinnedSet.has(r.id);
        const isMuted = mutedSet.has(r.id);
        const unread = r.unreadCount ?? 0;
        const timeStr = formatShortTime(r.lastMessageAt, zh);
        const previewLine = r.lastMessagePreview
            ? (r.lastMessageSenderName ? `${r.lastMessageSenderName}: ${r.lastMessagePreview}` : r.lastMessagePreview)
            : (zh ? `${r.participantCount} 位成员` : `${r.participantCount} members`);
        const roomPath = `${base}/rooms/${encodeURIComponent(r.id)}`;
        const roomMenuItems: MenuItemDef[] = [
            ...(orgTabsEnabled ? [{
                key: 'open-tab',
                label: zh ? '在工作台标签页打开' : 'Open in workbench tab',
                icon: ExternalLink,
                onSelect: () => {
                    openTab({ id: `room:${r.id}`, kind: 'room', path: roomPath, title: r.name, orgSlug: org.slug, roomId: r.id, workspaceScope: 'org' });
                    onNavigate(roomPath);
                },
            }] : []),
            {
                key: 'open-browser-tab',
                label: zh ? '在浏览器单独打开群聊' : 'Open chat in browser tab',
                icon: ExternalLink,
                onSelect: () => { window.open(roomPath + '/standalone', '_blank', 'noopener'); },
            },
            {
                key: 'pin-room',
                label: isPinned ? (zh ? '取消置顶群聊' : 'Unpin room') : (zh ? '置顶群聊' : 'Pin room'),
                icon: isPinned ? PinOff : Pin,
                onSelect: () => togglePinRoom(r.id),
            },
            {
                key: 'mute-room',
                label: isMuted ? (zh ? '取消免打扰' : 'Unmute notifications') : (zh ? '消息免打扰' : 'Mute notifications'),
                icon: isMuted ? Bell : BellOff,
                onSelect: () => toggleMuteRoom(r.id),
            },
            {
                key: 'copy-room-link',
                label: zh ? '复制群聊链接' : 'Copy room link',
                icon: Copy,
                separatorBefore: true,
                onSelect: () => {
                    const url = `${window.location.origin}${roomPath}`;
                    const fallback = () => { window.prompt(zh ? '复制群聊链接' : 'Copy room link', url); };
                    if (!navigator.clipboard?.writeText) return fallback();
                    void navigator.clipboard.writeText(url).then(() => {
                        toast.success(zh ? '已复制群聊链接' : 'Room link copied');
                    }, fallback);
                },
            },
        ];

        if (indented) {
            return (
                /* touch-parity-allow: pin/mute/settings are also available inside the room info drawer on touch */
                <ActionContextMenu key={r.id} items={roomMenuItems} sheetTitle={r.name}>
                    <button
                        type="button"
                        className={`sb-org-nav-row sb-org-nav-row--indent${isCurrent ? ' is-active' : ''}`}
                        data-org-room={r.id}
                        aria-current={isCurrent ? 'page' : undefined}
                        onClick={() => onNavigate(roomPath)}
                    >
                        <Hash size={12} aria-hidden />
                        <span className="sb-org-nav-label">{r.name}</span>
                        {unread > 0 && <span className="sb-org-badge sb-org-badge--danger">{unread > 99 ? '99+' : unread}</span>}
                    </button>
                </ActionContextMenu>
            );
        }

        return (
            /* touch-parity-allow: pin/mute/settings are also available inside the room info drawer on touch */
            <ActionContextMenu key={r.id} items={roomMenuItems} sheetTitle={r.name}>
                <button
                    type="button"
                    className={`sb-org-room-row${isCurrent ? ' is-current' : ''}${isPinned ? ' is-pinned' : ''}${unread > 0 ? ' has-unread' : ''}`}
                    data-org-room={r.id}
                    data-room-pinned={isPinned ? '1' : undefined}
                    data-room-muted={isMuted ? '1' : undefined}
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => onNavigate(roomPath)}
                >
                    <RoomAvatar room={r} size="sm" className="sb-org-room-avatar-slot" />
                    <span className="sb-org-room-main">
                        <span className="sb-org-room-top">
                            <span className="sb-org-room-title-wrap">
                                {isPinned && <Pin size={10} className="sb-org-room-pin-icon" aria-hidden />}
                                <span className="sb-org-room-title">{r.name}</span>
                            </span>
                            <span className="sb-org-room-meta-right">
                                {isMuted && <BellOff size={10} className="sb-org-room-mute-icon" aria-hidden />}
                                {timeStr && <span className="sb-org-room-time">{timeStr}</span>}
                            </span>
                        </span>
                        <span className="sb-org-room-sub">
                            {r.hasUnreadMention && unread > 0 && (
                                <span className="sb-org-mention-flag" data-room-mention-flag>
                                    {zh ? '[有人@你]' : '[@you]'}
                                </span>
                            )}
                            <span className="sb-org-room-preview">{previewLine}</span>
                            {unread > 0 && (
                                isMuted && !r.hasUnreadMention
                                    ? <span className="sb-org-quiet-dot" aria-label={zh ? '有未读消息' : 'Unread'} />
                                    : <span className="sb-nav-attn">{unread > 99 ? '99+' : unread}</span>
                            )}
                        </span>
                    </span>
                </button>
            </ActionContextMenu>
        );
    };

    const manageIsActive = pathname === base && (activeTab === 'people' || activeTab === 'context' || activeTab === 'security');

    return (
        <div className="sb-org-body" data-org-sidebar={org.slug}>
            {/* Organization Identity & Quick Actions */}
            <div className="sb-org-identity-strip" data-org-identity-strip>
                <div className="sb-org-identity-meta">
                    <span className="sb-org-identity-stat">
                        <Users size={11} aria-hidden /> {zh ? `${org.memberCount} 成员` : `${org.memberCount} members`}
                    </span>
                    <span className="sb-org-identity-sep" aria-hidden>·</span>
                    <span className={`sb-org-identity-stat${onlineAgentCount > 0 ? ' is-live' : ''}`}>
                        <Bot size={11} aria-hidden /> {zh ? `${onlineAgentCount} 在线` : `${onlineAgentCount} online`}
                    </span>
                </div>
                <div className="sb-org-actions">
                    {level.rooms ? <button
                        type="button"
                        className="sb-org-action-btn sb-org-primary-btn"
                        data-sb-new-room-btn
                        onClick={() => onNavigate(`${base}?newRoom=1`)}
                    >
                        <Plus size={14} />
                        <span>{zh ? '新建群聊' : 'New room'}</span>
                    </button> : <button type="button" className="sb-org-action-btn sb-org-primary-btn"
                        onClick={() => onNavigate(base + '?tab=people')}><Bot size={14} />{zh ? '成员与 Bot' : 'People & Bots'}</button>}
                    <button
                        type="button"
                        className="sb-org-action-btn sb-org-invite-btn"
                        onClick={copyJoinLink}
                        title={zh ? '复制组织加入链接' : 'Copy organization join link'}
                    >
                        <Copy size={13} />
                        <span>{zh ? '邀请' : 'Invite'}</span>
                    </button>
                </div>
            </div>

            {/* Primary Org Navigation: Unified Org Todos + Org Projects (first-class, never buried!) */}
            <div className="sb-org-section">
                <button
                    type="button"
                    className={`sb-org-nav-row${pathname === base && (activeTab === 'todos' || activeTab === 'handoffs') ? ' is-active' : ''}`}
                    aria-current={pathname === base && (activeTab === 'todos' || activeTab === 'handoffs') ? 'page' : undefined}
                    data-sb-org-tab="todos"
                    onClick={() => onNavigate(`${base}?tab=todos`)}
                >
                    <CheckSquare size={14} aria-hidden />
                    <span className="sb-org-nav-label">{zh ? '组织待办' : 'Org Todos'}</span>
                    {pendingAttentionCount > 0 && (
                        <span className="sb-org-badge sb-org-badge--warn">{pendingAttentionCount}</span>
                    )}
                </button>
                <button
                    type="button"
                    className={`sb-org-nav-row${pathname === base && activeTab === 'shared' ? ' is-active' : ''}`}
                    aria-current={pathname === base && activeTab === 'shared' ? 'page' : undefined}
                    data-sb-org-tab="shared"
                    onClick={() => onNavigate(`${base}?tab=shared`)}
                >
                    <FolderKanban size={14} aria-hidden />
                    <span className="sb-org-nav-label">{zh ? '共享会话与项目' : 'Sessions & projects'}</span>
                    {projectCount > 0 && <span className="sb-org-count">{projectCount}</span>}
                </button>
            </div>

            {/* Section: Teams (1 crisp row per Team; expands only when it has active War Rooms) */}
            {(level.team || activeTab === 'teams') && <div className="sb-org-section" data-sb-org-teams>
                <div className="sb-org-section-head">
                    <span>{zh ? '团队' : 'Teams'}</span>
                    <button
                        type="button"
                        className="sb-org-head-link"
                        data-sb-org-tab="teams"
                        onClick={() => onNavigate(teams.length ? `${base}?tab=teams` : `${base}?tab=teams&newTeam=1`)}
                    >
                        {teams.length > 0 ? String(teams.length) : (zh ? '+ 新建' : '+ New')}
                    </button>
                </div>
                {teams.length === 0 ? (
                    <button
                        type="button"
                        className={`sb-org-nav-row${pathname === base && activeTab === 'teams' ? ' is-active' : ''}`}
                        onClick={() => onNavigate(teams.length ? `${base}?tab=teams` : `${base}?tab=teams&newTeam=1`)}
                    >
                        <Plus size={14} aria-hidden />
                        <span className="sb-org-nav-label">{zh ? '创建第一个组织团队' : 'Create first team'}</span>
                    </button>
                ) : teams.filter((tm) => tm.myRole !== null || org.role === 'owner' || org.role === 'admin').map((tm) => {
                    const teamWarRooms = warRoomsByTeamId.get(tm.id) ?? [];
                    const isTeamActive = pathname === base && activeTab === 'teams' && (activeTeamParam === tm.id || (!activeTeamParam && teams[0]?.id === tm.id));
                    const isExpanded = expandedTeamIds[tm.id] ?? (teamWarRooms.length > 0 && (tm.myRole !== null || teamWarRooms.some((r) => r.id === activeRoomId)));
                    return (
                        <div key={tm.id}>
                            <button
                                type="button"
                                className={`sb-org-nav-row${isTeamActive ? ' is-active' : ''}`}
                                data-sb-team-row={tm.id}
                                aria-current={isTeamActive ? 'page' : undefined}
                                onClick={() => onNavigate(`${base}?tab=teams&team=${encodeURIComponent(tm.id)}`)}
                            >
                                <span className="sb-org-team-prefix">{tm.keyPrefix}</span>
                                <span className="sb-org-nav-label">{tm.name}</span>
                                {tm.myRole === null && <Lock size={11} style={{ color: 'var(--text-faint)' }} aria-hidden />}
                                {tm.openIssueCount > 0 && <span className="sb-org-count">{tm.openIssueCount}</span>}
                                {teamWarRooms.length > 0 && (
                                    <span
                                        role="button"
                                        tabIndex={-1}
                                        aria-label={isExpanded ? (zh ? '收起作战群' : 'Collapse war rooms') : (zh ? '展开作战群' : 'Expand war rooms')}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setExpandedTeamIds((prev) => ({ ...prev, [tm.id]: !isExpanded }));
                                        }}
                                        style={{ display: 'inline-flex', color: 'var(--text-faint)' }}
                                    >
                                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                    </span>
                                )}
                            </button>
                            {isExpanded && teamWarRooms.map((wr) => renderRoomRow(wr, true))}
                        </div>
                    );
                })}
            </div>}

            {/* Section: Organization Channels */}
            {(level.rooms || activeRoomId || activeTab === 'rooms') && <div className="sb-org-section sb-org-section--rooms">
                <div className="sb-org-section-head">
                    <span>{zh ? '协作群' : 'Channels'}</span>
                    <span className="sb-org-count">{channelRooms.length}</span>
                    <a className="org-icon-btn sb-room-browser" href={activeRoomId
                        ? base + '/rooms/' + encodeURIComponent(activeRoomId) + '/standalone' : base + '/rooms'}
                        target="_blank" rel="noopener" title={zh ? '单独打开群聊' : 'Open chat in browser tab'}
                        aria-label={zh ? '单独打开群聊' : 'Open chat in browser tab'}>
                        <ExternalLink size={13} />
                    </a>
                </div>
                {loading && rooms.length === 0 ? (
                    <div className="sb-org-empty"><Spinner size={14} /></div>
                ) : visibleChannels.length === 0 ? (
                    <button
                        type="button"
                        className="sb-org-nav-row"
                        onClick={() => onNavigate(`${base}?newRoom=1`)}
                    >
                        <Plus size={14} />
                        <span className="sb-org-nav-label">{zh ? '创建第一个群聊' : 'Create first room'}</span>
                    </button>
                ) : (
                    <>
                        {visibleChannels.map((r) => renderRoomRow(r, false))}
                        {hiddenChannelCount > 0 && (
                            <button
                                type="button"
                                className="sb-org-toggle-btn"
                                onClick={() => setShowAllChannels(true)}
                            >
                                <ChevronRight size={12} />
                                <span>{zh ? `展开其余 ${hiddenChannelCount} 个频道` : `Show ${hiddenChannelCount} more channels`}</span>
                            </button>
                        )}
                    </>
                )}
            </div>}

            {/* Section: Org Shared Sessions (real session titles, shown when non-empty) */}
            {sharedSessions.length > 0 && (
                <div className="sb-org-section" data-org-shared-sessions>
                    <div className="sb-org-section-head">
                        <span>{zh ? '共享会话' : 'Shared sessions'}</span>
                        <span className="sb-org-count">{sharedSessions.length}</span>
                    </div>
                    {sharedSessions.slice(0, 5).map((s) => {
                        const isCur = activeSessionId === s.sessionId;
                        const label = sessionNameMap.get(s.sessionId) || `${zh ? '会话' : 'Session'} ${s.sessionId.slice(0, 10)}`;
                        return (
                            <button
                                key={s.id}
                                type="button"
                                className={`sb-org-shared-row${isCur ? ' is-current' : ''}`}
                                onClick={() => {
                                    onNavigate(orgSessionPath(org.slug, s.sessionId));
                                }}
                            >
                                <span className={`sb-org-dot${s.active ? ' is-live' : ''}`} aria-hidden />
                                <span className="sb-org-shared-main">
                                    <span className="sb-org-shared-title">{label}</span>
                                    <span className="sb-org-shared-sub">{s.sharedByName} · {s.role}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}

            {/* Collapsible Governance & Workspace Directory (bottom of scroll, never crowds daily chat) */}
            <div className="sb-org-section" data-sb-org-manage>
                <button
                    type="button"
                    className="sb-org-toggle-btn"
                    onClick={() => setShowManage((v) => !v)}
                    aria-expanded={showManage || manageIsActive}
                >
                    {(showManage || manageIsActive) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>{zh ? '组织管理与策略' : 'Workspace & Policies'}</span>
                    {frozen && <span className="sb-org-badge sb-org-badge--danger" style={{ marginLeft: 'auto' }}>{zh ? '熔断' : 'Frozen'}</span>}
                </button>
                {(showManage || manageIsActive) && (
                    <>
                        <button
                            type="button"
                            className={`sb-org-nav-row${pathname === base && activeTab === 'people' ? ' is-active' : ''}`}
                            data-sb-org-tab="people"
                            onClick={() => onNavigate(`${base}?tab=people`)}
                        >
                            <Users size={14} aria-hidden />
                            <span className="sb-org-nav-label">{zh ? '成员与 Bot 策略' : 'People & Bots'}</span>
                            <span className="sb-org-count">{agents.length}</span>
                        </button>
                        <button
                            type="button"
                            className={`sb-org-nav-row${pathname === base && activeTab === 'context' ? ' is-active' : ''}`}
                            data-sb-org-tab="context"
                            onClick={() => onNavigate(`${base}?tab=context`)}
                        >
                            <BookOpen size={14} aria-hidden />
                            <span className="sb-org-nav-label">{zh ? '组织上下文文档' : 'Org Context'}</span>
                        </button>
                        <button
                            type="button"
                            className={`sb-org-nav-row${pathname === base && activeTab === 'security' ? ' is-active' : ''}`}
                            data-sb-org-tab="security"
                            onClick={() => onNavigate(`${base}?tab=security`)}
                        >
                            <ShieldAlert size={14} aria-hidden />
                            <span className="sb-org-nav-label">{zh ? '安全与应急熔断' : 'Security & Audit'}</span>
                            {frozen && <span className="sb-org-badge sb-org-badge--danger">{zh ? '已冻结' : 'Frozen'}</span>}
                        </button>
                    </>
                )}
                <button
                    type="button"
                    className="sb-org-nav-row"
                    data-sb-org-guide
                    onClick={() => onNavigate(`${base}?guide=1`)}
                >
                    <Compass size={14} aria-hidden />
                    <span className="sb-org-nav-label">{zh ? '协作新手引导' : 'Quick Tour'}</span>
                </button>
            </div>
        </div>
    );
}
