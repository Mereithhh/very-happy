/**
 * Main agent (B-916a) views that pull in the transcript renderer (Markdown):
 * lazy-loaded so the shell chunk stays small.
 *  - MainAgentDock (B-923): the desktop column — a resize separator on its
 *    left edge (pointer drag, keyboard, double-click resets, a drag far past
 *    the minimum collapses it) and the panel.
 *  - MainAgentPage: the /main-agent full-screen conversation with the briefing board.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import { useIsDesktop } from '@/app/useMediaQuery';
import { OVERLAY_PRIORITY, useOverlayTurn } from '@/app/overlayQueue';
import { useMainAgentWaiting } from '@/assistant/mainAgentEntries';
import { useAppBack } from '@/app/appBack';
import { useKeyboardViewportPin } from '@/app/useKeyboardViewportPin';
import { useTranslation } from '@/i18n/useTranslation';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { useMainAgentState } from '@/assistant/useMainAgent';
import { MainAgentPanel } from './MainAgentPanel';
import { useNeedsYouSync } from '@/sync/needsYou';
import { dockKeyboardWidth, dockRawWidthFromPointer, DOCK_MIN, shouldCollapseDock } from './mainAgentDock';
import { mainAgentToolCopy } from './toolCards/mainAgentToolCopy';
import { MainAgentInbox, mainAgentInboxCopy } from './MainAgentInbox';
import { canInlineMainAgentBriefing } from './mainAgentPageLayout';
import './mainAgentPage.css';

const BRIEFING_COLLAPSED_KEY = 'vh.main-agent-briefing-collapsed.v1';

function readBriefingCollapsed() {
    try { return localStorage.getItem(BRIEFING_COLLAPSED_KEY) === '1'; }
    catch { return false; }
}

function storeBriefingCollapsed(collapsed: boolean) {
    try { localStorage.setItem(BRIEFING_COLLAPSED_KEY, collapsed ? '1' : '0'); }
    catch { /* The current page still retains its local state. */ }
}

type Drag = { pointerId: number; edge: number; startX: number; active: boolean; width: number; collapse: boolean };

export function MainAgentDock({ width, maxWidth, notesYield }: { width: number; maxWidth: number; notesYield: boolean }) {
    const state = useMainAgentState();
    const { lang } = useTranslation();
    const copy = mainAgentToolCopy(lang);
    const ref = useRef<HTMLDivElement | null>(null);
    const openRequest = useMainAgentStore((s) => s.openRequest);
    const close = () => useMainAgentStore.getState().setDockOpen(false);
    const [live, setLive] = useState<{ width: number; collapse: boolean } | null>(null);
    const drag = useRef<Drag | null>(null);
    const shown = live?.width ?? width;

    // A temporary open or handover puts the caret in the composer.
    const mountedRequest = useRef(openRequest);
    useEffect(() => {
        if (openRequest === mountedRequest.current && openRequest === 0) return;
        const el = ref.current;
        (el?.querySelector<HTMLElement>('.ma-input') ?? el)?.focus();
    }, [openRequest, state.kind]);

    const end = (commit: boolean) => {
        const d = drag.current;
        drag.current = null;
        document.body.classList.remove('vh-col-resizing');
        setLive(null);
        if (!d || !d.active || !commit) return;
        if (d.collapse) close();
        else useMainAgentStore.getState().setDockWidth(d.width);
    };

    return (
        <>
            <div className="app-resize-handle ma-dock-handle" role="separator" aria-orientation="vertical" tabIndex={0}
                aria-label={copy.dockResize} title={copy.dockResizeHint}
                aria-valuemin={DOCK_MIN} aria-valuemax={maxWidth} aria-valuenow={shown}
                data-collapse={live?.collapse ? 'armed' : undefined}
                onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    const row = ref.current?.parentElement?.parentElement;
                    drag.current = { pointerId: e.pointerId, edge: row ? row.getBoundingClientRect().right : window.innerWidth, startX: e.clientX, active: false, width, collapse: false };
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                }}
                onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d || d.pointerId !== e.pointerId) return;
                    if (!d.active) {
                        if (Math.abs(e.clientX - d.startX) <= 4) return;
                        d.active = true;
                        document.body.classList.add('vh-col-resizing');
                    }
                    const raw = dockRawWidthFromPointer(e.clientX, d.edge);
                    d.width = Math.min(maxWidth, Math.max(DOCK_MIN, Math.round(raw)));
                    d.collapse = shouldCollapseDock(raw);
                    setLive({ width: d.width, collapse: d.collapse });
                }}
                onPointerUp={() => end(true)}
                onPointerCancel={() => end(false)}
                onLostPointerCapture={() => { if (drag.current) end(true); }}
                onDoubleClick={() => useMainAgentStore.getState().setDockWidth(null)}
                onKeyDown={(e) => {
                    if (e.key === 'Escape' && drag.current) { e.preventDefault(); end(false); return; }
                    const next = dockKeyboardWidth(width, e.key, e.shiftKey, Number.MAX_SAFE_INTEGER);
                    if (next === null) return;
                    e.preventDefault();
                    useMainAgentStore.getState().setDockWidth(Math.min(maxWidth, next));
                }}
            />
            <aside className={`ma-dock${live?.collapse ? ' ma-dock--collapse-armed' : ''}`} ref={ref} tabIndex={-1} style={{ width: shown }}
                data-testid="main-agent-dock"
                onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && e.target === e.currentTarget) { e.preventDefault(); close(); } }}>
                <div className="ma-dock-col">
                    {notesYield && (
                        <div className="ma-dock-notice" role="status">
                            <span>{copy.notesYield}</span>
                            <button type="button" className="ma-link-btn" onClick={close}>{copy.dockCollapse}</button>
                        </div>
                    )}
                    <MainAgentPanel state={state} variant="dock" onClose={close} />
                </div>
            </aside>
        </>
    );
}

export function MainAgentPage({ rootPath = '/' }: { rootPath?: string } = {}) {
    const state = useMainAgentState();
    const navigate = useNavigate();
    const { goBack } = useAppBack();
    const { lang } = useTranslation();
    const copy = mainAgentInboxCopy(lang);
    const waiting = useMainAgentWaiting();
    const desktop = useIsDesktop();
    const [search, setSearch] = useSearchParams();
    const showWaiting = search.get('inbox') === '1';
    const [collapsed, setCollapsed] = useState(readBriefingCollapsed);
    const [inline, setInline] = useState(false);
    const ref = useRef<HTMLDivElement | null>(null);
    const waitingHead = useRef<HTMLHeadingElement | null>(null);
    const showButton = useRef<HTMLButtonElement | null>(null);
    const inboxOpen = inline && (!collapsed || showWaiting);
    const drawerOpen = useOverlayTurn(!inline && showWaiting, OVERLAY_PRIORITY.interaction);
    const sessionId = state.kind === 'ready' ? state.session.id : null;

    useKeyboardViewportPin(ref);
    useNeedsYouSync();

    useLayoutEffect(() => {
        const page = ref.current;
        if (!page) return;
        const measure = () => setInline(canInlineMainAgentBriefing(page.getBoundingClientRect().width, desktop));
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const observer = new ResizeObserver(measure);
        observer.observe(page);
        return () => observer.disconnect();
    }, [desktop]);

    const setShowWaiting = (open: boolean) => {
        const next = new URLSearchParams(search);
        if (open) next.set('inbox', '1');
        else next.delete('inbox');
        setSearch(next, { replace: true });
    };

    const changeCollapsed = (next: boolean) => {
        storeBriefingCollapsed(next);
        setCollapsed(next);
        if (next && showWaiting) setShowWaiting(false);
        requestAnimationFrame(() => (next ? showButton.current : waitingHead.current)?.focus());
    };

    useEffect(() => {
        if (inline && showWaiting) waitingHead.current?.focus();
    }, [inline, showWaiting]);

    const headerAction = inline
        ? !inboxOpen && (
            <button type="button" className="ma-inbox-control" ref={showButton} title={copy.show}
                onClick={() => changeCollapsed(false)}>
                <PanelRightOpen size={17} aria-hidden />{copy.open(waiting)}
            </button>
        )
        : (
            <Dialog.Trigger asChild>
                <button type="button" className="ma-inbox-control" title={copy.show}>{copy.open(waiting)}</button>
            </Dialog.Trigger>
        );

    return (
        <Dialog.Root open={drawerOpen} onOpenChange={setShowWaiting}>
            <div className="ma-page ma-home-page" ref={ref}>
                <MainAgentPanel state={state} variant="page" fullSession rootPath={rootPath} showBack={!desktop} headerAction={headerAction}
                    onClose={() => { if (!goBack()) navigate(rootPath, { replace: true }); }} />
                {inboxOpen && (
                    <aside className="ma-home-inbox" aria-labelledby="ma-home-waiting">
                        <div className="ma-inbox-header">
                            <h1 className="ma-inbox-heading" id="ma-home-waiting" ref={waitingHead} tabIndex={-1}>{copy.waiting(waiting)}</h1>
                            <button type="button" className="ma-inbox-icon" aria-label={copy.hide} title={copy.hide}
                                onClick={() => changeCollapsed(true)}>
                                <PanelRightClose size={18} aria-hidden />
                            </button>
                        </div>
                        <div className="ma-inbox-scroll">
                            <MainAgentInbox rootPath={rootPath} sessionId={sessionId} />
                        </div>
                    </aside>
                )}
                <Dialog.Overlay className="ma-inbox-scrim" />
                <Dialog.Content className="ma-inbox-dialog" aria-modal="true" aria-describedby={undefined}>
                    <div className="ma-inbox-header">
                        <Dialog.Title className="ma-inbox-heading">{copy.waiting(waiting)}</Dialog.Title>
                        <Dialog.Close className="ma-inbox-icon" aria-label={copy.close} title={copy.close}><X size={20} aria-hidden /></Dialog.Close>
                    </div>
                    <div className="ma-inbox-scroll">
                        <MainAgentInbox rootPath={rootPath} sessionId={sessionId} />
                    </div>
                </Dialog.Content>
            </div>
        </Dialog.Root>
    );
}
