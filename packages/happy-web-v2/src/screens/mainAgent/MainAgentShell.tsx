/**
 * Main agent (B-916a, B-923) shell pieces:
 *  - MainAgentHost: mounted once in AppLayout. Keeps the KV pointer fresh,
 *    opens the full-screen page or temporary dock, and owns ⌘⇧E.
 *  - MainAgentDockSlot: the column's place at the right end of the shell's
 *    main row (AppShell `aside`). Measures the row to decide whether the
 *    column fits (mainAgentDock.ts rules) and renders it lazily.
 *  - MainAgentPage: the /main-agent route (MainAgentViews).
 *  - MainAgentEntry: the sidebar row below 新建会话; B-991:
 *    「N 件等你」 on it, and on phones the home list's ask bar + status line.
 */

import { type ReactNode, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useResolvedPath } from 'react-router-dom';
import { ArrowRight, ArrowUp, Bot, Inbox } from 'lucide-react';
import { StatusDot } from '@/ui';
import { useIsDesktop, useMediaQuery } from '@/app/useMediaQuery';
import { useTranslation } from '@/i18n/useTranslation';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { openMainAgent, startQuickAsk, updateQuickAsk, useMainAgentStore } from '@/assistant/mainAgentStore';
import { useMainAgentPointerSync, useMainAgentState } from '@/assistant/useMainAgent';
import { mainAgentDot, mainAgentStatusDot } from '@/assistant/mainAgent';
import { isMainAgentChord } from '@/screens/command/mainAgentPalette';
import { canDock, DETAIL_RESERVE, DOCK_HANDLE, DOCK_MIN, dockLayout, dockMaxWidth, NOTES_HANDLE, NOTES_MIN } from './mainAgentDock';
import { storage, useLocalSetting, useSetting } from '@/sync/storage';
import { askOrOpenMainAgent, shouldStartOnMainAgent, useMainAgentWaiting } from '@/assistant/mainAgentEntries';
import { useImeGuard } from '@/utils/ime';
import { resolveNotesPanelWidth } from '@/screens/notes/notesPanelWidth';
import { useAppBack } from '@/app/appBack';
import { mainAgentPath, mainAgentRoute, MAIN_AGENT_INBOX_SEARCH, resolveMainAgentOpen } from './mainAgentNavigation';
import './mainAgent.css';
import './mainAgentEntry.css';

const MainAgentDock = lazy(() => import('./MainAgentViews').then((m) => ({ default: m.MainAgentDock })));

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
    const mainAgent = useMainAgentState();
    const pointedSessionId = useMainAgentStore((s) => s.pointer?.sessionId);
    const sessionId = mainAgent.kind === 'ready' ? mainAgent.session.id : pointedSessionId;
    const route = mainAgentRoute(location.pathname, rootPath, sessionId);
    const { goBack } = useAppBack();
    const handled = useRef(openRequest);
    const dockRoute = useRef(location.pathname);
    const lastRoute = useRef(route);
    useLayoutEffect(() => {
        const ask = useMainAgentStore.getState().quickAsk;
        if (lastRoute.current === 'page' && route !== 'page' && ask?.status === 'opening') updateQuickAsk(ask, 'held');
        lastRoute.current = route;
    }, [route]);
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

    useEffect(() => {
        if (openRequest === handled.current) return;
        handled.current = openRequest;
        const st = useMainAgentStore.getState();
        const action = resolveMainAgentOpen(st.openTarget, route, st.dockAvailable, st.dockOpen);
        if (action === 'open-dock') st.setDockOpen(true);
        if (action === 'page' || action === 'waiting') {
            st.setDockOpen(false);
            if (action === 'waiting') {
                if (route !== 'page' || location.search !== MAIN_AGENT_INBOX_SEARCH) {
                    navigate({ pathname: pagePath, search: MAIN_AGENT_INBOX_SEARCH }, { replace: route === 'page' });
                }
            } else navigate(pagePath);
        }
    }, [openRequest, route, location.search, navigate, pagePath]);

    // Toggle the dock on ordinary sessions, open the page from its own session, or go back from the page.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || !isMainAgentChord(e)) return;
            e.preventDefault();
            const st = useMainAgentStore.getState();
            const action = resolveMainAgentOpen('shortcut', route, st.dockAvailable, st.dockOpen);
            if (action === 'back') goBack();
            else if (action === 'open-dock') openMainAgent(undefined, 'temporary');
            else if (action === 'close-dock') st.setDockOpen(false);
            else if (action === 'page') openMainAgent();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [route, goBack]);
    useLayoutEffect(() => {
        if (dockRoute.current === location.pathname && route !== 'page' && route !== 'own-session') return;
        dockRoute.current = location.pathname;
        const st = useMainAgentStore.getState();
        if (st.dockOpen) st.setDockOpen(false);
    }, [location.pathname, route]);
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
    const onPage = mainAgentRoute(location.pathname, rootPath) === 'page';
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
    useLayoutEffect(() => {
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

export function MainAgentEntry({ children }: { children?: ReactNode }) {
    const { lang } = useTranslation();
    const copy = mainAgentCopy(lang);
    const state = useMainAgentState();
    const isDesktop = useIsDesktop();
    const { pathname } = useLocation();
    const rootPath = useResolvedPath('.').pathname;
    const onPage = mainAgentRoute(pathname, rootPath) === 'page';
    const waiting = useMainAgentWaiting();
    const dot = mainAgentDot(state);
    const statusText = { idle: copy.statusIdle, thinking: copy.statusThinking, offline: copy.statusOffline, attention: copy.statusAttention, none: copy.statusNone }[dot];
    if (!isDesktop) return <MainAgentHomeBar shortcuts={children} copy={copy} lang={lang} state={state} dot={dot} statusText={statusText} waiting={waiting} />;
    return (
        <div className="sb-main-agent-row" data-main-agent-entry>
            <button type="button" className="sb-main-agent" aria-current={onPage ? 'page' : undefined} title={copy.paletteOpen} onClick={() => openMainAgent()}>
                <Bot size={16} aria-hidden />
                <span className="sb-main-agent-name">{copy.title}</span>
                {waiting === 0 && state.kind !== 'loading' && dot !== 'idle' &&
                    <span className="sb-main-agent-status">{statusText}</span>}
                {state.kind === 'ready' && <StatusDot status={mainAgentStatusDot(dot)} pulse={dot === 'thinking'} title={statusText} />}
            </button>
            {waiting > 0 && <WaitingEntry waiting={waiting} label={copy.waiting(waiting)} />}
        </div>
    );
}

function WaitingEntry({ label, waiting }: { label: string; waiting: number }) {
    const { lang } = useTranslation();
    return (
        <button type="button" className="sb-ma-waiting-entry" aria-label={label} data-main-agent-waiting onClick={() => openMainAgent(undefined, 'waiting')}>
            <Inbox size={16} aria-hidden /><span>{lang.startsWith('zh') ? '等我处理' : 'Inbox'}</span>
            <span className="sb-main-agent-waiting">{waiting}</span>
        </button>
    );
}

/**
 * B-991 (P2-1): the phone's home list opens with an ask bar — type, ↑ hands
 * the text to the active main agent — and one status line
 * under it: the main agent's state and 「N 件等你」. Tapping the line opens it.
 */
function MainAgentHomeBar({ shortcuts, copy, lang, state, dot, statusText, waiting }: {
    shortcuts?: ReactNode;
    copy: ReturnType<typeof mainAgentCopy>;
    lang: string;
    state: ReturnType<typeof useMainAgentState>;
    dot: ReturnType<typeof mainAgentDot>;
    statusText: string;
    waiting: number;
}) {
    const [text, setText] = useState('');
    const ask = useMainAgentStore((s) => s.quickAsk);
    const { pathname } = useLocation();
    const pageVisible = mainAgentRoute(pathname, useResolvedPath('.').pathname) === 'page';
    useEffect(() => {
        if (pageVisible || ask?.status !== 'held' || text) return;
        setText(ask.text);
        updateQuickAsk(ask, null);
    }, [ask, text, pageVisible]);
    const ime = useImeGuard();
    const value = text.trim();
    const direct = !!value && !value.startsWith('/') && state.kind === 'ready' && !state.offline;
    const submitLabel = direct ? copy.send : value ? copy.editAsk : copy.homeOpen;
    const submit = () => {
        if (direct && state.kind === 'ready') {
            if (!startQuickAsk(state.session.id, value)) return;
        } else {
            askOrOpenMainAgent(text, lang, [], 'page');
        }
        setText('');
    };
    return (
        <div className="sb-ma-home" data-main-agent-entry>
            <form className="sb-ma-ask" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                <button type="button" className="sb-ma-status" onClick={() => openMainAgent()} aria-label={copy.homeOpen + ' · ' + statusText}>
                    <Bot size={17} aria-hidden className="sb-ma-ask-icon" />
                    {state.kind === 'ready' && dot !== 'idle' && <StatusDot status={mainAgentStatusDot(dot)} pulse={dot === 'thinking'} title={statusText} />}
                </button>
                <input className="sb-ma-ask-input" type="text" enterKeyHint={direct ? 'send' : 'go'} value={text}
                    placeholder={copy.homeAsk} aria-label={copy.homeAsk}
                    onChange={(e) => setText(e.target.value)}
                    onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
                    onKeyDown={(e) => { if (e.key === 'Enter' && ime.isGuarded(e.nativeEvent)) e.preventDefault(); }} />
                <button type="submit" className="sb-ma-ask-send" disabled={!!ask && !!text.trim()} aria-label={submitLabel} title={submitLabel}>
                    {direct ? <ArrowUp size={18} aria-hidden /> : <ArrowRight size={18} aria-hidden />}
                </button>
            </form>
            <div className="sb-ma-status-row">
                {waiting > 0 && <WaitingEntry waiting={waiting} label={copy.waiting(waiting)} />}
                {shortcuts}
            </div>
        </div>
    );
}
