import type { LocalNotifEntry } from './notificationInbox';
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
// A late, previously unseen message is still useful in the timeline. It
// must not raise a badge if this account has acknowledged a later sequence.
const receipts = new Map<string, number>();
export function noteRoomReceipt(accountId: string, roomId: string, seq: number) {
    if (!accountId || !Number.isSafeInteger(seq) || seq <= 0) return;
    const key = JSON.stringify([accountId, roomId]);
    receipts.set(key, Math.max(receipts.get(key) ?? 0, seq));
    if (receipts.size > 1024) receipts.delete(receipts.keys().next().value!);
}

export function roomMessageAlreadyRead(accountId: string | null, roomId: string, seq?: number) {
    return !!accountId && !!seq && seq <= (receipts.get(JSON.stringify([accountId, roomId])) ?? 0);
}

let orgUnreadTotal = 0;
const unreadListeners = new Set<() => void>();

export function setActiveOrgRoomId(roomId: string | null): void {
    activeRoomId = roomId;
}

export function getActiveOrgRoomId(): string | null {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden' ? null : activeRoomId;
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

// Dedupe message identity before the shared fan-out (badges, notifications,
// conversation). A smaller seq can still be a new message delivered late.
const recentMessages = new Set<string>();
export function dispatchOrgRoomRealtimeEvent(evt: OrgRoomRealtimeEvent): boolean {
    if (evt.kind === 'message') {
        const id = (evt.payload as { id?: string } | null)?.id;
        if (id) {
            const key = JSON.stringify([evt.orgId, evt.roomId, id]);
            if (recentMessages.has(key)) return false;
            recentMessages.add(key);
            if (recentMessages.size > 1024) recentMessages.delete(recentMessages.values().next().value!);
        }
    }
    for (const listener of roomListeners) {
        try { listener(evt); } catch { /* ignore listener errors */ }
    }
    return true;
}

// Local, bounded tombstones keep delayed POST results from resurrecting a finished card.
// Failed and cancelled IDs are reusable on explicit retry. Completed IDs are not.
export type LiveRoom = OrgRoomDetailView & { completedDispatchIds?: readonly string[] };

// History can overlap the live tail. Never replace a newer edit, reaction or
// dispatch state with the reply to a slower history request.
export function mergeRoomHistory(current: LiveRoom | null, page: OrgRoomDetailView) {
    if (!current || current.room.id !== page.room.id || current.room.orgId !== page.room.orgId) return current;
    const messages = new Map([...page.messages, ...current.messages].map(m => [m.id, m]));
    for (const message of page.messages) {
        if (message.deletedAt) messages.set(message.id, message);
    }
    const links = new Map([...(page.issueLinks ?? []), ...(current.issueLinks ?? [])].map(link => [link.id, link]));
    return { ...current, messages: [...messages.values()].sort((a, b) => a.seq - b.seq), issueLinks: [...links.values()] };
}

function compareDispatches(a: OrgRoomDispatchView, b: OrgRoomDispatchView) {
    return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

export function indexRoomDispatches(messages: readonly OrgRoomMessageView[], dispatches: readonly OrgRoomDispatchView[]) {
    const groups = new Map<string | null, OrgRoomDispatchView[]>();
    const ids = new Set(messages.map(m => m.id));
    for (const d of [...dispatches].sort(compareDispatches)) {
        // The server only returns the latest page. Do not drop work triggered before it.
        const anchor = ids.has(d.triggerMessageId) ? d.triggerMessageId : null;
        const group = groups.get(anchor) ?? [];
        group.push(d);
        groups.set(anchor, group);
    }
    return groups;
}

// Reconcile the latest page without discarding older, already loaded rows or
// letting an in-flight request bring back work that has since completed.
export function reconcileRoomSnapshot(snapshot: OrgRoomDetailView, previous: LiveRoom | null, events: OrgRoomRealtimeEvent[]) {
    const prior = previous?.room.id === snapshot.room.id ? previous : null;
    const completed = prior?.completedDispatchIds ?? [];
    const before = snapshot.messages[0]?.seq ?? 0;
    const history = prior?.messages.filter(m => m.seq < before) ?? [];
    const base: LiveRoom = {
        ...snapshot,
        messages: [...history, ...snapshot.messages],
        issueLinks: [...(prior?.issueLinks ?? []).filter(l => history.some(m => m.id === l.sourceMessageId)), ...(snapshot.issueLinks ?? [])],
        completedDispatchIds: completed,
        activeDispatches: snapshot.activeDispatches.filter(d => !completed.includes(d.id)).map(d => {
            const known = prior?.activeDispatches.find(item => item.id === d.id);
            return known ? { ...d, createdAt: known.createdAt } : d;
        }),
    };
    return events.reduce<LiveRoom | null>(reduceOrgRoomEvent, base);
}

export function roomActivity(dispatches: readonly OrgRoomDispatchView[]) {
    if (dispatches.some(d => d.status === 'awaiting_input' || d.phase === 'awaiting_input')) return 'awaiting_input';
    if (dispatches.some(d => ['queued', 'offline_queued', 'claimed', 'running'].includes(d.status))) return 'working';
    if (dispatches.some(d => d.status === 'failed' || d.status === 'timed_out')) return 'failed';
    return 'idle';
}

/** Pure reducer to fold incoming WS room events into the current room detail view. */
export function reduceOrgRoomEvent(
    current: LiveRoom | null,
    evt: OrgRoomRealtimeEvent,
): LiveRoom | null {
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
        const completed = current.completedDispatchIds ?? [];
        if (!d.id || completed.includes(d.id)) return current;
        const prev = current.activeDispatches.find(x => x.id === d.id);
        if (prev && (prev.updatedAt > d.updatedAt || (prev.updatedAt === d.updatedAt &&
            (d.status === 'queued' || d.status === 'offline_queued') && prev.status !== d.status))) return current;
        const others = current.activeDispatches.filter(x => x.id !== d.id);
        if (d.status === 'completed') {
            return { ...current, activeDispatches: others, completedDispatchIds: [...completed.slice(-99), d.id] };
        }
        // The queued frame uses the send time while progress uses the DB timestamp.
        // Freeze the first observed creation time so parallel jobs never trade places.
        const next = prev ? { ...d, createdAt: prev.createdAt } : d;
        return { ...current, activeDispatches: [...others, next].sort(compareDispatches) };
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
    notify?: boolean;
    handoffId: string;
    status: string;
    agentHandle?: string;
    intent?: string;
    fromSessionId?: string | null;
    resultSessionId?: string | null;
    resultSummary?: string | null;
    timestamp?: number;
}

export function orgHandoffPath(slug: string, handoffId: string) {
    return '/org/' + encodeURIComponent(slug) + '?tab=todos&handoffId=' + encodeURIComponent(handoffId);
}

// The notification store is device-local. Leave question text, results and session IDs in the authenticated view.
export function handoffNotice(evt: OrgHandoffRealtimeEvent, zh: boolean): LocalNotifEntry | null {
    if (!evt.handoffId || !(evt.notify ?? (evt.status === 'pending_approval'))) return null;
    const titles: Record<string, [string, string]> = {
        pending_approval: ['有请求等你批准', 'Request awaiting approval'],
        awaiting_input: ['需要你回复', 'Your input is needed'],
        completed: ['已回复，查看结果', 'Reply ready'],
        failed: ['未能完成请求', 'Request failed'],
        rejected: ['主人已拒绝请求', 'Request declined'],
        cancelled: ['请求已取消', 'Request cancelled'],
    };
    const labels = titles[evt.status];
    if (!labels) return null;
    const createdAt = evt.timestamp ?? Date.now();
    // A second input request after resuming can occur inside the normal 60-second deduplication window.
    const key = 'org-handoff:' + evt.handoffId + ':' + evt.status
        + (evt.status === 'awaiting_input' && evt.timestamp ? ':' + evt.timestamp : '');
    const needsInput = evt.status === 'pending_approval' || evt.status === 'awaiting_input';
    return {
        id: key + ':' + createdAt, key, kind: needsInput ? 'needsInput' : 'turnDone',
        href: orgHandoffPath(evt.orgSlug || evt.orgId, evt.handoffId),
        title: (evt.agentHandle ? '@' + evt.agentHandle : 'Bot') + ' · ' + labels[zh ? 0 : 1],
        createdAt, since: createdAt, read: false,
    };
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
