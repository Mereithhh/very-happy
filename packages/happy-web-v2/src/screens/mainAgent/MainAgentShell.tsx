/**
 * Main agent (B-916a, B-923) shell pieces:
 *  - MainAgentHost: mounted once in AppLayout. Keeps the KV pointer fresh,
 *    turns an open request into the docked column (wide desktop) or the
 *    full-screen /main-agent page (narrow windows, phones), owns ⌘⇧E.
 *  - MainAgentDockSlot: the column's place at the right end of the shell's
 *    main row (AppShell `aside`). Measures the row to decide whether the
 *    column fits (mainAgentDock.ts rules) and renders it lazily.
 *  - MainAgentPage: the /main-agent route (MainAgentViews).
 *  - MainAgentEntry: the always-visible sidebar row above 新建会话; B-991:
 *    「N 件等你」 on it, and on phones the home list's ask bar + status line.
 */

import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowUp, Bot } from 'lucide-react';
import { StatusDot } from '@/ui';
import { useIsDesktop, useMediaQuery } from '@/app/useMediaQuery';
import { useTranslation } from '@/i18n/useTranslation';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { mainAgentDockShowing, toggleMainAgent, useMainAgentStore } from '@/assistant/mainAgentStore';
import { useMainAgentPointerSync, useMainAgentState } from '@/assistant/useMainAgent';
import { mainAgentDot, mainAgentStatusDot } from '@/assistant/mainAgent';
import { isMainAgentChord, MAIN_AGENT_CHORD_HINT } from '@/screens/command/mainAgentPalette';
import { canDock, DETAIL_RESERVE, DOCK_HANDLE, DOCK_MIN, dockLayout, dockMaxWidth, NOTES_HANDLE, NOTES_MIN } from './mainAgentDock';
import { storage, useLocalSetting, useSetting } from '@/sync/storage';
import { askOrOpenMainAgent, shouldStartOnMainAgent, useMainAgentWaiting } from '@/assistant/mainAgentEntries';
import { useImeGuard } from '@/utils/ime';
import { resolveNotesPanelWidth } from '@/screens/notes/notesPanelWidth';
import './mainAgent.css';

const MainAgentDock = lazy(() => import('./MainAgentViews').then((m) => ({ default: m.MainAgentDock })));

export const MAIN_AGENT_PATH = '/main-agent';

/** The page under the shell's root (`/` in the app; the DEV device harness mounts it elsewhere). */
export function mainAgentPath(rootPath = '/'): string {
    return `${rootPath.replace(/\/$/, '')}${MAIN_AGENT_PATH}`;
}

/** B-991: the cold-start decision is taken once per page load (a remounted shell never redirects again). */
let startupDecided = false;
/** Tests only. */
export function resetMainAgentStartupForTest() { startupDecided = false; }

function isInstalledApp(): boolean {
    return typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches === true;
}

export function MainAgentHost({ rootPath = '/' }: { rootPath?: string } = {}) {
    useMainAgentPointerSync();
    const navigate = useNavigate();
    const location = useLocation();
    const openRequest = useMainAgentStore((s) => s.openRequest);
    const pagePath = mainAgentPath(rootPath);
    const onPage = location.pathname === pagePath;
    const handled = useRef(openRequest);
    const isDesktop = useIsDesktop();
    const dataReady = storage((s) => s.isDataReady);
    const startup = useSetting('mainAgentStartup');

    // B-991 「打开 app 先进主 agent」: phones / the installed app, cold start on the root only
    useEffect(() => {
        if (startupDecided || !dataReady) return;
        const go = shouldStartOnMainAgent({ setting: startup, dataReady, pathname: location.pathname, rootPath, phoneOrInstalled: !isDesktop || isInstalledApp(), decided: startupDecided });
        startupDecided = true;
        if (go) navigate(pagePath);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once, when the synced settings arrive
    }, [dataReady]);

    // an open request: dock the column when this window can, else the full-screen page
    useEffect(() => {
        if (openRequest === handled.current) return;
        handled.current = openRequest;
        const st = useMainAgentStore.getState();
        if (st.dockAvailable && !onPage) st.setDockOpen(true);
        else if (!onPage) navigate(pagePath);
    }, [openRequest, onPage, navigate, pagePath]);

    // ⌘⇧E toggles the main agent anywhere (⌘J is notes; ⌘⇧A is the browser's tab search)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented) return;
            if (!isMainAgentChord(e)) return;
            e.preventDefault();
            toggleMainAgent();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    return null;
}

/**
 * Rendered inside `.app-main-row` (display: contents, so it adds no box). It
 * watches the row's width — the space right of the sidebar — and publishes
 * whether the column fits; widths for the column and the notes dock sharing
 * the row come from dockLayout (mainAgentDock.ts).
 */
export function MainAgentDockSlot({ rootPath = '/' }: { rootPath?: string } = {}) {
    const isDesktop = useIsDesktop();
    const location = useLocation();
    const onPage = location.pathname === mainAgentPath(rootPath);
    const ref = useRef<HTMLDivElement | null>(null);
    const [rowWidth, setRowWidth] = useState(0);
    const open = useMainAgentStore((s) => s.dockOpen);
    const stored = useMainAgentStore((s) => s.dockWidth);
    const available = canDock(isDesktop, rowWidth);

    useLayoutEffect(() => {
        const row = ref.current?.parentElement;
        if (!row) return;
        const measure = () => setRowWidth(row.getBoundingClientRect().width);
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const ro = new ResizeObserver(measure);
        ro.observe(row);
        return () => ro.disconnect();
    }, []);
    useEffect(() => {
        if (useMainAgentStore.getState().dockAvailable !== available) useMainAgentStore.setState({ dockAvailable: available });
    }, [available]);
    useEffect(() => () => { useMainAgentStore.setState({ dockAvailable: false }); }, []);

    const show = open && available && !onPage;
    // the notes dock shares this row on wide screens (NotesDock: hidden on /notes, /session/:id, /terminal/:id)
    const notesOpen = useLocalSetting('notesPanelOpen');
    const notesStored = useLocalSetting('notesPanelWidth');
    const notesWide = useMediaQuery('(min-width: 1100px)');
    const notesInRow = notesOpen && notesWide && !location.pathname.startsWith('/notes') && !/^\/(session|terminal)\/[^/]+/.test(location.pathname);
    const notesWidth = notesInRow ? resolveNotesPanelWidth(notesStored, typeof window === 'undefined' ? 0 : window.innerWidth) : null;
    const layout = dockLayout(rowWidth, stored, notesWidth);
    const maxWidth = layout.notes.kind === 'fit' ? Math.max(DOCK_MIN, rowWidth - DETAIL_RESERVE - DOCK_HANDLE - NOTES_HANDLE - NOTES_MIN) : dockMaxWidth(rowWidth);
    const notesKey = layout.notes.kind === 'fit' ? `fit:${layout.notes.maxWidth}` : layout.notes.kind;
    // the notes dock gives way per dockLayout (mainAgent.css reads these)
    useLayoutEffect(() => {
        const row = ref.current?.parentElement;
        if (!row) return;
        delete row.dataset.maNotes;
        row.style.removeProperty('--ma-notes-max');
        if (!show) { delete row.dataset.maDock; return; }
        row.dataset.maDock = 'open';
        if (layout.notes.kind === 'yield') row.dataset.maNotes = 'yield';
        else if (layout.notes.kind === 'fit') row.style.setProperty('--ma-notes-max', `${layout.notes.maxWidth}px`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- notesKey stands for layout.notes
    }, [show, notesKey]);

    return (
        <div ref={ref} className="ma-dock-slot">
            {show && <Suspense fallback={null}><MainAgentDock width={layout.dock} maxWidth={maxWidth} notesYield={layout.notes.kind === 'yield'} /></Suspense>}
        </div>
    );
}

export function MainAgentEntry() {
    const { lang } = useTranslation();
    const copy = mainAgentCopy(lang);
    const state = useMainAgentState();
    const showing = useMainAgentStore(mainAgentDockShowing);
    const location = useLocation();
    const isDesktop = useIsDesktop();
    const waiting = useMainAgentWaiting();
    const dot = mainAgentDot(state);
    const statusText = { idle: copy.statusIdle, thinking: copy.statusThinking, offline: copy.statusOffline, attention: copy.statusAttention, none: copy.statusNone }[dot];
    const current = showing || location.pathname.endsWith(MAIN_AGENT_PATH);
    if (!isDesktop) return <MainAgentHomeBar copy={copy} lang={lang} state={state} dot={dot} statusText={statusText} waiting={waiting} />;
    return (
        <button type="button" className="sb-main-agent" data-main-agent-entry aria-expanded={current}
            title={`${copy.title} · ${MAIN_AGENT_CHORD_HINT}`} onClick={toggleMainAgent}>
            <Bot size={16} aria-hidden />
            <span className="sb-main-agent-name">{copy.title}</span>
            {waiting > 0
                ? <span className="sb-main-agent-waiting" data-main-agent-waiting>{copy.waiting(waiting)}</span>
                : state.kind !== 'loading' && dot !== 'idle' && <span className="sb-main-agent-status">{statusText}</span>}
            {state.kind === 'ready' && <StatusDot status={mainAgentStatusDot(dot)} pulse={dot === 'thinking'} title={statusText} />}
        </button>
    );
}

/**
 * B-991 (P2-1): the phone's home list opens with an ask bar — type, ↑ hands
 * the text to the main agent page (prefilled, not sent) — and one status line
 * under it: the main agent's state and 「N 件等你」. Tapping the line opens it.
 */
function MainAgentHomeBar({ copy, lang, state, dot, statusText, waiting }: {
    copy: ReturnType<typeof mainAgentCopy>;
    lang: string;
    state: ReturnType<typeof useMainAgentState>;
    dot: ReturnType<typeof mainAgentDot>;
    statusText: string;
    waiting: number;
}) {
    const [text, setText] = useState('');
    const ime = useImeGuard();
    const submit = () => {
        askOrOpenMainAgent(text, lang);
        setText('');
    };
    return (
        <div className="sb-ma-home" data-main-agent-entry>
            <form className="sb-ma-ask" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                <Bot size={16} aria-hidden className="sb-ma-ask-icon" />
                <input className="sb-ma-ask-input" type="text" enterKeyHint="send" value={text}
                    placeholder={copy.homeAsk} aria-label={copy.homeAsk}
                    onChange={(e) => setText(e.target.value)}
                    onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
                    onKeyDown={(e) => { if (e.key === 'Enter' && ime.isGuarded(e.nativeEvent)) e.preventDefault(); }} />
                <button type="submit" className="sb-ma-ask-send" aria-label={text.trim() ? copy.send : copy.homeOpen} title={text.trim() ? copy.send : copy.homeOpen}>
                    <ArrowUp size={18} aria-hidden />
                </button>
            </form>
            <button type="button" className="sb-ma-status" onClick={() => askOrOpenMainAgent('', lang)} aria-label={`${copy.homeOpen} · ${statusText}${waiting > 0 ? ` · ${copy.waiting(waiting)}` : ''}`}>
                {state.kind === 'ready' && <StatusDot status={mainAgentStatusDot(dot)} pulse={dot === 'thinking'} />}
                <span className="sb-ma-status-name">{copy.title}</span>
                {state.kind !== 'loading' && <span className="sb-ma-status-text">· {statusText}</span>}
                {waiting > 0 && <span className="sb-main-agent-waiting" data-main-agent-waiting>{copy.waiting(waiting)}</span>}
            </button>
        </div>
    );
}
