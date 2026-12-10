import type { OrgRoomDetailView, OrgRoomDispatchView, OrgRoomMessageView } from '@slopus/happy-wire';

export interface OrgRoomRealtimeEvent {
    type: 'org-room-event';
    orgId: string;
    roomId: string;
    event: 'message' | 'dispatch' | 'participant';
    payload: unknown;
}

type OrgRoomEventListener = (evt: OrgRoomRealtimeEvent) => void;
const roomListeners = new Set<OrgRoomEventListener>();

export function subscribeOrgRoomEvents(listener: OrgRoomEventListener): () => void {
    roomListeners.add(listener);
    return () => { roomListeners.delete(listener); };
}

export function dispatchOrgRoomRealtimeEvent(evt: OrgRoomRealtimeEvent): void {
    for (const listener of roomListeners) {
        try { listener(evt); } catch { /* ignore listener errors */ }
    }
}

/** Pure reducer to fold incoming WS room events into the current room detail view. */
export function reduceOrgRoomEvent(
    current: OrgRoomDetailView | null,
    evt: OrgRoomRealtimeEvent,
): OrgRoomDetailView | null {
    if (!current || current.room.id !== evt.roomId) return current;
    if (evt.event === 'message' && evt.payload && typeof evt.payload === 'object') {
        const msg = evt.payload as OrgRoomMessageView;
        if (current.messages.some(m => m.id === msg.id)) return current;
        return {
            ...current,
            messages: [...current.messages, msg].sort((a, b) => a.seq - b.seq),
        };
    }
    if (evt.event === 'dispatch' && evt.payload && typeof evt.payload === 'object') {
        const d = evt.payload as OrgRoomDispatchView;
        const others = current.activeDispatches.filter(x => x.id !== d.id);
        const keepActive = d.status === 'queued' || d.status === 'claimed' || d.status === 'running' || d.status === 'offline_queued';
        return {
            ...current,
            activeDispatches: keepActive ? [d, ...others] : others,
        };
    }
    return current;
}

/** Extract an in-progress `@query` token right before the composer cursor for autocomplete. */
export function extractActiveMentionQuery(text: string, cursorPos: number): { start: number; query: string } | null {
    const before = text.slice(0, cursorPos);
    const match = /(^|[\s(（[【])@([a-zA-Z0-9_-]{0,32})$/.exec(before);
    if (!match) return null;
    const query = match[2] ?? '';
    const start = cursorPos - query.length - 1;
    return { start, query: query.toLowerCase() };
}

export function insertMentionHandle(text: string, start: number, cursorPos: number, handle: string): { nextText: string; nextCursor: number } {
    const prefix = text.slice(0, start);
    const suffix = text.slice(cursorPos);
    const inserted = `@${handle} `;
    return {
        nextText: `${prefix}${inserted}${suffix}`,
        nextCursor: prefix.length + inserted.length,
    };
}
