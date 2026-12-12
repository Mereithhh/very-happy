import type { OrgRoomSummaryView } from '@slopus/happy-wire';

export function formatShortTime(ts: number | null | undefined, zh: boolean): string {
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

export type InboxFilter = 'all' | 'unread' | 'mentions';

export function inboxRooms(rooms: readonly OrgRoomSummaryView[], pinned: readonly string[], filter: InboxFilter, query: string) {
    const text = query.trim().replace(/^#/, '').toLowerCase();
    const pins = new Set(pinned);
    return rooms.filter(r => {
        if (filter !== 'all' && !r.unreadCount) return false;
        if (filter === 'mentions' && !r.hasUnreadMention) return false;
        return r.name.toLowerCase().includes(text);
    }).sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id))
        || (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
}
