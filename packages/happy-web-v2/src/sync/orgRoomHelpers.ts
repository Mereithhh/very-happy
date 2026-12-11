import type {
    OrgRoomDetailView,
    OrgRoomDispatchView,
    OrgRoomMessageReactionView,
    OrgRoomMessageView,
    OrgRoomParticipantView,
} from '@slopus/happy-wire';

export interface OrgRoomRealtimeEvent {
    type: 'org-room-event';
    orgId: string;
    orgSlug?: string;
    roomId: string;
    roomName?: string;
    kind: 'message' | 'message_updated' | 'dispatch' | 'participant' | 'reaction' | 'read' | 'pin';
    payload: unknown;
    timestamp?: number;
}

type OrgRoomEventListener = (evt: OrgRoomRealtimeEvent) => void;
const roomListeners = new Set<OrgRoomEventListener>();

let activeRoomId: string | null = null;
let orgUnreadTotal = 0;
const unreadListeners = new Set<() => void>();

export function setActiveOrgRoomId(roomId: string | null): void {
    activeRoomId = roomId;
}

export function getActiveOrgRoomId(): string | null {
    return activeRoomId;
}

export function getOrgUnreadTotal(): number {
    return orgUnreadTotal;
}

export function setOrgUnreadTotal(count: number): void {
    const next = Math.max(0, Math.floor(count));
    if (next === orgUnreadTotal) return;
    orgUnreadTotal = next;
    for (const l of unreadListeners) l();
}

export function bumpOrgUnreadTotal(delta: number): void {
    setOrgUnreadTotal(orgUnreadTotal + delta);
}

export function subscribeOrgUnreadTotal(listener: () => void): () => void {
    unreadListeners.add(listener);
    return () => { unreadListeners.delete(listener); };
}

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
    if (evt.kind === 'message' && evt.payload && typeof evt.payload === 'object') {
        const msg = evt.payload as OrgRoomMessageView;
        if (current.messages.some(m => m.id === msg.id)) return current;
        return {
            ...current,
            messages: [...current.messages, msg].sort((a, b) => a.seq - b.seq),
        };
    }
    if (evt.kind === 'message_updated' && evt.payload && typeof evt.payload === 'object') {
        const msg = evt.payload as OrgRoomMessageView;
        return {
            ...current,
            messages: current.messages.map((m) => (m.id === msg.id ? msg : m)),
        };
    }
    if (evt.kind === 'reaction' && evt.payload && typeof evt.payload === 'object') {
        const p = evt.payload as { messageId?: string; reactions?: OrgRoomMessageReactionView[] };
        if (!p.messageId || !Array.isArray(p.reactions)) return current;
        return {
            ...current,
            messages: current.messages.map((m) => (m.id === p.messageId ? { ...m, reactions: p.reactions } : m)),
        };
    }
    if (evt.kind === 'read' && evt.payload && typeof evt.payload === 'object') {
        const p = evt.payload as { accountId?: string; lastReadSeq?: number };
        if (!p.accountId || typeof p.lastReadSeq !== 'number') return current;
        const seq = p.lastReadSeq;
        return {
            ...current,
            participants: current.participants.map((part) => {
                if (part.kind !== 'human' || part.accountId !== p.accountId) return part;
                const prevSeq = part.lastReadSeq ?? 0;
                return seq > prevSeq ? { ...part, lastReadSeq: seq } : part;
            }),
        };
    }
    if (evt.kind === 'pin' && evt.payload && typeof evt.payload === 'object') {
        const p = evt.payload as { pinnedMessage?: OrgRoomMessageView | null };
        return {
            ...current,
            pinnedMessage: p.pinnedMessage ?? null,
        };
    }
    if (evt.kind === 'participant' && evt.payload && typeof evt.payload === 'object') {
        const p = evt.payload as { action?: string; agentId?: string; boundSessionId?: string | null; boundMachineId?: string | null };
        if (p.action === 'bound' && p.agentId) {
            return {
                ...current,
                participants: current.participants.map((part) => {
                    if (part.kind !== 'agent' || part.agentId !== p.agentId) return part;
                    return {
                        ...part,
                        boundSessionId: p.boundSessionId ?? part.boundSessionId,
                        boundMachineId: p.boundMachineId ?? part.boundMachineId,
                    };
                }),
            };
        }
    }
    if (evt.kind === 'dispatch' && evt.payload && typeof evt.payload === 'object') {
        const d = evt.payload as OrgRoomDispatchView;
        const others = current.activeDispatches.filter(x => x.id !== d.id);
        const keepActive =
            d.status === 'queued' ||
            d.status === 'claimed' ||
            d.status === 'running' ||
            d.status === 'awaiting_input' ||
            d.status === 'offline_queued' ||
            d.status === 'failed' ||
            d.status === 'cancelled';
        return {
            ...current,
            activeDispatches: keepActive ? [d, ...others] : others,
        };
    }
    return current;
}

export interface MessageReadStatus {
    readBy: OrgRoomParticipantView[];
    unreadBy: OrgRoomParticipantView[];
    totalOthers: number;
    allRead: boolean;
}

/**
 * B-1038: Feishu-style per-message read receipt computation from human participants' `lastReadSeq`.
 */
export function computeMessageReadStatus(
    messageSeq: number,
    participants: readonly OrgRoomParticipantView[],
    senderAccountId: string | null,
): MessageReadStatus {
    const readBy: OrgRoomParticipantView[] = [];
    const unreadBy: OrgRoomParticipantView[] = [];
    for (const p of participants) {
        if (p.kind !== 'human' || !p.accountId) continue;
        if (senderAccountId && p.accountId === senderAccountId) continue;
        if ((p.lastReadSeq ?? 0) >= messageSeq) {
            readBy.push(p);
        } else {
            unreadBy.push(p);
        }
    }
    const totalOthers = readBy.length + unreadBy.length;
    return {
        readBy,
        unreadBy,
        totalOthers,
        allRead: totalOthers > 0 && unreadBy.length === 0,
    };
}

/** Extract an in-progress `@query` token right before the composer cursor for autocomplete (supports Unicode/Chinese names). */
export function extractActiveMentionQuery(text: string, cursorPos: number): { start: number; query: string } | null {
    const before = text.slice(0, cursorPos);
    const match = /(^|[\s(（[【])@([^\s@]{0,32})$/.exec(before);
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

export interface OrgHandoffRealtimeEvent {
    type: 'org-handoff-event';
    orgId: string;
    orgSlug?: string;
    handoffId: string;
    status: string;
    agentHandle?: string;
    intent?: string;
    fromSessionId?: string | null;
    resultSessionId?: string | null;
    resultSummary?: string | null;
    timestamp?: number;
}

const handoffListeners = new Set<(evt: OrgHandoffRealtimeEvent) => void>();

export function subscribeOrgHandoffEvents(listener: (evt: OrgHandoffRealtimeEvent) => void): () => void {
    handoffListeners.add(listener);
    return () => { handoffListeners.delete(listener); };
}

export function dispatchOrgHandoffRealtimeEvent(evt: OrgHandoffRealtimeEvent): void {
    for (const listener of handoffListeners) {
        try {
            listener(evt);
        } catch {
            // Never let a single subscriber break event fan-out.
        }
    }
}
