import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { MessageTime } from '@/screens/session/MessageTime';

const LONG_PRESS_MS = 500;
const DRAG_THRESHOLD = 8;

/** Keep timestamps out of the reading flow without taking over native selection or scrolling. */
export function MainAgentMessageTime({ createdAt, children }: { createdAt?: number; children: ReactNode }) {
    const [held, setHeld] = useState(false);
    const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
    const dismiss = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const cancel = () => {
        clearTimeout(press.current?.timer);
        press.current = null;
    };
    useEffect(() => () => {
        clearTimeout(press.current?.timer);
        clearTimeout(dismiss.current);
    }, []);

    const start = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== 'touch' || !event.isPrimary) return;
        cancel();
        press.current = {
            x: event.clientX, y: event.clientY,
            timer: setTimeout(() => {
                setHeld(true);
                clearTimeout(dismiss.current);
                dismiss.current = setTimeout(() => setHeld(false), 1800);
            }, LONG_PRESS_MS),
        };
    };

    return (
        <div
            className="ma-timed"
            data-time-visible={held || undefined}
            onPointerDown={start}
            onPointerMove={(event) => {
                const origin = press.current;
                if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > DRAG_THRESHOLD) cancel();
            }}
            onPointerUp={cancel}
            onPointerCancel={cancel}
        >
            {children}
            <MessageTime createdAt={createdAt} />
        </div>
    );
}
