import { useMemo, useRef, useState } from 'react';
import { Link, useHref } from 'react-router-dom';
import { ExternalLink, AtSign, BellOff, Bot, Camera, Check, Copy, ImagePlus, Layers, Lock, LogOut, Pencil, Pin, RotateCcw, Search, Sparkles, UserPlus, Users, X } from 'lucide-react';
import type { OrgRoomBotReplyMode, OrgRoomDetailView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';
import { Button, Input, toast } from '@/ui';
import { ROOM_AVATAR_COLORS, ROOM_AVATAR_EMOJIS, RoomAvatar } from './RoomAvatar';

interface RoomInfoDrawerProps {
    zh: boolean;
    roomDetail: OrgRoomDetailView;
    myAccountId: string | null;
    isAdmin: boolean;
    canEditReplyMode: boolean;
    onClose: () => void;
    onOpenBatchInvite: () => void;
    onOpenSearch?: () => void;
    path: string;
    standalone: boolean;
    onUpdateRoom: (input: {
        name?: string;
        description?: string | null;
        avatarUrl?: string | null;
        avatarEmoji?: string | null;
        avatarColor?: string | null;
        botReplyMode?: OrgRoomBotReplyMode;
    }) => Promise<void>;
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
    canEditReplyMode,
    onClose,
    onOpenBatchInvite,
    onOpenSearch,
    path,
    standalone,
    onUpdateRoom,
    onMentionParticipant,
    onInspectParticipant,
    onRemoveParticipant,
}: RoomInfoDrawerProps) {
    const roomHref = useHref(path);
    const [manualLink, setManualLink] = useState('');
    const copyRoomLink = async () => {
        const link = new URL(roomHref, window.location.origin).href;
        try {
            await navigator.clipboard.writeText(link);
            setManualLink('');
            toast.success(zh ? '已复制群聊链接，仅有访问权限的成员可打开' : 'Room link copied. Only people with access can open it.');
        } catch {
            setManualLink(link);
        }
    };
    const [search, setSearch] = useState('');
    const [editing, setEditing] = useState(false);
    const [avatarEditorOpen, setAvatarEditorOpen] = useState(false);
    const [uploadingAvatar, setUploadingAvatar] = useState(false);
    const [editName, setEditName] = useState(roomDetail.room.name);
    const [editDesc, setEditDesc] = useState(roomDetail.room.description ?? '');
    const [saving, setSaving] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const roomId = roomDetail.room.id;
    const isPinned = useRoomPrefsStore((s) => s.pinnedRoomIds.includes(roomId));
    const isMuted = useRoomPrefsStore((s) => s.mutedRoomIds.includes(roomId));
    const togglePin = useRoomPrefsStore((s) => s.togglePin);
    const toggleMute = useRoomPrefsStore((s) => s.toggleMute);

    const handleUploadAvatarFile = async (file: File) => {
        if (!file.type.startsWith('image/')) {
            toast.error(zh ? '请选择图片文件（PNG/JPG/WebP/GIF）' : 'Please select an image file');
            return;
        }
        if (file.size > 4 * 1024 * 1024) {
            toast.error(zh ? '群头像图片不能超过 4MB' : 'Avatar image must be under 4MB');
            return;
        }
        setUploadingAvatar(true);
        try {
            const dataBase64 = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result ?? ''));
                reader.onerror = () => reject(new Error('read_failed'));
                reader.readAsDataURL(file);
            });
            const uploaded = await apiOrgs.uploadRoomImage(roomId, dataBase64, file.name);
            await onUpdateRoom({ avatarUrl: uploaded.url, avatarEmoji: null });
            setAvatarEditorOpen(false);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (zh ? '上传群头像失败' : 'Failed to upload avatar'));
        } finally {
            setUploadingAvatar(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const handlePickEmoji = async (emoji: string) => {
        setSaving(true);
        try {
            await onUpdateRoom({
                avatarEmoji: emoji,
                avatarUrl: null,
                avatarColor: roomDetail.room.avatarColor || 'teal',
            });
        } finally {
            setSaving(false);
        }
    };

    const handlePickColor = async (colorKey: string) => {
        setSaving(true);
        try {
            await onUpdateRoom({
                avatarColor: colorKey === 'default' ? null : colorKey,
                ...(roomDetail.room.avatarUrl ? { avatarUrl: null } : {}),
            });
        } finally {
            setSaving(false);
        }
    };

    const handleResetAvatar = async () => {
        setSaving(true);
        try {
            await onUpdateRoom({ avatarUrl: null, avatarEmoji: null, avatarColor: null });
            setAvatarEditorOpen(false);
        } finally {
            setSaving(false);
        }
    };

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

    const visibilityLabel = roomDetail.room.visibility === 'private'
        ? (zh ? '私密群聊' : 'Private room')
        : (roomDetail.room.visibility === 'team' || roomDetail.room.teamId)
            ? (zh ? '仅团队可见' : 'Team only')
            : (zh ? '全组织公开' : 'Org-wide');

    return (
        <aside className="org-room-drawer" data-room-info-drawer aria-label={zh ? '群聊信息' : 'Room info'}>
            <div className="org-room-drawer-head">
                <span className="org-room-drawer-title">{zh ? '群聊信息' : 'Group info'}</span>
                <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                    <X size={15} />
                </button>
            </div>

            <div className="org-room-drawer-scroll">
                {/* Room Identity, Avatar & Edit */}
                <div className="org-drawer-section">
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) void handleUploadAvatarFile(file);
                        }}
                    />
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
                            <div className="org-drawer-room-hero">
                                <button
                                    type="button"
                                    className="org-drawer-avatar-btn"
                                    data-room-avatar-edit-btn
                                    disabled={!isAdmin}
                                    title={isAdmin ? (zh ? '点击更换群头像' : 'Change group avatar') : roomDetail.room.name}
                                    onClick={() => isAdmin && setAvatarEditorOpen((v) => !v)}
                                >
                                    <RoomAvatar room={roomDetail.room} size="lg" />
                                    {isAdmin && (
                                        <span className="org-drawer-avatar-badge" aria-hidden>
                                            <Camera size={11} />
                                        </span>
                                    )}
                                </button>
                                <div className="org-drawer-room-meta">
                                    <div className="org-drawer-room-top">
                                        <span className="org-drawer-room-name">{roomDetail.room.name}</span>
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
                                    <div className="org-drawer-room-badges">
                                        <span className="org-badge org-badge--subtle">
                                            {roomDetail.room.visibility === 'private' ? <Lock size={10} /> : (roomDetail.room.visibility === 'team' || roomDetail.room.teamId) ? <Layers size={10} /> : null}
                                            {visibilityLabel}
                                        </span>
                                        <span className="org-drawer-room-stat">
                                            {zh ? `${humans.length} 人 · ${agents.length} Bot` : `${humans.length} members · ${agents.length} bots`}
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {isAdmin && avatarEditorOpen && (
                                <div className="org-avatar-editor" data-room-avatar-editor>
                                    <div className="org-avatar-editor-head">
                                        <span>{zh ? '更换群头像' : 'Customize group avatar'}</span>
                                        <div className="org-actions">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                disabled={uploadingAvatar}
                                                onClick={() => fileInputRef.current?.click()}
                                            >
                                                <ImagePlus size={12} /> {uploadingAvatar ? (zh ? '上传中…' : 'Uploading…') : (zh ? '上传图片' : 'Upload')}
                                            </Button>
                                            {(roomDetail.room.avatarUrl || roomDetail.room.avatarEmoji || roomDetail.room.avatarColor) && (
                                                <Button size="sm" variant="ghost" disabled={saving} onClick={() => void handleResetAvatar()}>
                                                    <RotateCcw size={12} /> {zh ? '默认' : 'Reset'}
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="org-avatar-emoji-grid">
                                        {ROOM_AVATAR_EMOJIS.map((em) => (
                                            <button
                                                key={em}
                                                type="button"
                                                className={`org-avatar-emoji-btn${roomDetail.room.avatarEmoji === em && !roomDetail.room.avatarUrl ? ' is-selected' : ''}`}
                                                disabled={saving}
                                                onClick={() => void handlePickEmoji(em)}
                                            >
                                                {em}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="org-avatar-color-row">
                                        {ROOM_AVATAR_COLORS.map((c) => {
                                            const active = (roomDetail.room.avatarColor ?? 'default') === c.key;
                                            return (
                                                <button
                                                    key={c.key}
                                                    type="button"
                                                    className={`org-avatar-color-dot${active ? ' is-selected' : ''}`}
                                                    style={{ background: c.bg, color: c.fg }}
                                                    title={zh ? c.labelZh : c.labelEn}
                                                    disabled={saving}
                                                    onClick={() => void handlePickColor(c.key)}
                                                >
                                                    {active && <Check size={11} />}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <div className="org-drawer-room-desc">
                                {roomDetail.room.description || (zh ? '暂无群公告' : 'No room topic set')}
                            </div>
                            <div className="org-drawer-quick-actions">
                                <Button size="sm" variant="secondary" data-drawer-batch-invite onClick={onOpenBatchInvite}>
                                    <UserPlus size={13} /> {zh ? '批量拉人' : 'Add members'}
                                </Button>
                                {isAdmin && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setAvatarEditorOpen((v) => !v)}
                                    >
                                        <Camera size={13} /> {zh ? '群头像' : 'Avatar'}
                                    </Button>
                                )}
                                {onOpenSearch && (
                                    <Button size="sm" variant="ghost" data-drawer-open-search onClick={onOpenSearch}>
                                        <Search size={13} /> {zh ? '搜索消息' : 'Search'}
                                    </Button>
                                )}
                                <Button size="sm" variant="ghost" data-copy-room-link onClick={() => void copyRoomLink()}>
                                    <Copy size={13} /> {zh ? '复制群聊链接' : 'Copy room link'}
                                </Button>
                                {!standalone && (
                                    <Link className="org-drawer-popout" to={`${path}/standalone`} target="_blank" rel="noopener">
                                        <ExternalLink size={13} /> {zh ? '在新标签页打开群聊' : 'Open room in new tab'}
                                    </Link>
                                )}
                            </div>
                            {manualLink && (
                                <label className="org-field">
                                    <span role="status">{zh ? '无法写入剪贴板，选中链接后手动复制。' : 'Clipboard unavailable. Select and copy this room link.'}</span>
                                    <Input readOnly value={manualLink} onFocus={(e) => e.currentTarget.select()} />
                                </label>
                            )}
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

                {/* B-1047: Room Bot Proactivity Mode */}
                <div className="org-drawer-section" data-drawer-bot-reply-mode>
                    <div className="org-drawer-section-head">
                        <span><Sparkles size={12} /> {zh ? '群内 Bot 主动响应' : 'Bot proactivity'}</span>
                    </div>
                    <div className="org-vis-segmented org-reply-modes" role="radiogroup" aria-label={zh ? 'Bot 响应方式' : 'Bot replies'}>
                        {([
                            ['smart', zh ? '智能响应' : 'Smart'],
                            ['mention_only', zh ? '仅 @ 时' : '@ only'],
                            ['always', zh ? '全员积极' : 'Always'],
                        ] as const).map(([mode, label]) => {
                            const currentMode: OrgRoomBotReplyMode = roomDetail.room.botReplyMode ?? 'smart';
                            const active = currentMode === mode;
                            return (
                                <button
                                    key={mode}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    disabled={!canEditReplyMode || saving}
                                    className={`org-vis-seg-btn ${active ? 'is-on' : ''}`}
                                    data-bot-reply-mode-opt={mode}
                                    onClick={async () => {
                                        if (!canEditReplyMode || active || saving) return;
                                        setSaving(true);
                                        try {
                                            await onUpdateRoom({ botReplyMode: mode });
                                        } finally {
                                            setSaving(false);
                                        }
                                    }}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                    <p className="org-faint" style={{ margin: '6px 0 0', fontSize: 12, lineHeight: 1.45 }}>
                        {(roomDetail.room.botReplyMode ?? 'smart') === 'smart'
                            ? (zh ? '无需每次 @：单 Bot 群、回复 Bot 消息或相关问题自动响应，纯闲聊保持安静。' : 'Auto-replies in 1-bot rooms, direct replies, or relevant questions; stays quiet on side chatter.')
                            : roomDetail.room.botReplyMode === 'mention_only'
                                ? (zh ? '仅在消息中明确 @Bot 时才触发回复。' : 'Bots only respond when explicitly @mentioned.')
                                : (zh ? '每条人工消息都会通知群内 Bot 评估是否介入。' : 'Every human message notifies room bots to evaluate and reply.')}
                    </p>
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
