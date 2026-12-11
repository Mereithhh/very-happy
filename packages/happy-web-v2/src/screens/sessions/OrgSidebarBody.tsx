import { BookOpen, Copy, Hash, Lock, Plus, Share2, Users } from 'lucide-react';
import type { OrgAgentView, OrgRoomSummaryView, OrgSummaryView } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { Spinner, toast } from '@/ui';

interface OrgSidebarBodyProps {
    org: OrgSummaryView;
    rooms: readonly OrgRoomSummaryView[];
    /** Kept optional for call-site compatibility; agents are now managed inside Rooms & Members/Agents pool. */
    agents?: readonly OrgAgentView[];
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
 * B-1037: Feishu / Slack-style Organization Workspace sidebar body.
 * Gives full height to active Rooms (sorted by activity, with last message preview,
 * relative time, unread count & [有人@你] indicator), plus compact Org Space views.
 */
export function OrgSidebarBody({
    org,
    rooms,
    loading,
    pathname,
    search,
    onNavigate,
}: OrgSidebarBodyProps) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const base = `/org/${encodeURIComponent(org.slug)}`;
    const params = new URLSearchParams(search);
    const activeTab = params.get('tab') ?? 'rooms';
    const roomMatch = /^\/org\/[^/]+\/rooms\/([^/?#]+)/.exec(pathname);
    const activeRoomId = roomMatch ? decodeURIComponent(roomMatch[1]) : null;

    const copyJoinLink = () => {
        const url = `${window.location.origin}/join/${org.slug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(zh ? `已复制加入链接：${url}` : `Copied join link: ${url}`);
    };

    const sortedRooms = [...rooms].sort(
        (a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt),
    );

    return (
        <div className="sb-org-body" data-org-sidebar={org.slug}>
            <div className="sb-org-actions">
                <button
                    type="button"
                    className="sb-nav-btn sb-org-primary-btn"
                    onClick={() => onNavigate(`${base}?newRoom=1`)}
                >
                    <Plus size={15} />
                    <span>{zh ? '新建群聊' : 'New room'}</span>
                </button>
                <button
                    type="button"
                    className="sb-nav-btn sb-org-invite-btn"
                    onClick={copyJoinLink}
                    title={zh ? '复制组织加入链接' : 'Copy organization join link'}
                >
                    <Copy size={14} />
                    <span>{zh ? '邀请' : 'Invite'}</span>
                </button>
            </div>

            {/* Section 1: Feishu-style Room Chat List */}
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
                    const unread = r.unreadCount ?? 0;
                    const timeStr = formatShortTime(r.lastMessageAt, zh);
                    const previewLine = r.lastMessagePreview
                        ? (r.lastMessageSenderName ? `${r.lastMessageSenderName}: ${r.lastMessagePreview}` : r.lastMessagePreview)
                        : (zh ? `${r.participantCount} 位成员` : `${r.participantCount} members`);
                    return (
                        <button
                            key={r.id}
                            type="button"
                            className={`sb-org-room-row${isCurrent ? ' is-current' : ''}${unread > 0 ? ' has-unread' : ''}`}
                            data-org-room={r.id}
                            aria-current={isCurrent ? 'page' : undefined}
                            onClick={() => onNavigate(`${base}/rooms/${encodeURIComponent(r.id)}`)}
                        >
                            <span className={`sb-org-room-avatar${r.visibility === 'private' ? ' is-private' : ''}`} aria-hidden>
                                {r.visibility === 'private' ? <Lock size={14} /> : <Hash size={14} />}
                            </span>
                            <span className="sb-org-room-main">
                                <span className="sb-org-room-top">
                                    <span className="sb-org-room-title">{r.name}</span>
                                    {timeStr && <span className="sb-org-room-time mono">{timeStr}</span>}
                                </span>
                                <span className="sb-org-room-sub">
                                    {r.hasUnreadMention && unread > 0 && (
                                        <span className="sb-org-mention-flag" data-room-mention-flag>
                                            {zh ? '[有人@你]' : '[@you]'}
                                        </span>
                                    )}
                                    <span className="sb-org-room-preview">{previewLine}</span>
                                    {unread > 0 && <span className="sb-nav-attn mono">{unread > 99 ? '99+' : unread}</span>}
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* Section 2: Compact Org Space Views */}
            <div className="sb-org-section">
                <div className="sb-org-section-head">
                    <span>{zh ? '组织空间' : 'Organization'}</span>
                </div>
                <button
                    type="button"
                    className={`sb-cap-row${pathname === base && activeTab === 'shared' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'shared' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=shared`)}
                >
                    <Share2 size={15} aria-hidden />
                    <span className="sb-cap-name">{zh ? '共享会话与项目' : 'Shared'}</span>
                </button>
                <button
                    type="button"
                    className={`sb-cap-row${pathname === base && activeTab === 'people' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'people' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=people`)}
                >
                    <Users size={15} aria-hidden />
                    <span className="sb-cap-name">{zh ? '成员与 Agent 池' : 'Members & Agents'}</span>
                    <span className="sb-org-meta mono">{org.memberCount}</span>
                </button>
                <button
                    type="button"
                    className={`sb-cap-row${pathname === base && activeTab === 'context' ? ' is-current' : ''}`}
                    aria-current={pathname === base && activeTab === 'context' ? 'page' : undefined}
                    onClick={() => onNavigate(`${base}?tab=context`)}
                >
                    <BookOpen size={15} aria-hidden />
                    <span className="sb-cap-name">{zh ? '组织上下文' : 'Org Context'}</span>
                </button>
            </div>
        </div>
    );
}
