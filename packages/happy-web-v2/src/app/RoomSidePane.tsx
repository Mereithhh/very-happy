import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@/i18n/useTranslation';
import { useRightPanelResize } from '@/screens/files/useFilesPanelWidth';
import { useLocalSettingMutable } from '@/sync/storage';
import { useIsDesktop } from './useMediaQuery';

type PaneKind = 'drawer' | 'peek';

export function roomPaneBounds(kind: PaneKind, available: number) {
    const peek = kind === 'peek';
    const minWidth = peek ? 340 : 280;
    const maxWidth = Math.max(minWidth, Math.min(available - 340, peek ? 960 : 560));
    const defaultWidth = peek ? Math.min(620, Math.round(available * 0.46)) : 300;
    return { minWidth, maxWidth, defaultWidth, overlay: available < minWidth + 340 };
}

/** Measure the actual conversation column, which can also share space with a Bot session. */
export function RoomSidePane({ kind, children, onClose, onOverlay }: { kind: PaneKind; children: ReactNode; onClose: () => void; onOverlay?: (covered: boolean) => void }) {
    const pane = useRef<HTMLDivElement>(null);
    const [available, setAvailable] = useState(0);
    const [stored, setStored] = useLocalSettingMutable(kind === 'peek' ? 'roomPeekWidth' : 'roomDrawerWidth');
    const desktop = useIsDesktop();
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    useLayoutEffect(() => {
        const parent = pane.current?.parentElement;
        if (!parent) return;
        const measure = () => setAvailable(parent.clientWidth);
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(parent);
        return () => observer.disconnect();
    }, []);

    const { minWidth, maxWidth, defaultWidth, overlay } = roomPaneBounds(kind, available);
    const floating = !desktop || overlay;
    useLayoutEffect(() => {
        onOverlay?.(floating);
        return () => onOverlay?.(false);
    }, [floating, onOverlay]);
    const { width, handleProps, dragging } = useRightPanelResize({
        minWidth, maxWidth, restingWidth: stored ?? defaultWidth, setStored,
        labels: {
            label: kind === 'peek' ? (zh ? '调整旁观面板宽度' : 'Resize split watch') : (zh ? '调整群聊侧栏宽度' : 'Resize room sidebar'),
            hint: zh ? '拖动调整宽度，双击恢复默认' : 'Drag to resize, double-click to reset',
        },
    });
    const floatingWidth = kind === 'peek' ? '100%' : 'min(320px, 88%)';
    return (
        <>
            {floating && <div className="room-pane-scrim" data-room-drawer-scrim aria-hidden onClick={onClose} />}
            <div ref={pane} className={floating ? 'room-side-pane room-side-pane--overlay' : 'room-side-pane'}
                style={{ width: floating ? floatingWidth : width }} data-room-pane={kind}>
                {!floating && <div className="room-pane-resize" data-dragging={dragging || undefined} {...handleProps} />}
                {children}
            </div>
        </>
    );
}
