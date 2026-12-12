import { Link } from 'react-router-dom';
import { AtSign, Bot, Columns2, Copy, ExternalLink, Globe, Mail, Pencil, Shield, X } from 'lucide-react';
import type { OrgAgentView, OrgMemberView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { useIsDesktop } from '@/app/useMediaQuery';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { Button, toast } from '@/ui';
import { UserAvatar } from '@/ui/UserAvatar';

export type ProfileCardTarget =
    | { kind: 'human'; accountId: string; displayName: string; handle?: string | null }
    | { kind: 'agent'; agentId: string; displayName: string; handle?: string | null };

interface MemberProfileCardProps {
    zh: boolean;
    orgSlug: string;
    target: ProfileCardTarget;
    myAccountId: string | null;
    isAdmin: boolean;
    members: readonly OrgMemberView[];
    agents: readonly OrgAgentView[];
    participants: readonly OrgRoomParticipantView[];
    onClose: () => void;
    onMentionHuman: (accountId: string, displayName: string, handle?: string | null) => void;
    onMentionAgent: (agentId: string, handle: string, displayName: string) => void;
    onEditMyProfile: () => void;
    onManageAgents: () => void;
}

function statusLabel(kind: string | undefined, zh: boolean): string {
    switch (kind) {
        case 'focus': return zh ? '专注中' : 'Focus';
        case 'away': return zh ? '离开' : 'Away';
        case 'ooo': return zh ? '休假' : 'OOO';
        default: return zh ? '在线' : 'Online';
    }
}

function permLabel(tier: string | undefined, zh: boolean): string {
    if (tier === 'autonomous') return zh ? '自主执行' : 'Autonomous';
    if (tier === 'owner_gated') return zh ? '需确认' : 'Owner gated';
    return zh ? '只读模式' : 'Read-only';
}

/**
 * B-1039: Unified Human & Agent Profile Popover Card.
 * - Clicking a Human shows avatar, presence status, title, bio, email, timezone, AND the org @agents they own!
 * - Clicking an Agent shows Bot rounded-square badge, live/offline state, owner, harness/model, permission tier, bound session, & 1-click @summon.
 */
export function MemberProfileCard({
    orgSlug,
    zh,
    target,
    myAccountId,
    isAdmin,
    members,
    agents,
    participants,
    onClose,
    onMentionHuman,
    onMentionAgent,
    onEditMyProfile,
    onManageAgents,
}: MemberProfileCardProps) {
    const isDesktop = useIsDesktop();
    if (target.kind === 'agent') {
        const agent = agents.find((a) => a.id === target.agentId) ?? null;
        const part = participants.find((p) => p.kind === 'agent' && p.agentId === target.agentId) ?? null;
        const handle = agent?.handle ?? part?.handle ?? target.handle ?? 'agent';
        const displayName = agent?.displayName ?? part?.displayName ?? target.displayName;
        const online = agent?.online ?? part?.online ?? false;
        const ownerName = agent?.ownerDisplayName ?? null;
        const canEdit = Boolean(agent && (agent.ownerAccountId === myAccountId || isAdmin));

        return (
            <div className="org-modal-backdrop" role="dialog" aria-modal="true" data-profile-card="agent" onClick={onClose}>
                <div className="org-profile-card" onClick={(e) => e.stopPropagation()}>
                    <div className="org-profile-card-head">
                        <div className="org-profile-card-hero">
                            <span className="org-avatar org-avatar--lg org-avatar--bot">
                                <Bot size={22} />
                            </span>
                            <div className="org-profile-card-title-col">
                                <div className="org-profile-card-name-row">
                                    <strong>@{handle}</strong>
                                    <span className={`org-profile-status-pill ${online ? 'is-live' : ''}`}>
                                        <span className={`org-dot ${online ? 'org-dot--live' : ''}`} />
                                        {online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}
                                    </span>
                                </div>
                                <div className="org-profile-card-sub">{displayName}</div>
                            </div>
                        </div>
                        <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                            <X size={15} />
                        </button>
                    </div>

                    {agent?.description && (
                        <div className="org-profile-card-bio">{agent.description}</div>
                    )}

                    <div className="org-profile-card-meta">
                        <div className="org-profile-kv">
                            <span>{zh ? '运行引擎' : 'Harness'}</span>
                            <strong className="mono">{agent?.harness ?? part?.harness ?? 'claude'}{agent?.model ? ` · ${agent.model}` : ''}</strong>
                        </div>
                        <div className="org-profile-kv">
                            <span>{zh ? '权限档位' : 'Permissions'}</span>
                            <strong><Shield size={11} /> {permLabel(agent?.permissionTier ?? part?.permissionTier, zh)}</strong>
                        </div>
                        {ownerName && (
                            <div className="org-profile-kv">
                                <span>{zh ? '维护者' : 'Owner'}</span>
                                <strong>{ownerName}</strong>
                            </div>
                        )}
                        {agent && (
                            <div className="org-profile-kv">
                                <span>{zh ? '宿主机池' : 'Host pool'}</span>
                                <strong className="mono">{zh ? `${agent.machineIds.length} 台机器` : `${agent.machineIds.length} machine(s)`}</strong>
                            </div>
                        )}
                    </div>

                    {part?.boundSessionId && (
                        <div className="org-profile-session-actions">
                            <Link
                                className="org-profile-session-link"
                                to={orgSessionPath(orgSlug, part.boundSessionId)}
                                onClick={onClose}
                            >
                                <ExternalLink size={13} />
                                <span>{zh ? '打开实时会话' : 'Open live session'}</span>
                            </Link>
                            {isDesktop && (
                                <button
                                    type="button"
                                    className="org-profile-session-split"
                                    data-profile-card-split-watch
                                    onClick={() => {
                                        useWorkbenchTabsStore.getState().openSplitPeek({
                                            sessionId: part.boundSessionId!,
                                            agentHandle: handle,
                                            title: displayName,
                                        });
                                        onClose();
                                    }}
                                    title={zh ? '在右侧分屏实时旁观' : 'Watch side-by-side in split peek'}
                                >
                                    <Columns2 size={13} />
                                    <span>{zh ? '分屏旁观' : 'Split'}</span>
                                </button>
                            )}
                        </div>
                    )}

                    <div className="org-profile-card-footer">
                        <Button
                            size="sm"
                            data-profile-card-mention
                            onClick={() => {
                                onMentionAgent(target.agentId, handle, displayName);
                                onClose();
                            }}
                        >
                            <AtSign size={13} /> {zh ? `@${handle} 唤醒执行` : `Summon @${handle}`}
                        </Button>
                        {canEdit && (
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                    onClose();
                                    onManageAgents();
                                }}
                            >
                                <Pencil size={13} /> {zh ? '配置' : 'Configure'}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // Human Profile Card
    const member = members.find((m) => m.accountId === target.accountId) ?? null;
    const part = participants.find((p) => p.kind === 'human' && p.accountId === target.accountId) ?? null;
    const meta = member?.profileMeta ?? part?.profileMeta ?? null;
    const displayName = member?.displayName ?? part?.displayName ?? target.displayName;
    const handle = member?.username ?? part?.handle ?? target.handle ?? null;
    const email = member?.verifiedEmail ?? null;
    const isMe = myAccountId === target.accountId;
    const ownedAgents = agents.filter((a) => a.enabled && a.ownerAccountId === target.accountId);

    return (
        <div className="org-modal-backdrop" role="dialog" aria-modal="true" data-profile-card="human" onClick={onClose}>
            <div className="org-profile-card" onClick={(e) => e.stopPropagation()}>
                <div className="org-profile-card-head">
                    <div className="org-profile-card-hero">
                        <UserAvatar
                            name={displayName}
                            avatarUrl={meta?.avatarUrl}
                            color={meta?.avatarColor}
                            status={meta?.statusKind ?? 'online'}
                            showStatusDot
                            size="lg"
                        />
                        <div className="org-profile-card-title-col">
                            <div className="org-profile-card-name-row">
                                <strong>{displayName}</strong>
                                {member?.role && <span className="org-badge">{member.role}</span>}
                                {isMe && <span className="org-badge">{zh ? '我' : 'You'}</span>}
                            </div>
                            <div className="org-profile-card-sub">
                                {meta?.title || (handle ? `@${handle}` : statusLabel(meta?.statusKind, zh))}
                            </div>
                        </div>
                    </div>
                    <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                        <X size={15} />
                    </button>
                </div>

                {meta?.statusText && (
                    <div className="org-profile-status-banner">
                        <span className={`vh-uav-dot-inline vh-uav-dot--${meta.statusKind ?? 'online'}`} aria-hidden />
                        <span>{meta.statusText}</span>
                    </div>
                )}

                {meta?.bio && (
                    <div className="org-profile-card-bio">{meta.bio}</div>
                )}

                <div className="org-profile-card-meta">
                    {handle && (
                        <div className="org-profile-kv">
                            <span>@handle</span>
                            <strong className="mono">@{handle}</strong>
                        </div>
                    )}
                    {email && (
                        <div className="org-profile-kv">
                            <span><Mail size={11} /> {zh ? '验证邮箱' : 'Email'}</span>
                            <strong>{email}</strong>
                        </div>
                    )}
                    {meta?.timezone && (
                        <div className="org-profile-kv">
                            <span><Globe size={11} /> {zh ? '时区' : 'Timezone'}</span>
                            <strong>{meta.timezone}</strong>
                        </div>
                    )}
                </div>

                {ownedAgents.length > 0 && (
                    <div className="org-profile-agents-block">
                        <div className="org-profile-agents-title">
                            <Bot size={12} /> {zh ? `Ta 维护的 Agent (${ownedAgents.length})` : `Maintained Agents (${ownedAgents.length})`}
                        </div>
                        <div className="org-profile-agents-list">
                            {ownedAgents.map((a) => (
                                <button
                                    key={a.id}
                                    type="button"
                                    className={`org-im-agent-pill ${a.online ? 'is-live' : ''}`}
                                    onClick={() => {
                                        onMentionAgent(a.id, a.handle, a.displayName);
                                        onClose();
                                    }}
                                >
                                    <span className={`org-dot ${a.online ? 'org-dot--live' : ''}`} />
                                    <span>@{a.handle}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                <div className="org-profile-card-footer">
                    {!isMe ? (
                        <Button
                            size="sm"
                            data-profile-card-mention
                            onClick={() => {
                                onMentionHuman(target.accountId, displayName, handle);
                                onClose();
                            }}
                        >
                            <AtSign size={13} /> {zh ? `@${displayName}` : `Mention`}
                        </Button>
                    ) : (
                        <Button
                            size="sm"
                            data-profile-card-edit-self
                            onClick={() => {
                                onClose();
                                onEditMyProfile();
                            }}
                        >
                            <Pencil size={13} /> {zh ? '编辑我的资料' : 'Edit my profile'}
                        </Button>
                    )}
                    {email && (
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                                void navigator.clipboard?.writeText(email);
                                toast.success(zh ? '已复制邮箱' : 'Email copied');
                            }}
                        >
                            <Copy size={13} /> {zh ? '复制邮箱' : 'Copy email'}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}
