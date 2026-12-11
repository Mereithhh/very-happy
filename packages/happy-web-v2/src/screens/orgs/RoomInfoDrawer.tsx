import { useMemo, useState } from 'react';
import { AtSign, BellOff, Bot, Check, Copy, Hash, Lock, LogOut, Pencil, Pin, Search, UserPlus, Users, X } from 'lucide-react';
import type { OrgRoomDetailView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';
import { Button, Input } from '@/ui';

interface RoomInfoDrawerProps {
    zh: boolean;
    roomDetail: OrgRoomDetailView;
    myAccountId: string | null;
    isAdmin: boolean;
    onClose: () => void;
    onOpenBatchInvite: () => void;
    onOpenSearch?: () => void;
    onCopyJoinLink: () => void;
    onUpdateRoom: (input: { name?: string; description?: string | null }) => Promise<void>;
    onMentionParticipant: (p: OrgRoomParticipantView) => void;
    onInspectParticipant?: (p: OrgRoomParticipantView) => void;
    onRemoveParticipant: (participantId: string) => Promise<void>;
}

function initialsOf(name: string): string {
    const clean = name.trim();
    if (!clean) return '?';
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

/**
 * B-1037: Feishu-style right-side docked Group Info Drawer.
 * Keeps message stream full-height while exposing batch invite, room settings,
 * clickable @Ta mention triggers, online Agent pool, and member management.
 */
export function RoomInfoDrawer({
    zh,
    roomDetail,
    myAccountId,
    isAdmin,
    onClose,
    onOpenBatchInvite,
    onOpenSearch,
    onCopyJoinLink,
    onUpdateRoom,
    onMentionParticipant,
    onInspectParticipant,
    onRemoveParticipant,
}: RoomInfoDrawerProps) {
    const [search, setSearch] = useState('');
    const [editing, setEditing] = useState(false);
    const [editName, setEditName] = useState(roomDetail.room.name);
    const [editDesc, setEditDesc] = useState(roomDetail.room.description ?? '');
    const [saving, setSaving] = useState(false);

    const roomId = roomDetail.room.id;
    const isPinned = useRoomPrefsStore((s) => s.pinnedRoomIds.includes(roomId));
    const isMuted = useRoomPrefsStore((s) => s.mutedRoomIds.includes(roomId));
    const togglePin = useRoomPrefsStore((s) => s.togglePin);
    const toggleMute = useRoomPrefsStore((s) => s.toggleMute);

    const agents = useMemo(
        () => roomDetail.participants.filter((p) => p.kind === 'agent'),
        [roomDetail.participants],
    );
    const humans = useMemo(
        () => roomDetail.participants.filter((p) => p.kind === 'human'),
        [roomDetail.participants],
    );
    const myParticipant = useMemo(
        () => humans.find((p) => p.accountId === myAccountId) ?? null,
        [humans, myAccountId],
    );

    const q = search.trim().toLowerCase();
    const filteredHumans = useMemo(() => {
        if (!q) return humans;
        return humans.filter((p) =>
            p.displayName.toLowerCase().includes(q) ||
            (p.handle ?? '').toLowerCase().includes(q),
        );
    }, [humans, q]);

    const handleSave = async () => {
        if (!editName.trim() || saving) return;
        setSaving(true);
        try {
            await onUpdateRoom({
                name: editName.trim(),
                description: editDesc.trim() || null,
            });
            setEditing(false);
        } finally {
            setSaving(false);
        }
    };

    return (
        <aside className="org-room-drawer" data-room-info-drawer aria-label={zh ? '群信息' : 'Room info'}>
            <div className="org-room-drawer-head">
                <span className="org-room-drawer-title">{zh ? '群聊设置' : 'Room info'}</span>
                <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                    <X size={15} />
                </button>
            </div>

            <div className="org-room-drawer-scroll">
                {/* Room Identity & Edit */}
                <div className="org-drawer-section">
                    {editing ? (
                        <div className="org-drawer-edit">
                            <Input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder={zh ? '群名称' : 'Room name'}
                            />
                            <Input
                                value={editDesc}
                                onChange={(e) => setEditDesc(e.target.value)}
                                placeholder={zh ? '群公告 / 目标（选填）' : 'Room topic / rules (optional)'}
                            />
                            <div className="org-actions">
                                <Button size="sm" disabled={saving || !editName.trim()} onClick={() => void handleSave()}>
                                    <Check size={12} /> {zh ? '保存' : 'Save'}
                                </Button>
                                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                                    {zh ? '取消' : 'Cancel'}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="org-drawer-room-card">
                            <div className="org-drawer-room-top">
                                <span className="org-drawer-room-name">
                                    {roomDetail.room.visibility === 'private' ? <Lock size={14} /> : roomDetail.room.visibility === 'team' ? <Users size={14} /> : <Hash size={14} />}
                                    <span>{roomDetail.room.name}</span>
                                </span>
                                {isAdmin && (
                                    <button
                                        type="button"
                                        className="org-icon-btn"
                                        title={zh ? '编辑群名称与公告' : 'Edit room info'}
                                        onClick={() => {
                                            setEditName(roomDetail.room.name);
                                            setEditDesc(roomDetail.room.description ?? '');
                                            setEditing(true);
                                        }}
                                    >
                                        <Pencil size={13} />
                                    </button>
                                )}
                            </div>
                            <div className="org-drawer-room-desc">
                                {roomDetail.room.description || (zh ? '暂无群公告' : 'No room topic set')}
                            </div>
                            <div className="org-drawer-quick-actions">
                                <Button size="sm" variant="secondary" data-drawer-batch-invite onClick={onOpenBatchInvite}>
                                    <UserPlus size={13} /> {zh ? '批量拉人' : 'Add members'}
                                </Button>
                                {onOpenSearch && (
                                    <Button size="sm" variant="ghost" data-drawer-open-search onClick={onOpenSearch}>
                                        <Search size={13} /> {zh ? '搜索消息' : 'Search'}
                                    </Button>
                                )}
                                <Button size="sm" variant="ghost" onClick={onCopyJoinLink}>
                                    <Copy size={13} /> {zh ? '邀请链接' : 'Invite link'}
                                </Button>
                            </div>
                        </div>
                    )}
                </div>

                {/* B-1038: Feishu-style Pin & Mute toggles */}
                <div className="org-drawer-section">
                    <div className="org-drawer-toggle-list">
                        <button
                            type="button"
                            className={`org-drawer-toggle-row ${isPinned ? 'is-on' : ''}`}
                            data-drawer-toggle-pin
                            aria-pressed={isPinned}
                            onClick={() => togglePin(roomId)}
                        >
                            <span className="org-drawer-toggle-label">
                                <Pin size={13} />
                                <span>{zh ? '置顶群聊' : 'Pin room'}</span>
                            </span>
                            <span className={`org-switch ${isPinned ? 'is-on' : ''}`} aria-hidden />
                        </button>
                        <button
                            type="button"
                            className={`org-drawer-toggle-row ${isMuted ? 'is-on' : ''}`}
                            data-drawer-toggle-mute
                            aria-pressed={isMuted}
                            onClick={() => toggleMute(roomId)}
                        >
                            <span className="org-drawer-toggle-label">
                                <BellOff size={13} />
                                <span>{zh ? '消息免打扰' : 'Mute notifications'}</span>
                            </span>
                            <span className={`org-switch ${isMuted ? 'is-on' : ''}`} aria-hidden />
                        </button>
                    </div>
                </div>

                {/* Agents in room */}
                <div className="org-drawer-section">
                    <div className="org-drawer-section-head">
                        <span><Bot size={12} /> {zh ? `群内 Agent (${agents.length})` : `Agents (${agents.length})`}</span>
                        <button type="button" className="org-link-btn" onClick={onOpenBatchInvite}>
                            + {zh ? '添加' : 'Add'}
                        </button>
                    </div>
                    {agents.length === 0 ? (
                        <div className="org-drawer-empty">
                            {zh ? '暂未拉入 Agent；公开群也可直接在输入框 @ 组织 Agent 唤醒' : 'No agents added yet — mention any org agent in a public room to summon it'}
                        </div>
                    ) : (
                        <div className="org-drawer-list">
                            {agents.map((p) => (
                                <div key={p.id} className="org-drawer-member-row">
                                    <button
                                        type="button"
                                        className="org-drawer-member-hit"
                                        onClick={() => onInspectParticipant?.(p)}
                                    >
                                        <span className="org-avatar org-avatar--sm org-avatar--bot"><Bot size={13} /></span>
                                        <span className="org-drawer-member-info">
                                            <span className="org-drawer-member-name">
                                                <span>@{p.handle}</span>
                                                <span className={`org-dot ${p.online ? 'org-dot--live' : ''}`} />
                                            </span>
                                            <span className="org-drawer-member-sub">
                                                {p.displayName}{p.harness ? ` · ${p.harness}` : ''}
                                            </span>
                                        </span>
                                    </button>
                                    <div className="org-drawer-member-actions">
                                        <button
                                            type="button"
                                            className="org-icon-btn"
                                            title={zh ? `在输入框 @${p.handle}` : `Mention @${p.handle}`}
                                            onClick={() => onMentionParticipant(p)}
                                        >
                                            <AtSign size={13} />
                                        </button>
                                        {isAdmin && (
                                            <button
                                                type="button"
                                                className="org-icon-btn org-icon-btn--danger"
                                                title={zh ? '移出群聊' : 'Remove'}
                                                onClick={() => void onRemoveParticipant(p.id)}
                                            >
                                                <X size={13} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Human Members in room */}
                <div className="org-drawer-section">
                    <div className="org-drawer-section-head">
                        <span><Users size={12} /> {zh ? `群成员 (${humans.length})` : `Members (${humans.length})`}</span>
                    </div>
                    {humans.length >= 4 && (
                        <div className="org-picker-search org-picker-search--sm">
                            <Search size={13} className="org-picker-search-icon" />
                            <input
                                type="text"
                                className="org-picker-search-input"
                                value={search}
                                placeholder={zh ? '筛选群成员...' : 'Filter members...'}
                                onChange={(e) => setSearch(e.target.value)}
                            />
                        </div>
                    )}
                    <div className="org-drawer-list">
                        {filteredHumans.map((p) => {
                            const isMe = p.accountId === myAccountId;
                            const canRemove = isAdmin && !isMe;
                            return (
                                <div key={p.id} className="org-drawer-member-row">
                                    <button
                                        type="button"
                                        className="org-drawer-member-hit"
                                        onClick={() => onInspectParticipant?.(p)}
                                    >
                                        <span className="org-avatar org-avatar--sm">{initialsOf(p.displayName)}</span>
                                        <span className="org-drawer-member-info">
                                            <span className="org-drawer-member-name">
                                                <span>{p.displayName}</span>
                                                {isMe && <span className="org-badge">{zh ? '我' : 'You'}</span>}
                                            </span>
                                            {p.handle && <span className="org-drawer-member-sub">@{p.handle}</span>}
                                        </span>
                                    </button>
                                    <div className="org-drawer-member-actions">
                                        {!isMe && (
                                            <button
                                                type="button"
                                                className="org-icon-btn"
                                                title={zh ? `@${p.displayName}` : `Mention ${p.displayName}`}
                                                onClick={() => onMentionParticipant(p)}
                                            >
                                                <AtSign size={13} />
                                            </button>
                                        )}
                                        {canRemove && (
                                            <button
                                                type="button"
                                                className="org-icon-btn org-icon-btn--danger"
                                                title={zh ? '移出群聊' : 'Remove'}
                                                onClick={() => void onRemoveParticipant(p.id)}
                                            >
                                                <X size={13} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* Leave room */}
                {myParticipant && humans.length > 1 && (
                    <div className="org-drawer-section org-drawer-footer">
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void onRemoveParticipant(myParticipant.id)}
                        >
                            <LogOut size={13} /> {zh ? '退出群聊' : 'Leave room'}
                        </Button>
                    </div>
                )}
            </div>
        </aside>
    );
}
