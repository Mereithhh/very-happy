import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { OrgRoomDetailView, OrgRoomMessageView } from '@slopus/happy-wire';
import { apiOrgs } from '@/sync/apiOrgs';
import { toast } from '@/ui';

type Props = {
    roomId?: string;
    focusMessageId: string | null;
    messages?: OrgRoomMessageView[];
    scrollContainerRef: RefObject<HTMLDivElement | null>;
    handleScroll: () => void;
    loadingHistory: (page: OrgRoomDetailView) => void;
    onLoadHistory: (page: OrgRoomDetailView) => void;
    zh: boolean;
};

export function useRoomHistory({ roomId, focusMessageId, messages, scrollContainerRef, handleScroll, loadingHistory, onLoadHistory, zh }: Props) {
    const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
    const [target, setTarget] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [positioned, setPositioned] = useState<string | null>(null);
    const request = useRef(0);
    useEffect(() => () => { request.current++; }, [roomId]);

    const jumpToMessage = useCallback(async (id: string) => {
        if (!roomId) return;
        const ticket = ++request.current;
        setTarget(null);
        setBusy(true);
        try {
            if (!scrollContainerRef.current?.querySelector(`[data-room-msg-id="${CSS.escape(id)}"]`)) {
                const page = await apiOrgs.getRoom(roomId, 41, id);
                if (ticket !== request.current) return;
                if (page.room.id !== roomId || !page.messages.some(m => m.id === id)) throw new Error('Missing message');
                loadingHistory(page);
                onLoadHistory(page);
            }
            setTarget(id);
        } catch {
            if (ticket === request.current) {
                setPositioned(id);
                toast.error(zh ? '无法定位原消息，消息可能已撤回或无权访问' : 'Original message unavailable or restricted');
            }
        } finally {
            if (ticket === request.current) setBusy(false);
        }
    }, [loadingHistory, onLoadHistory, roomId, scrollContainerRef, zh]);

    useEffect(() => {
        setPositioned(null);
        if (focusMessageId) void jumpToMessage(focusMessageId);
    }, [focusMessageId, jumpToMessage]);

    // Only move the conversation after React has inserted the requested page.
    useLayoutEffect(() => {
        const el = scrollContainerRef.current;
        if (!el || !target) return;
        const row = el.querySelector(`[data-room-msg-id="${CSS.escape(target)}"]`);
        if (!row) return;
        const rect = row.getBoundingClientRect();
        el.scrollTop += rect.top - el.getBoundingClientRect().top - Math.max(0, (el.clientHeight - rect.height) / 2);
        handleScroll();
        setPositioned(target);
        setHighlightedMsgId(target);
        setTarget(null);
    }, [target, messages, scrollContainerRef, handleScroll]);

    useEffect(() => {
        if (!highlightedMsgId) return;
        const timer = window.setTimeout(() => setHighlightedMsgId(null), 2400);
        return () => window.clearTimeout(timer);
    }, [highlightedMsgId]);

    const loadGap = async (before: number, after: number) => {
        if (!roomId || busy) return;
        const ticket = ++request.current;
        const start = Math.max(after, before - 51);
        setBusy(true);
        try {
            const page = await apiOrgs.roomHistory(roomId, start, before - 1 - start);
            if (ticket === request.current && page.room.id === roomId) {
                loadingHistory(page);
                onLoadHistory(page);
            }
        } catch {
            if (ticket === request.current) toast.error(zh ? '加载失败，请重试' : 'Cannot load messages. Try again.');
        } finally {
            if (ticket === request.current) setBusy(false);
        }
    };
    // The tail renders before a deep link can fetch and scroll to an old
    // message. It must not generate a receipt during that intermediate paint.
    const positioning = !!focusMessageId && !positioned;
    return { highlightedMsgId, jumpToMessage, loadGap, busy, positioning };
}
