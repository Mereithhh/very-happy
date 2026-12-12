import { useMemo, useState } from 'react';
import { useStore } from 'zustand';
import { Link } from 'react-router-dom';
import { BellOff, LayoutGrid, PanelLeftClose, Pin, Search, SquarePen, X } from 'lucide-react';
import type { OrgRoomSummaryView } from '@slopus/happy-wire';
import { useRightPanelResize } from '@/screens/files/useFilesPanelWidth';
import { useLocalSettingMutable } from '@/sync/storage';
import { ChangelogHintSlot } from '@/app/ChangelogHintSlot';
import { RoomAvatar } from './RoomAvatar';
import { roomPath } from './orgWorkflow';
import { formatShortTime, inboxRooms, type InboxFilter } from './inboxRows';
import { roomComposer, type Composer, type RoomDrafts } from './roomDrafts';
import { useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { useRoomPrefsStore } from '@/sync/roomPrefsStore';

function Preview({ room, composer, zh }: { room: OrgRoomSummaryView; composer: Composer; zh: boolean }) {
    const draft = useStore(composer, s => s.draft.trim() || (s.pendingImages.length ? (zh ? '[图片]' : '[Image]') : ''));
    const live = useWorkbenchTabsStore(s => s.roomLiveState[room.id]);
    const activity = live === 'working' ? (zh ? 'Bot 处理中' : 'Bot working')
        : live === 'awaiting_input' ? (zh ? '等待回复' : 'Needs input')
        : live === 'failed' ? (zh ? '执行失败' : 'Failed') : null;
    const sender = room.lastMessageSenderName;
    return (
        <span className="org-inbox-preview">
            {room.hasUnreadMention && !!room.unreadCount && <strong>{zh ? '[有人@你] ' : '[@you] '}</strong>}
            {activity && <span className="org-inbox-activity" data-state={live}>{activity} · </span>}
            {draft ? <><strong>{zh ? '[草稿] ' : '[Draft] '}</strong>{draft}</>
                : room.lastMessagePreview ? (sender ? sender + ': ' : '') + room.lastMessagePreview
                : room.participantCount + (zh ? ' 位成员' : ' members')}
        </span>
    );
}

type Props = {
    rooms: OrgRoomSummaryView[];
    drafts: RoomDrafts;
    activeId?: string;
    slug: string;
    name: string;
    zh: boolean;
    standalone: boolean;
    available: number;
    split: boolean;
    onNew: () => void;
    onCollapse: () => void;
};

export function RoomInbox({ rooms, activeId, drafts, slug, name, zh, standalone, split, available, onNew, onCollapse }: Props) {
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<InboxFilter>('all');
    const [stored, setStored] = useLocalSettingMutable('roomListWidth');
    const pins = useRoomPrefsStore(s => s.pinnedRoomIds);
    const muted = useRoomPrefsStore(s => s.mutedRoomIds);
    const list = useMemo(() => inboxRooms(rooms, pins, filter, query), [rooms, pins, filter, query]);
    const { width, handleProps, dragging } = useRightPanelResize({
        side: 'left', restingWidth: stored ?? Math.min(300, Math.round(available * 0.32)),
        minWidth: 232, maxWidth: Math.max(232, Math.min(440, available - 396)), setStored,
        labels: {
            label: zh ? '调整群列表宽度' : 'Resize room list',
            hint: zh ? '拖动调整宽度，双击恢复默认' : 'Drag to resize, double-click to reset',
        },
    });
    const filters = [
        ['all', zh ? '全部' : 'All'],
        ['unread', zh ? '未读' : 'Unread'],
        ['mentions', zh ? '@我' : '@Me'],
    ] as const;
    const workspace = activeId ? roomPath(slug, activeId) : '/org/' + encodeURIComponent(slug);
    const homeLabel = zh ? '在工作台打开' : 'Open in workspace';
    return (
        <nav className="org-inbox" aria-label={zh ? '群聊' : 'Rooms'} style={{ width: split ? width : '100%' }}>
            {standalone && (
                <div className="org-inbox-heading">
                    <Link to={workspace} className="org-icon-btn org-room-return" aria-label={homeLabel} title={homeLabel}>
                        <LayoutGrid size={16} />
                    </Link>
                    <strong>{name}</strong>
                    <button className="org-icon-btn" onClick={onNew} title={zh ? '新建群聊' : 'New room'} aria-label={zh ? '新建群聊' : 'New room'}>
                        <SquarePen size={16} />
                    </button>
                    {split && activeId && (
                        <button className="org-icon-btn" onClick={onCollapse} aria-label={zh ? '收起群列表' : 'Hide rooms'}
                            title={zh ? '收起群列表' : 'Hide rooms'}><PanelLeftClose size={16} /></button>
                    )}
                </div>
            )}
            {!activeId && <ChangelogHintSlot kind="room" />}
            <div className="org-inbox-query">
                <Search size={14} aria-hidden />
                <input type="text" inputMode="search" autoComplete="off" value={query}
                    aria-label={zh ? '搜索群聊' : 'Search rooms'} placeholder={zh ? '搜索群聊' : 'Search rooms'}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); }
                        if (e.key === 'ArrowDown' || e.key === 'Enter') {
                            const first = e.currentTarget.closest('nav')?.querySelector<HTMLAnchorElement>('.org-room-item');
                            if (e.key === 'Enter') first?.click();
                            else first?.focus();
                        }
                    }} />
                {query && <button aria-label={zh ? '清除' : 'Clear'} onClick={() => setQuery('')}><X size={14} /></button>}
            </div>
            <div className="org-inbox-filter" role="group" aria-label={zh ? '筛选群聊' : 'Filter rooms'}>
                {filters.map(([id, title]) => (
                    <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{title}</button>
                ))}
            </div>
            <div className="org-inbox-list" key={filter + ':' + query}>
                {list.map(r => (
                    <Link key={r.id} className="org-room-item" aria-current={activeId === r.id ? 'page' : undefined}
                        data-inbox-room={r.id} state={{ roomList: slug }}
                        to={roomPath(slug, r.id) + (standalone ? '/standalone' : '')}
                        onKeyDown={e => {
                            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                            e.preventDefault();
                            const next = e.key === 'ArrowUp' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
                            if (next instanceof HTMLElement) next.focus();
                        }}>
                        <RoomAvatar room={r} />
                        <span className="org-inbox-text">
                            <span className="org-room-item-top">
                                <strong>{r.name}</strong>
                                {r.kind === 'issue' && <span className="mono">Issue</span>}
                                {pins.includes(r.id) && <Pin size={12} aria-label={zh ? '已置顶' : 'Pinned'} />}
                                {muted.includes(r.id) && <BellOff size={12} aria-label={zh ? '免打扰' : 'Muted'} />}
                                <time>{formatShortTime(r.lastMessageAt, zh)}</time>
                            </span>
                            <span className="org-inbox-bottom">
                                <Preview room={r} composer={roomComposer(drafts, r.id)} zh={zh} />
                                {!!r.unreadCount && <span className="org-inbox-badge" data-muted={muted.includes(r.id)}>
                                    {r.unreadCount > 99 ? '99+' : r.unreadCount}
                                </span>}
                            </span>
                        </span>
                    </Link>
                ))}
                {!list.length && (
                    <div className="org-inbox-empty">
                        {!rooms.length ? <button onClick={onNew}>{zh ? '新建第一个群聊' : 'Create your first room'}</button>
                            : query ? (zh ? '没有匹配的群聊' : 'No matching rooms')
                            : filter === 'unread' ? (zh ? '没有未读消息' : 'All caught up')
                            : (zh ? '没有未读的提及' : 'No unread mentions')}
                    </div>
                )}
            </div>
            {split && <div className="room-pane-resize" data-dragging={dragging || undefined} {...handleProps} />}
        </nav>
    );
}
