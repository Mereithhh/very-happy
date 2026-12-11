import { BellOff, BookOpen, Bot, Copy, Hash, Lock, Pin, Plus, Share2, Users } from 'lucide-react';
import type { OrgAgentView, OrgRoomSummaryView, OrgSessionShareView, OrgSummaryView } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';
import { Spinner, toast } from '@/ui';

interface OrgSidebarBodyProps {
    org: OrgSummaryView;
    rooms: readonly OrgRoomSummaryView[];
    agents?: readonly OrgAgentView[];
    sharedSessions?: readonly OrgSessionShareView[];
    loading: boolean;
    pathname: string;
    search: string;
    onNavigate: (path: string) => void;
}

function formatShortTime(ts: number | null | undefined, zh: boolean): string {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
    if (sameDay) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday =
        d.getFullYear() === yesterday.getFullYear() &&
        d.getMonth() === yesterday.getMonth() &&
        d.getDate() === yesterday.getDate();
    if (isYesterday) return zh ? '昨天' : 'Yest';
    return `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * B-1039: Distinct Team Collaboration Sidebar for Organization Workspace.
 * Clearly separates Organization Space (team banner, borderless segmented org nav,
 * pinned/muted Rooms, and org-shared live sessions) from Personal Workbench.
 */
export function OrgSidebarBody({
    org,
    rooms,
    agents = [],
    sharedSessions = [],
    loading,
    pathname,
    search,
    onNavigate,
}: OrgSidebarBodyProps) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const pinnedRoomIds = useRoomPrefsStore((s) => s.pinnedRoomIds);
    const mutedRoomIds = useRoomPrefsStore((s) => s.mutedRoomIds);

    const base = `/org/${encodeURIComponent(org.slug)}`;
    const params = new URLSearchParams(search);
    const activeTab = params.get('tab') ?? 'rooms';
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
    const sortedRooms = [...rooms].sort((a, b) => {
        const aPin = pinnedSet.has(a.id) ? 1 : 0;
        const bPin = pinnedSet.has(b.id) ? 1 : 0;
        if (aPin !== bPin) return bPin - aPin;
        return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
    });

    return (
        <div className="sb-org-body" data-org-sidebar={org.slug}>
            {/* Organization Identity & Presence Banner (visually distinguishes Org Space from Personal Space) */}
            <div className="sb-org-identity-strip" data-org-identity-strip>
                <div className="sb-org-identity-meta">
                    <span className="sb-org-identity-stat">
                        <Users size={11} aria-hidden /> {zh ? `${org.memberCount} 成员` : `${org.memberCount} members`}
                    </span>
                    <span className="sb-org-identity-sep" aria-hidden>·</span>
                    <span className={`sb-org-identity-stat${onlineAgentCount > 0 ? ' is-live' : ''}`}>
                        <Bot size={11} aria-hidden /> {zh ? `${onlineAgentCount} 在线 Agent` : `${onlineAgentCount} online`}
                    </span>
                </div>
                <div className="sb-org-actions">
                    <button
                        type="button"
                        className="sb-org-action-btn sb-org-primary-btn"
                        data-sb-new-room-btn
                        onClick={() => onNavigate(`${base}?newRoom=1`)}
                    >
                        <Plus size={14} />
                        <span>{zh ? '新建群聊' : 'New room'}</span>
                    </button>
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

            {/* CDS Borderless Segmented Org Navigation (aligned with .vh-segmented) */}
            <div className="sb-org-space-pills" role="navigation" aria-label={zh ? '组织空间' : 'Organization views'}>
                <button
                    type="button"
                    className={`sb-org-space-pill${pathname === base && activeTab === 'shared' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'shared' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=shared`)}
                    title={zh ? '共享会话与项目' : 'Shared sessions & projects'}
                >
                    <Share2 size={12} aria-hidden />
                    <span>{zh ? '共享' : 'Shared'}</span>
                </button>
                <button
                    type="button"
                    className={`sb-org-space-pill${pathname === base && activeTab === 'people' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'people' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=people`)}
                    title={zh ? '成员与 Agent 池' : 'Members & Agents'}
                >
                    <Users size={12} aria-hidden />
                    <span>{zh ? '成员' : 'People'}</span>
                </button>
                <button
                    type="button"
                    className={`sb-org-space-pill${pathname === base && activeTab === 'context' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'context' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=context`)}
                    title={zh ? '组织上下文' : 'Organization Context'}
                >
                    <BookOpen size={12} aria-hidden />
                    <span>{zh ? '上下文' : 'Context'}</span>
                </button>
            </div>

            {/* Section 1: Team Collaboration Rooms */}
            <div className="sb-org-section sb-org-section--rooms">
                <div className="sb-org-section-head">
                    <span>{zh ? '协作群' : 'Rooms'}</span>
                    <span className="mono">{rooms.length}</span>
                </div>
                {loading && rooms.length === 0 ? (
                    <div className="sb-org-empty"><Spinner size={14} /></div>
                ) : sortedRooms.length === 0 ? (
                    <button
                        type="button"
                        className="sb-cap-row sb-org-muted-row"
                        onClick={() => onNavigate(`${base}?newRoom=1`)}
                    >
                        <Plus size={14} />
                        <span className="sb-cap-name">{zh ? '创建第一个群聊' : 'Create first room'}</span>
                    </button>
                ) : sortedRooms.map((r) => {
                    const isCurrent = activeRoomId === r.id;
                    const isPinned = pinnedSet.has(r.id);
                    const isMuted = mutedSet.has(r.id);
                    const unread = r.unreadCount ?? 0;
                    const timeStr = formatShortTime(r.lastMessageAt, zh);
                    const previewLine = r.lastMessagePreview
                        ? (r.lastMessageSenderName ? `${r.lastMessageSenderName}: ${r.lastMessagePreview}` : r.lastMessagePreview)
                        : (zh ? `${r.participantCount} 位成员` : `${r.participantCount} members`);
                    return (
                        <button
                            key={r.id}
                            type="button"
                            className={`sb-org-room-row${isCurrent ? ' is-current' : ''}${isPinned ? ' is-pinned' : ''}${unread > 0 ? ' has-unread' : ''}`}
                            data-org-room={r.id}
                            data-room-pinned={isPinned ? '1' : undefined}
                            data-room-muted={isMuted ? '1' : undefined}
                            aria-current={isCurrent ? 'page' : undefined}
                            onClick={() => onNavigate(`${base}/rooms/${encodeURIComponent(r.id)}`)}
                        >
                            <span className={`sb-org-room-avatar${r.visibility === 'private' ? ' is-private' : ''}`} aria-hidden>
                                {r.visibility === 'private' ? <Lock size={14} /> : <Hash size={14} />}
                            </span>
                            <span className="sb-org-room-main">
                                <span className="sb-org-room-top">
                                    <span className="sb-org-room-title-wrap">
                                        {isPinned && <Pin size={10} className="sb-org-room-pin-icon" aria-hidden />}
                                        <span className="sb-org-room-title">{r.name}</span>
                                    </span>
                                    <span className="sb-org-room-meta-right">
                                        {isMuted && <BellOff size={10} className="sb-org-room-mute-icon" aria-hidden />}
                                        {timeStr && <span className="sb-org-room-time mono">{timeStr}</span>}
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
                                            : <span className="sb-nav-attn mono">{unread > 99 ? '99+' : unread}</span>
                                    )}
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* Section 2: Org-Scoped Shared Sessions (only shown in Organization Space) */}
            {sharedSessions.length > 0 && (
                <div className="sb-org-section" data-org-shared-sessions>
                    <div className="sb-org-section-head">
                        <span>{zh ? '组织共享会话' : 'Org shared sessions'}</span>
                        <span className="mono">{sharedSessions.length}</span>
                    </div>
                    {sharedSessions.slice(0, 5).map((s) => {
                        const isCur = activeSessionId === s.sessionId;
                        return (
                            <button
                                key={s.id}
                                type="button"
                                className={`sb-org-shared-row${isCur ? ' is-current' : ''}`}
                                onClick={() => onNavigate(`/session/${encodeURIComponent(s.sessionId)}`)}
                            >
                                <span className={`sb-org-dot${s.active ? ' is-live' : ''}`} aria-hidden />
                                <span className="sb-org-shared-main">
                                    <span className="sb-org-shared-title">{s.sessionId.slice(0, 14)}</span>
                                    <span className="sb-org-shared-sub">{s.sharedByName} · {s.role}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
