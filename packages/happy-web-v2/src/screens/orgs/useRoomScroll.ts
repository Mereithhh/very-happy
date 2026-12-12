import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { OrgRoomDetailView, OrgRoomMessageView } from '@slopus/happy-wire';

// Keep scroll ownership inside the room. A progress frame can change the height of
// a row above the reader even when the number of messages hasn't changed.
export function useRoomScroll(messages?: readonly Pick<OrgRoomMessageView, 'seq'>[], readingSeq?: { current: number | null }) {
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    const historySeqs = useRef(new Set<number>());
    const loadingHistory = useCallback((page: OrgRoomDetailView) => {
        for (const message of page.messages) historySeqs.current.add(message.seq);
    }, []);
    const anchor = useRef<{ node: Element; offset: number } | null>(null);
    const previousMessages = useRef<typeof messages>(undefined);
    const [isNearBottom, setIsNearBottom] = useState(true);
    const [unseenCount, setUnseenCount] = useState(0);

    const handleScroll = useCallback(() => {
        const el = scrollContainerRef.current;
        const content = contentRef.current;
        if (!el || !content) return;
        const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop <= 2;
        follow.current = atEnd;
        setIsNearBottom(atEnd);
        if (atEnd) {
            setUnseenCount(0);
            anchor.current = null;
            if (readingSeq) readingSeq.current = null;
        } else {
            const top = el.getBoundingClientRect().top;
            const row = Array.from(content.children).find(item => item.getBoundingClientRect().bottom > top);
            if (readingSeq) readingSeq.current = Number(row?.getAttribute('data-room-seq')) || null;
            const card = row && Array.from(row.querySelectorAll('[data-agent-work-card]')).find(item => {
                const rect = item.getBoundingClientRect();
                return rect.top <= top && rect.bottom > top;
            });
            const node = card ?? row;
            anchor.current = node ? { node, offset: node.getBoundingClientRect().top - top } : null;
        }
    }, [readingSeq]);

    const scrollToBottom = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
        handleScroll();
    }, [handleScroll]);

    const ready = Boolean(messages);
    useLayoutEffect(() => {
        const el = scrollContainerRef.current;
        const content = contentRef.current;
        if (!ready || !el || !content) return;
        scrollToBottom();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            if (follow.current) {
                el.scrollTop = el.scrollHeight;
                return;
            }
            const saved = anchor.current;
            if (saved && content.contains(saved.node)) {
                el.scrollTop += saved.node.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
            }
            handleScroll();
        });
        observer.observe(content);
        observer.observe(el);
        return () => observer.disconnect();
    }, [ready, handleScroll, scrollToBottom]);

    useLayoutEffect(() => {
        const previous = previousMessages.current;
        previousMessages.current = messages;
        if (!messages) return;
        if (follow.current) scrollToBottom();
        else if (previous && messages.length > previous.length) {
            const seen = new Set(previous.map(m => m.seq));
            const added = messages.filter(m => !seen.has(m.seq) && !historySeqs.current.has(m.seq) && m.seq > (previous[0]?.seq ?? 0)).length;
            setUnseenCount(n => n + added);
        }
        historySeqs.current.clear();
    }, [messages, scrollToBottom]);

    return { loadingHistory, scrollContainerRef, contentRef, handleScroll, scrollToBottom, isNearBottom, unseenCount };
}
