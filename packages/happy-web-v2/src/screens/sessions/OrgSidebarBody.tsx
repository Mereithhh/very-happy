import { BookOpen, Bot, Copy, Hash, Lock, Plus, Share2, Users } from 'lucide-react';
import type { OrgAgentView, OrgRoomSummaryView, OrgSummaryView } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { Spinner, toast } from '@/ui';

interface OrgSidebarBodyProps {
    org: OrgSummaryView;
    rooms: readonly OrgRoomSummaryView[];
    agents: readonly OrgAgentView[];
    loading: boolean;
    pathname: string;
    search: string;
    onNavigate: (path: string) => void;
}

/**
 * B-1036: Slack / Linear-style Organization Workspace sidebar body.
 * Renders direct #Rooms (with live unread badges), Named Org Agents (online dot),
 * and compact Org Space links (Shared / People & Agents / Org Context).
 */
export function OrgSidebarBody({
    org,
    rooms,
    agents,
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

    const enabledAgents = agents.filter((a) => a.enabled);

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

            {/* Section 1: Mixed Human x Agent Rooms */}
            <div className="sb-org-section">
                <div className="sb-org-section-head">
                    <span>{zh ? '协作群' : 'Rooms'}</span>
                    <span className="mono">{rooms.length}</span>
                </div>
                {loading && rooms.length === 0 ? (
                    <div className="sb-org-empty"><Spinner size={14} /></div>
                ) : rooms.length === 0 ? (
                    <button
                        type="button"
                        className="sb-cap-row sb-org-muted-row"
                        onClick={() => onNavigate(`${base}?newRoom=1`)}
                    >
                        <Plus size={14} />
                        <span className="sb-cap-name">{zh ? '创建第一个群聊' : 'Create first room'}</span>
                    </button>
                ) : rooms.map((r) => {
                    const isCurrent = activeRoomId === r.id;
                    const unread = r.unreadCount ?? 0;
                    return (
                        <button
                            key={r.id}
                            type="button"
                            className={`sb-cap-row${isCurrent ? ' is-current' : ''}`}
                            data-org-room={r.id}
                            aria-current={isCurrent ? 'page' : undefined}
                            onClick={() => onNavigate(`${base}/rooms/${encodeURIComponent(r.id)}`)}
                        >
                            {r.visibility === 'private' ? <Lock size={14} aria-hidden /> : <Hash size={14} aria-hidden />}
                            <span className="sb-cap-name">{r.name}</span>
                            {unread > 0 && <span className="sb-nav-attn mono">{unread}</span>}
                        </button>
                    );
                })}
            </div>

            {/* Section 2: Named Org Agents */}
            <div className="sb-org-section">
                <div className="sb-org-section-head">
                    <span>{zh ? '组织 Agent' : 'Org Agents'}</span>
                    <button
                        type="button"
                        className="sb-org-head-link"
                        onClick={() => onNavigate(`${base}?tab=people&newAgent=1`)}
                    >
                        + {zh ? '注册' : 'Add'}
                    </button>
                </div>
                {enabledAgents.length === 0 ? (
                    <button
                        type="button"
                        className="sb-cap-row sb-org-muted-row"
                        onClick={() => onNavigate(`${base}?tab=people&newAgent=1`)}
                    >
                        <Bot size={14} />
                        <span className="sb-cap-name">{zh ? '绑定我的机器为 Agent' : 'Register my machine'}</span>
                    </button>
                ) : enabledAgents.map((a) => (
                    <button
                        key={a.id}
                        type="button"
                        className="sb-cap-row"
                        data-org-agent={a.handle}
                        onClick={() => onNavigate(`${base}?tab=people`)}
                        title={`${a.displayName} (${a.harness})`}
                    >
                        <span className={`sb-org-dot${a.online ? ' is-live' : ''}`} aria-hidden />
                        <span className="sb-cap-name">@{a.handle}</span>
                        <span className="sb-org-meta mono">
                            {a.machineIds.length}{zh ? '机' : 'h'}
                        </span>
                    </button>
                ))}
            </div>

            {/* Section 3: Compact Org Space Views */}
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
