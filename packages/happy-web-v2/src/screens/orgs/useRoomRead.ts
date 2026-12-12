import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { setActiveOrgRoomId } from '@/sync/orgRoomHelpers';

interface RoomRead {
    roomId?: string;
    seq?: number;
    following: boolean;
    stream: RefObject<HTMLDivElement | null>;
    onReadThrough?: (roomId: string, seq: number) => Promise<void>;
}

/** The rendered tail owns both the notification exemption and the receipt. */
export function useRoomRead({ roomId, seq, following, stream, onReadThrough }: RoomRead) {
    const active = following && onReadThrough ? roomId : undefined;
    useLayoutEffect(() => {
        if (!active) return;
        setActiveOrgRoomId(active);
        return () => setActiveOrgRoomId(null);
    }, [active]);
    useEffect(() => {
        if (!active || !seq || !onReadThrough || document.hidden) return;
        // Coalesce bursts and cancel on a room switch or a history jump.
        const frame = requestAnimationFrame(() => {
            const el = stream.current;
            if (!el || !el.clientHeight || document.hidden || el.scrollHeight - el.clientHeight - el.scrollTop > 2) return;
            void onReadThrough(active, seq);
        });
        return () => cancelAnimationFrame(frame);
    }, [active, seq, stream, onReadThrough]);
}
