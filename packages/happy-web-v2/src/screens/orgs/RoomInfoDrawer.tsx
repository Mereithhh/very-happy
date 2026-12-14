import { useRef, useState } from 'react';
import { Link, useHref } from 'react-router-dom';
import {
    ArrowLeft,
    AtSign,
    BellOff,
    Bot,
    Camera,
    Check,
    ChevronRight,
    ExternalLink,
    Lock,
    LogOut,
    Pencil,
    Pin,
    RotateCcw,
    Search,
    UserMinus,
    UserPlus,
    Users,
    X,
} from 'lucide-react';
import type {
    OrgRoomBotReplyMode,
    OrgRoomDetailView,
    OrgRoomParticipantView,
    OrgRoomUpdate,
} from '@slopus/happy-wire';
import { apiOrgs } from '@/sync/apiOrgs';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';
import { Button } from '@/ui/Button';
import { Input } from '@/ui/Input';
import { Segmented } from '@/ui/Segmented';
import {
    AvatarUpload,
    CopyValue,
    EditSheet,
    blockDestructiveEnter,
    type PendingImage,
} from '@/ui/IdentityControls';
import { UserAvatar } from '@/ui/UserAvatar';
import { ROOM_AVATAR_COLORS, ROOM_AVATAR_EMOJIS, RoomAvatar } from './RoomAvatar';
import './roomInfo.css';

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

type Room = OrgRoomDetailView['room'];

function RoomEditor({
    room,
    zh,
    close,
    save,
}: {
    room: Room;
    zh: boolean;
    close: () => void;
    save: RoomInfoDrawerProps['onUpdateRoom'];
}) {
    const [base] = useState(room);
    const [name, setName] = useState(base.name);
    const [description, setDescription] = useState(base.description ?? '');
    const [image, setImage] = useState<PendingImage | null>(null);
    const [url, setUrl] = useState(base.avatarUrl ?? null);
    const [emoji, setEmoji] = useState(base.avatarEmoji ?? null);
    const [color, setColor] = useState(base.avatarColor ?? null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const uploaded = useRef<{ image: PendingImage; url: string } | null>(null);
    const patch: OrgRoomUpdate = {};
    if (name.trim() !== base.name) patch.name = name.trim();
    if (description.trim() !== (base.description ?? '')) patch.description = description.trim() || null;
    if (color !== (base.avatarColor ?? null)) patch.avatarColor = color;
    if (emoji !== (base.avatarEmoji ?? null)) patch.avatarEmoji = emoji;
    if (url !== (base.avatarUrl ?? null)) patch.avatarUrl = url;
    const dirty = !!image || !!Object.keys(patch).length;
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy || !dirty || !name.trim()) return;
        setBusy(true);
        setError('');
        try {
            if (image) {
                if (uploaded.current?.image !== image) {
                    const res = await apiOrgs.uploadRoomImage(room.id, image.data, image.name);
                    uploaded.current = { image, url: res.url };
                }
                patch.avatarUrl = uploaded.current.url;
                patch.avatarEmoji = null;
            }
            await save(patch);
            close();
        } catch {
            setError(
                zh
                    ? '保存失败，修改已保留。请检查权限或网络后重试。'
                    : 'Could not save. Check access or connection and try again.',
            );
        } finally {
            setBusy(false);
        }
    };
    const clearImage = () => {
        setImage(null);
        setUrl(null);
    };
    return (
        <EditSheet title={zh ? '编辑群资料' : 'Edit room'} zh={zh} busy={busy} dirty={dirty} onClose={close}>
            <form onSubmit={submit} data-room-avatar-editor>
                <div className="id-content">
                    <div className="id-portrait">
                        <RoomAvatar
                            room={{
                                ...room,
                                avatarUrl: image?.data || url,
                                avatarEmoji: emoji,
                                avatarColor: color,
                            }}
                            size="lg"
                        />
                        <AvatarUpload zh={zh} disabled={busy} onPick={setImage} />
                        <button
                            className="id-ghost"
                            type="button"
                            disabled={busy}
                            title={zh ? '恢复默认头像' : 'Default icon'}
                            aria-label={zh ? '恢复默认头像' : 'Default icon'}
                            onClick={() => {
                                clearImage();
                                setEmoji(null);
                                setColor(null);
                            }}
                        >
                            <RotateCcw size={16} />
                        </button>
                    </div>
                    <div className="ri-options">
                        {ROOM_AVATAR_EMOJIS.map((icon) => (
                            <button
                                type="button"
                                key={icon}
                                disabled={busy}
                                className="id-ghost"
                                aria-pressed={!image && !url && emoji === icon}
                                onClick={() => {
                                    clearImage();
                                    setEmoji(icon);
                                }}
                            >
                                {icon}
                            </button>
                        ))}
                    </div>
                    {image || url ? (
                        <div className="id-hint">
                            {zh
                                ? '已选图片。选择上方表情可切换为图标并设置底色。'
                                : 'Select an emoji to replace the photo with a colored icon.'}
                        </div>
                    ) : (
                        <div className="id-colors">
                            {ROOM_AVATAR_COLORS.map((c) => {
                                const active = (color ?? 'default') === c.key;
                                return (
                                    <button
                                        type="button"
                                        key={c.key}
                                        disabled={busy}
                                        title={zh ? c.labelZh : c.labelEn}
                                        aria-label={zh ? c.labelZh : c.labelEn}
                                        aria-pressed={active}
                                        onClick={() => setColor(c.key === 'default' ? null : c.key)}
                                    >
                                        <span style={{ color: c.fg }}>{active && <Check size={15} />}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    <Input
                        label={zh ? '群名称' : 'Room name'}
                        value={name}
                        disabled={busy}
                        maxLength={80}
                        onChange={(e) => setName(e.target.value)}
                        error={name.trim() ? '' : zh ? '请输入群名称。' : 'Enter a room name.'}
                    />
                    <label className="id-bio">
                        <span>
                            {zh ? '群公告' : 'Announcement'}
                            <small>{description.length} / 400</small>
                        </span>
                        <textarea
                            rows={3}
                            disabled={busy}
                            value={description}
                            maxLength={400}
                            onChange={(e) => setDescription(e.target.value)}
                        />
                    </label>
                    {error && (
                        <div role="alert" className="id-error">
                            {error}
                        </div>
                    )}
                </div>
                <div className="id-actions">
                    <Button type="button" variant="ghost" onClick={close} disabled={busy}>
                        {zh ? '取消' : 'Cancel'}
                    </Button>
                    <Button type="submit" variant="primary" loading={busy} disabled={!dirty || !name.trim()}>
                        {zh ? '保存群资料' : 'Save changes'}
                    </Button>
                </div>
            </form>
        </EditSheet>
    );
}

function MemberAvatar({ p }: { p: OrgRoomParticipantView }) {
    return p.kind === 'agent' ? (
        <span className="ri-agent">
            <Bot size={18} />
            {p.online && <i />}
        </span>
    ) : (
        <UserAvatar
            name={p.displayName}
            size="md"
            color={p.profileMeta?.avatarColor}
            avatarUrl={p.profileMeta?.avatarUrl}
        />
    );
}

export function RoomInfoDrawer({
    zh,
    roomDetail: { room, participants },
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
    const href = useHref(path);
    const pin = useRoomPrefsStore((s) => s.pinnedRoomIds.includes(room.id));
    const mute = useRoomPrefsStore((s) => s.mutedRoomIds.includes(room.id));
    const togglePin = useRoomPrefsStore((s) => s.togglePin);
    const toggleMute = useRoomPrefsStore((s) => s.toggleMute);
    const [edit, setEdit] = useState(false);
    const [members, setMembers] = useState(false);
    const [search, setSearch] = useState('');
    const [remove, setRemove] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [mode, setMode] = useState<OrgRoomBotReplyMode | null>(null);
    const [modeError, setModeError] = useState(false);
    const humans = participants.filter((p) => p.kind === 'human');
    const agents = participants.filter((p) => p.kind === 'agent');
    const me = humans.find((p) => myAccountId && p.accountId === myAccountId);
    const target = participants.find((p) => p.id === remove);
    const leaving = target !== undefined && target === me;
    const q = search.trim().toLowerCase().replace(/^@/, '');
    const results = [...humans, ...agents].filter((p) =>
        [p.displayName, p.handle, p.harness].some((v) => v?.toLowerCase().includes(q)),
    );
    const askRemove = (p: OrgRoomParticipantView) => {
        setFailed(false);
        setRemove(p.id);
    };
    const confirmRemove = async () => {
        if (!target || (!isAdmin && !leaving) || busy) return;
        setBusy(true);
        try {
            await onRemoveParticipant(target.id);
            setRemove(null);
            if (leaving) onClose();
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    };
    const updateMode = async (next: OrgRoomBotReplyMode) => {
        if (!canEditReplyMode || mode) return;
        setMode(next);
        setModeError(false);
        try {
            await onUpdateRoom({ botReplyMode: next });
        } catch {
            setModeError(true);
        } finally {
            setMode(null);
        }
    };
    const current = mode ?? room.botReplyMode ?? 'smart';
    const visibility =
        room.visibility === 'private'
            ? zh
                ? '私密群聊'
                : 'Private'
            : room.visibility === 'team' || room.teamId
              ? zh
                  ? (room.kind === 'issue' ? '仅团队可见' : '团队与组长邀请的访客可见，访客限 7 天')
                  : (room.kind === 'issue' ? 'Team only' : 'Team and 7-day guests invited by leads')
              : zh
                ? '组织公开'
                : 'Org-wide';
    const count = zh
        ? humans.length + ' 人 · ' + agents.length + ' 个 Agent'
        : humans.length + ' people · ' + agents.length + ' agents';
    return (
        <aside className="org-room-drawer ri" data-room-info-drawer aria-label={zh ? '群聊信息' : 'Room info'}>
            <header className="ri-head">
                {members && (
                    <button
                        className="id-ghost"
                        aria-label={zh ? '返回群聊信息' : 'Back'}
                        onClick={() => {
                            setMembers(false);
                            setSearch('');
                        }}
                    >
                        <ArrowLeft size={17} />
                    </button>
                )}
                <h2>{members ? (zh ? '群成员' : 'Members') : zh ? '群聊信息' : 'Room info'}</h2>
                <button type="button" className="id-ghost" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            {members ? (
                <div className="ri-members">
                    <div className="ri-search">
                        <Input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            leftIcon={<Search size={15} />}
                            placeholder={zh ? '搜索成员或 Agent' : 'Find members or agents'}
                            aria-label={zh ? '搜索成员或 Agent' : 'Find members or agents'}
                            rightSlot={
                                search ? (
                                    <button
                                        className="id-ghost"
                                        onClick={() => setSearch('')}
                                        aria-label={zh ? '清除搜索' : 'Clear'}
                                    >
                                        <X size={14} />
                                    </button>
                                ) : null
                            }
                        />
                        <button
                            type="button"
                            className="id-ghost"
                            onClick={onOpenBatchInvite}
                            aria-label={zh ? '添加成员' : 'Invite'}
                        >
                            <UserPlus size={17} />
                        </button>
                    </div>
                    <small>
                        {q ? (zh ? '找到 ' + results.length + ' 个结果' : results.length + ' results') : count}
                    </small>
                    <div className="ri-scroll">
                        {results.map((p) => (
                            <div key={p.id} className="ri-member">
                                <button
                                    className="id-ghost ri-person"
                                    type="button"
                                    onClick={() => onInspectParticipant?.(p)}
                                    disabled={!onInspectParticipant}
                                >
                                    <MemberAvatar p={p} />
                                    <span>
                                        <strong>
                                            {p.displayName}
                                            {p === me && (zh ? '（我）' : ' (you)')}
                                        </strong>
                                        <small>
                                            {[p.handle ? '@' + p.handle : '', p.harness]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </small>
                                    </span>
                                </button>
                                {p !== me && (
                                    <button
                                        type="button"
                                        className="id-ghost"
                                        aria-label={'@' + p.displayName}
                                        title={'@' + p.displayName}
                                        onClick={() => onMentionParticipant(p)}
                                    >
                                        <AtSign size={16} />
                                    </button>
                                )}
                                {isAdmin && myAccountId && p !== me && (
                                    <button
                                        type="button"
                                        className="id-ghost ri-danger"
                                        aria-label={(zh ? '移出 ' : 'Remove ') + p.displayName}
                                        title={zh ? '移出群聊' : 'Remove from room'}
                                        onClick={() => askRemove(p)}
                                    >
                                        <UserMinus size={16} />
                                    </button>
                                )}
                            </div>
                        ))}
                        {!results.length && (
                            <div className="ri-none">
                                <Search size={22} />
                                <strong>{zh ? '没有匹配的成员' : 'No matches'}</strong>
                                <Button onClick={() => setSearch('')}>{zh ? '清除搜索' : 'Clear search'}</Button>
                            </div>
                        )}
                    </div>
                </div>
            ) : (
                <div className="ri-scroll">
                    <div className="ri-hero">
                        <button
                            type="button"
                            data-room-avatar-edit-btn
                            disabled={!isAdmin}
                            className="ri-image"
                            aria-label={zh ? '编辑群头像' : 'Edit avatar'}
                            onClick={() => setEdit(true)}
                        >
                            <RoomAvatar room={room} size="lg" />
                            {isAdmin && <Camera size={15} />}
                        </button>
                        <div>
                            <h3>{room.name}</h3>
                            <small>
                                {room.visibility === 'private' ? <Lock size={12} /> : <Users size={12} />}
                                {visibility}
                            </small>
                        </div>
                        {isAdmin && (
                            <button
                                className="id-ghost"
                                aria-label={zh ? '编辑群资料' : 'Edit room'}
                                onClick={() => setEdit(true)}
                            >
                                <Pencil size={16} />
                            </button>
                        )}
                    </div>
                    {(room.description || isAdmin) && (
                        <button
                            className="ri-description"
                            type="button"
                            disabled={!isAdmin}
                            onClick={() => setEdit(true)}
                        >
                            <small>{zh ? '群公告' : 'Announcement'}</small>
                            <span>{room.description || (zh ? '添加公告' : 'Add an announcement')}</span>
                        </button>
                    )}
                    <div className="ri-actions">
                        <button className="id-ghost" data-drawer-batch-invite onClick={onOpenBatchInvite}>
                            <UserPlus size={17} />
                            {zh ? '添加成员' : 'Invite'}
                        </button>
                        {onOpenSearch && (
                            <button className="id-ghost" data-drawer-open-search onClick={onOpenSearch}>
                                <Search size={17} />
                                {zh ? '查找消息' : 'Search'}
                            </button>
                        )}
                        <div data-copy-room-link>
                            <CopyValue
                                label={
                                    zh
                                        ? '复制群聊链接，仅限已有权限的成员访问'
                                        : 'Copy room link for members with access'
                                }
                                value={new URL(href, window.location.href).href}
                                zh={zh}
                            >
                                {zh ? '复制链接' : 'Copy link'}
                            </CopyValue>
                        </div>
                    </div>
                    <button className="ri-roster" type="button" onClick={() => setMembers(true)}>
                        <span>
                            <strong>{zh ? '群成员' : 'Members'}</strong>
                            <small>{count}</small>
                        </span>
                        <span className="ri-stack">
                            {[...humans, ...agents].slice(0, 4).map((p) => (
                                <MemberAvatar p={p} key={p.id} />
                            ))}
                        </span>
                        <ChevronRight size={16} />
                    </button>
                    <section className="ri-section">
                        <small>{zh ? '仅本机生效' : 'On this device'}</small>
                        <button
                            type="button"
                            className="ri-toggle"
                            data-drawer-toggle-pin
                            aria-pressed={pin}
                            onClick={() => togglePin(room.id)}
                        >
                            <Pin size={16} />
                            {zh ? '置顶群聊' : 'Pin room'}
                            <i />
                        </button>
                        <button
                            type="button"
                            className="ri-toggle"
                            data-drawer-toggle-mute
                            aria-pressed={mute}
                            onClick={() => toggleMute(room.id)}
                        >
                            <BellOff size={16} />
                            {zh ? '消息免打扰' : 'Mute notifications'}
                            <i />
                        </button>
                    </section>
                    <section className="ri-section" data-drawer-bot-reply-mode>
                        <strong>{zh ? 'Agent 回复方式' : 'Agent replies'}</strong>
                        <Segmented<OrgRoomBotReplyMode>
                            value={current}
                            onChange={(next) => void updateMode(next)}
                            label={zh ? 'Agent 回复方式' : 'Agent replies'}
                            disabled={!canEditReplyMode || !!mode}
                            options={[
                                { value: 'smart', label: zh ? '智能' : 'Smart' },
                                { value: 'mention_only', label: zh ? '仅 @ 时' : '@ only' },
                                { value: 'always', label: zh ? '每条消息' : 'Always' },
                            ]}
                        />
                        <small aria-live="polite">
                            {current === 'smart'
                                ? zh
                                    ? '单 Agent 群、直接回复或相关问题会触发响应。'
                                    : 'Responds in single-agent rooms, direct replies and relevant discussions.'
                                : current === 'mention_only'
                                  ? zh
                                      ? '只有明确 @Agent 的消息才会触发回复。'
                                      : 'Only responds to explicit mentions.'
                                  : zh
                                    ? '每条成员消息都会通知所有 Agent 判断是否回复。'
                                    : 'Agents evaluate every human message before responding.'}
                        </small>
                        {modeError && (
                            <div role="alert" className="id-error">
                                {zh ? '设置未更新，请重新选择。' : 'Not saved. Please try again.'}
                            </div>
                        )}
                    </section>
                    <div className="ri-tail">
                        {!standalone && (
                            <Link className="id-ghost" to={path + '/standalone'} target="_blank" rel="noopener">
                                <ExternalLink size={15} />
                                {zh ? '在新标签页打开' : 'Open in new tab'}
                            </Link>
                        )}
                        {me && humans.length > 1 && (
                            <button className="id-ghost ri-danger" onClick={() => askRemove(me)}>
                                <LogOut size={15} />
                                {zh ? '退出群聊' : 'Leave room'}
                            </button>
                        )}
                    </div>
                </div>
            )}
            {isAdmin && edit && <RoomEditor zh={zh} room={room} close={() => setEdit(false)} save={onUpdateRoom} />}
            {target && (isAdmin || leaving) && (
                <EditSheet
                    zh={zh}
                    busy={busy}
                    dirty={false}
                    onClose={() => setRemove(null)}
                    title={leaving ? (zh ? '退出群聊？' : 'Leave room?') : zh ? '移出群聊？' : 'Remove from room?'}
                >
                    <div className="id-content">
                        <div className="ri-target">
                            <MemberAvatar p={target} />
                            <strong>{target.displayName}</strong>
                            {target.handle && <small>@{target.handle}</small>}
                        </div>
                        <div className="ri-confirm">
                            {leaving
                                ? zh
                                    ? '你将退出「' + room.name + '」。'
                                    : 'You will leave ' + room.name + '.'
                                : zh
                                  ? '将「' + target.displayName + '」移出「' + room.name + '」。此操作仅影响本群。'
                                  : 'Remove ' + target.displayName + ' from ' + room.name + ' only.'}
                        </div>
                        {failed && (
                            <div className="id-error" role="alert">
                                {zh
                                    ? '未能完成，请检查权限或网络后重试。'
                                    : 'Check your access or connection and try again.'}
                            </div>
                        )}
                    </div>
                    <div className="id-actions">
                        <Button disabled={busy} onClick={() => setRemove(null)}>
                            {zh ? '取消' : 'Cancel'}
                        </Button>
                        <Button
                            variant="danger"
                            onKeyDown={blockDestructiveEnter}
                            loading={busy}
                            onClick={() => void confirmRemove()}
                        >
                            {leaving ? (zh ? '退出群聊' : 'Leave room') : zh ? '确认移出' : 'Remove'}
                        </Button>
                    </div>
                </EditSheet>
            )}
        </aside>
    );
}
