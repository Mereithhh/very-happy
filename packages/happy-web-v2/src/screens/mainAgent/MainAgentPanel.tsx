import { MainEngineFields } from './MainEngineFields';
import { launchOnMachine, mainLaunchProblem, type MainAgentLaunch } from '@/assistant/mainAgentLaunch';
import { useSetting as useLaunchSetting } from '@/sync/storage';
/**
 * MainAgentPanel — the text view of THE main agent (B-916a), shared by the
 * desktop column (B-923) and the phone's /main-agent page. B-993: the composer has
 * hold-to-talk (MainAgentVoiceButton) — the transcript fills the draft, never sends;
 * /assistant now redirects here.
 *
 * States come from resolveMainAgent: enable (pick a machine; recommended =
 * likely always-on), upgrade (old CLI: hint, never spawn), starting (account
 * already points at a machine whose session is gone: re-spawn there once),
 * ready (transcript + composer; offline machine → message queues).
 */

import { flushPendingDrafts, registerDraftFlush } from '@/app/draftFlush';
import { lazy, Suspense, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useResolvedPath } from 'react-router-dom';
import { ArrowLeft, Bot, ExternalLink, Maximize2, MoreHorizontal, PanelRightClose, RotateCcw, SendHorizontal, Server, Settings } from 'lucide-react';
import { ActionDropdownMenu, Button, Spinner, StatusDot, type MenuItemDef } from '@/ui';
import { quickQuestions, useMainAgentWaiting } from '@/assistant/mainAgentEntries';
import { Modal } from '@/modal';
import { useTranslation } from '@/i18n/useTranslation';
import { useImeGuard } from '@/utils/ime';
import { machineLabel } from '@/utils/machineUtils';
import { storage, useSession, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { PermissionCard } from '@/screens/session/PermissionCard';
import { suggestionOptionLocalId } from '@slopus/happy-wire';
import { derivePendingPermission, deriveTranscript } from '@/assistant/assistantView';
import { sessionTurnFailure } from '@/sync/turnFailure';
import { MainAgentLog } from './MainAgentLog';
import { hasMainAgentGates, mainAgentDot, mainAgentStatusDot, MAIN_AGENT_OTHER_MACHINE_ERROR, type MainAgentState } from '@/assistant/mainAgent';
import { mainAgentCopy, type MainAgentCopy } from '@/assistant/mainAgentCopy';
import { useMainAgentActions } from '@/assistant/useMainAgent';
import { deliverQuickAsk, updateQuickAsk, useMainAgentStore } from '@/assistant/mainAgentStore';
import { restoreToComposer, useHasComposer } from '../session/composerRestore';
import { requestDraftSend, useCanRequestDraftSend } from '../session/draftSendRequest';
import { mergeComposerDraft } from '@/assistant/askMainAgent';
import type { Machine } from '@/sync/storageTypes';
import { mainAgentToolCopy } from './toolCards/mainAgentToolCopy';
import { MAIN_AGENT_CHORD_HINT } from '@/screens/command/mainAgentPalette';
import { MainAgentVoiceButton } from './MainAgentVoiceButton';
import { mergeTranscript } from './mainAgentVoice';
import { mainAgentPath } from './mainAgentNavigation';
import './mainAgent.css';

const SessionDetailScreen = lazy(() =>
    import('@/screens/session/SessionDetailScreen').then((m) => ({ default: m.SessionDetailScreen })),
);

export function MainAgentPanel({ state, variant, onClose, headerAction, rootPath, showBack = true, fullSession = false }: {
    state: MainAgentState;
    variant: 'dock' | 'page';
    onClose: () => void;
    headerAction?: ReactNode;
    rootPath?: string;
    showBack?: boolean;
    /** B-1046: Render standard full-featured SessionDetailScreen (ChatList + AgentInput + PermissionCard) for the main /main-agent route. */
    fullSession?: boolean;
}) {
    const { lang } = useTranslation();
    const copy = mainAgentCopy(lang);
    const toolCopy = mainAgentToolCopy(lang);
    const navigate = useNavigate();
    const routeRoot = useResolvedPath('.').pathname;
    const appRoot = rootPath ?? routeRoot;
    const actions = useMainAgentActions();
    const dot = mainAgentDot(state);
    const session = state.kind === 'ready' ? state.session : null;
    const machine = state.kind === 'ready' ? state.machine : state.kind === 'upgrade' || state.kind === 'starting' ? state.machine : null;

    // starting: the account points at a machine without a live session → re-spawn there ONCE
    const startedRef = useRef<string | null>(null);
    useEffect(() => {
        if (state.kind !== 'starting' || actions.spawning || actions.spawnError) return;
        if (startedRef.current === state.machine.id) return;
        startedRef.current = state.machine.id;
        void actions.enable(state.machine.id);
    }, [state, actions]);

    const onNewConversation = useCallback(async () => {
        if (!session || !machine) return;
        if (!(await Modal.confirm(copy.newConversationConfirm))) return;
        await actions.replace(machine.id, session.id);
    }, [session, machine, actions, copy]);

    const statusText = { idle: copy.statusIdle, thinking: copy.statusThinking, offline: copy.statusOffline, attention: copy.statusAttention, none: copy.statusNone }[dot];
    const dotStatus = mainAgentStatusDot(dot);
    const menuItems: MenuItemDef[] = [
        ...(machine ? [{ key: 'machine', label: copy.headMachine(`${machineLabel(machine)} · ${statusText}`), icon: Server, disabled: true, onSelect: () => {} } satisfies MenuItemDef] : []),
        ...(session ? [{ key: 'new', label: copy.newConversation, icon: RotateCcw, disabled: actions.spawning, separatorBefore: !!machine, onSelect: () => { void onNewConversation(); } } satisfies MenuItemDef] : []),
        ...(session ? [{ key: 'open', label: copy.openSession, icon: ExternalLink, onSelect: () => { flushPendingDrafts(); navigate(`${appRoot.replace(/\/$/, '')}/session/${session.id}`); } } satisfies MenuItemDef] : []),
        { key: 'settings', label: copy.openSettings, icon: Settings, separatorBefore: !!machine && !session, onSelect: () => { navigate('/settings/main-agent'); } },
    ];

    return (
        <section className="ma-panel" data-variant={variant} aria-label={copy.title}>
            <header className="ma-head">
                {variant === 'page' && showBack && (
                    <button type="button" className="ma-icon-btn" onClick={onClose} aria-label={copy.back} title={copy.back}><ArrowLeft size={18} /></button>
                )}
                <div className="ma-head-title">
                    <Bot size={16} aria-hidden />
                    <span className="ma-head-name">{copy.title}</span>
                    {state.kind !== 'loading' && (
                        <span className="ma-head-status" role="img" aria-label={statusText}>
                            <StatusDot status={dotStatus} pulse={dot === 'thinking'} title={statusText} />
                        </span>
                    )}
                </div>
                <div className="ma-head-actions">
                    {headerAction}
                    {variant === 'dock' && (
                        <Link className="ma-icon-btn ma-fullscreen" onClick={flushPendingDrafts} to={mainAgentPath(appRoot)}>
                            <Maximize2 size={14} aria-hidden />
                            <span>{copy.fullscreen}</span>
                        </Link>
                    )}
                    <ActionDropdownMenu items={menuItems} sheetTitle={copy.title}>
                        <button type="button" className="ma-icon-btn" aria-label={copy.headMenu} title={copy.headMenu} data-main-agent-menu>
                            {actions.spawning ? <Spinner size={16} /> : <MoreHorizontal size={18} />}
                        </button>
                    </ActionDropdownMenu>
                    {variant === 'dock' && (
                        <button type="button" className="ma-icon-btn" onClick={onClose} aria-label={toolCopy.dockCollapse} title={`${toolCopy.dockCollapse} · ${MAIN_AGENT_CHORD_HINT}`}><PanelRightClose size={17} /></button>
                    )}
                </div>
            </header>
            <MainAgentBody state={state} fullSession={fullSession} copy={copy} actions={actions} />
        </section>
    );
}

function MainAgentFullSession({
    sessionId,
    gates,
    offlineMachine,
    copy,
}: {
    sessionId: string;
    gates: boolean;
    offlineMachine: string | null;
    copy: MainAgentCopy;
}) {
    const pendingDraft = useMainAgentStore((st) => st.pendingDraft);
    const { lang } = useTranslation();
    const ask = useMainAgentStore((st) => st.quickAsk);
    const mounted = useHasComposer(sessionId);
    const sendReady = useCanRequestDraftSend(sessionId);
    useEffect(() => {
        if (!ask || ask.status !== 'opening') return;
        if (offlineMachine || sessionId !== ask.sessionId) {
            updateQuickAsk(ask, 'held');
        } else if (sendReady && mounted) {
            void deliverQuickAsk(ask, (id, text) => requestDraftSend(id, text, 'quick'));
        }
    }, [ask, offlineMachine, sessionId, sendReady, mounted]);
    useEffect(() => {
        if (!pendingDraft || !mounted || (pendingDraft.send && !sendReady)) return;
        // Claim only after the lazy composer registers. An old effect must
        // neither steal a newer request nor replay it under StrictMode.
        const store = useMainAgentStore.getState();
        if (store.pendingDraft !== pendingDraft) return;
        const d = store.takePendingDraft();
        if (!d) return;
        const restore = () => {
            if (restoreToComposer(sessionId, d.text, 'append')) return;
            const current = storage.getState().sessions[sessionId]?.draft ?? '';
            storage.getState().updateSessionDraft(sessionId, mergeComposerDraft(current, d.text));
        };
        if (!d.send || offlineMachine || d.text.trimStart().startsWith('/')) {
            restore();
            return;
        }
        void requestDraftSend(sessionId, d.text, 'quick').then((accepted) => {
            if (!accepted) restore();
        });
    }, [sessionId, pendingDraft, mounted, sendReady, offlineMachine]);

    return (
        <>
            {ask?.status === 'held' && <div className="ma-banner ma-unsent" role="status">
                <span>{lang.startsWith('zh') ? '尚未发送' : 'Unsent'} · {ask.text}</span>
                <Button size="sm" disabled={!!offlineMachine || sessionId !== ask.sessionId || !sendReady} onClick={() => updateQuickAsk(ask, 'opening')}>{copy.retry}</Button>
                <Button size="sm" variant="ghost" onClick={() => updateQuickAsk(ask, null)}>{copy.close}</Button>
            </div>}
            {offlineMachine && <div className="ma-banner"  role="status">{copy.offlineBanner(offlineMachine)}</div>}
            {!gates && <div className="ma-banner" role="status" data-gates="missing">{copy.gatesMissing}</div>}
            <div className="ma-full-session-host" style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <Suspense fallback={<div className="ma-center"><Spinner size={20} /></div>}>
                    <SessionDetailScreen key={sessionId} sessionIdOverride={sessionId} embedded hideHeader />
                </Suspense>
            </div>
        </>
    );
}

function MainAgentBody({ state, fullSession, copy, actions }: { state: MainAgentState; fullSession: boolean; copy: MainAgentCopy; actions: ReturnType<typeof useMainAgentActions> }) {
    const navigate = useNavigate();
    if (state.kind === 'loading') return <div className="ma-center"><Spinner size={20} /></div>;
    if (state.kind === 'ready') {
        const offlineMachine = state.offline ? (state.machine ? machineLabel(state.machine) : copy.statusOffline) : null;
        // B-1046: On the full-page Main Agent view (/main-agent), render the exact same full-featured
        // SessionDetailScreen (ChatList + PermissionCard + AgentInput) as every normal session.
        if (fullSession) {
            return <MainAgentFullSession key={state.session.id} sessionId={state.session.id} gates={hasMainAgentGates(state.session)} offlineMachine={offlineMachine} copy={copy} />;
        }
        return <MainAgentConversation key={state.session.id} sessionId={state.session.id} gates={hasMainAgentGates(state.session)} offlineMachine={offlineMachine} copy={copy} />;
    }
    if (state.kind === 'upgrade') {
        return (
            <div className="ma-gate" role="status">
                <h2 className="ma-gate-title">{copy.upgradeTitle}</h2>
                <p className="ma-gate-body">{copy.upgradeBody(machineLabel(state.machine), state.version ?? copy.unknownVersion)}</p>
                <Button variant="secondary" onClick={() => navigate(`/machine/${state.machine.id}`)}>{copy.upgradeOpenMachine}</Button>
            </div>
        );
    }
    if (state.kind === 'starting') {
        return (
            <div className="ma-gate" role="status">
                {actions.spawnError ? (
                    <>
                        <h2 className="ma-gate-title">{copy.startFailed}</h2>
                        <SpawnError error={actions.spawnError} copy={copy} />
                        <Button variant="primary" loading={actions.spawning} onClick={() => void actions.enable(state.machine.id)}>{copy.retry}</Button>
                    </>
                ) : (
                    <p className="ma-gate-body"><Spinner size={16} /> {copy.starting(machineLabel(state.machine))}</p>
                )}
            </div>
        );
    }
    return <MainAgentEnable candidates={state.candidates} recommended={state.recommended} copy={copy} actions={actions} />;
}

function SpawnError({ error, copy }: { error: string; copy: MainAgentCopy }) {
    const navigate = useNavigate();
    if (error !== MAIN_AGENT_OTHER_MACHINE_ERROR) return <p className="ma-gate-body tg-error">{error}</p>;
    return (
        <p className="ma-gate-body tg-error">
            {copy.otherMachine}
            <button type="button" className="ma-link-btn" onClick={() => navigate('/settings/main-agent')}>{copy.openSettings}</button>
        </p>
    );
}

function MainAgentEnable({ candidates, recommended, copy, actions }: { candidates: Machine[]; recommended: Machine | null; copy: MainAgentCopy; actions: ReturnType<typeof useMainAgentActions> }) {
    const navigate = useNavigate();
    const [picked, setPicked] = useState<string | null>(recommended?.id ?? null);
    // B-990: a hand-over waits here until the main agent runs, then fills the composer
    const heldDraft = useMainAgentStore((st) => !!st.pendingDraft && !st.pendingDraft.send);
    const saved = useLaunchSetting('mainAgentLaunch');
    const [choice, setChoice] = useState<(MainAgentLaunch & { machineId: string }) | null>(null);
    const chosen = picked && candidates.some((m) => m.id === picked) ? picked : recommended?.id ?? null;
    const target = candidates.find(m => m.id === chosen);
    const launch = launchOnMachine(chosen ?? '', choice ?? saved);
    return (
        <div className="ma-gate">
            <h2 className="ma-gate-title">{copy.enableTitle}</h2>
            <p className="ma-gate-body">{copy.enableBody}</p>
            {heldDraft && <p className="ma-gate-body ma-gate-held" role="status" data-testid="main-agent-held-draft">{copy.heldDraft}</p>}
            {candidates.length === 0 ? (
                <>
                    <p className="ma-gate-body">{copy.noMachine}</p>
                    <Button variant="secondary" onClick={() => navigate('/machine/connect')}>{copy.connectMachine}</Button>
                </>
            ) : (
                <>
                    <div className="ma-machine-list" role="radiogroup" aria-label={copy.enableMachine}>
                        {candidates.map((m) => (
                            <button key={m.id} type="button" role="radio" aria-checked={chosen === m.id} className="ma-machine-row" onClick={() => setPicked(m.id)}>
                                <span className="ma-machine-radio" aria-hidden />
                                <span className="ma-machine-name">{machineLabel(m)}</span>
                                <span className="ma-machine-meta mono">{m.metadata?.platform ?? ''}</span>
                                {recommended?.id === m.id && <span className="ma-machine-badge">{copy.recommended}</span>}
                            </button>
                        ))}
                    </div>
                    {actions.spawnError && <SpawnError error={actions.spawnError} copy={copy} />}
                    {target && <MainEngineFields machine={target} value={launch} change={next => setChoice({ ...next, machineId: target.id })} />}
                    <Button variant="primary" loading={actions.spawning} disabled={!target || !!mainLaunchProblem(target, launch, false)} onClick={() => chosen && void actions.enable(chosen, { launch })}>
                        {copy.enable}
                    </Button>
                </>
            )}
        </div>
    );
}

function MainAgentConversation({ sessionId, gates, offlineMachine, copy }: { sessionId: string; gates: boolean; offlineMachine: string | null; copy: MainAgentCopy }) {
    const navigate = useNavigate();
    const ime = useImeGuard();
    useEffect(() => { sync.onSessionEnter(sessionId); }, [sessionId]);
    const session = useSession(sessionId);
    const { messages, isLoaded, hasMoreOlder, isLoadingOlder } = useSessionMessages(sessionId);
    const transcript = useMemo(() => deriveTranscript(messages, { keepOptions: true, focus: true }), [messages]);
    const latestFailure = useMemo(() => sessionTurnFailure(session), [session]);
    const pending = useMemo(() => derivePendingPermission(session?.agentState), [session?.agentState]);

    // The dock and the full session share the same session draft. A local
    // buffer avoids rebuilding the entire session list on each keystroke.
    const [draft, renderDraft] = useState(session?.draft ?? '');
    const draftRef = useRef(draft);
    const dirty = useRef(false);
    const setDraft = useCallback((value: string) => {
        dirty.current = true;
        draftRef.current = value;
        renderDraft(value);
    }, []);
    const flush = useCallback(() => {
        if (!dirty.current) return;
        dirty.current = false;
        storage.getState().updateSessionDraft(sessionId, draftRef.current || null);
    }, [sessionId]);
    useLayoutEffect(() => {
        if (dirty.current) return;
        draftRef.current = session?.draft ?? '';
        renderDraft(draftRef.current);
    }, [session?.draft]);
    useLayoutEffect(() => {
        const unregister = registerDraftFlush(flush);
        // Browser refresh skips React cleanup. Only a dirty dock may write on
        // page exit, so an idle tab can't replace a newer draft from elsewhere.
        const onVisibility = () => { if (document.hidden) flush(); };
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', flush);
        return () => {
            unregister();
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', flush);
            flush();
        };
    }, [flush]);
    useEffect(() => {
        if (!dirty.current) return;
        const timer = window.setTimeout(flush, 400);
        return () => window.clearTimeout(timer);
    }, [draft, flush]);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);

    const send = useCallback((text: string) => {
        const v = text.trim();
        if (!v) return;
        void sync.sendMessage(sessionId, v);
    }, [sessionId]);
    // B-924d (QA-T P1-2): a suggestion chip is the main agent's text, not the owner's words: own localId prefix
    // (the CLI turn origin reads it as board_choice — nothing unlocked).
    const sendOption = useCallback((option: string) => {
        const v = option.trim();
        if (!v) return;
        void sync.sendMessage(sessionId, v, { localId: suggestionOptionLocalId() });
    }, [sessionId]);

    // ⌘K / B-990 hand-over: a pending draft is sent (send: true) or put in the composer below any unsent text.
    // Subscribed, so a hand-over while the column is already open lands too.
    const pendingDraft = useMainAgentStore((st) => st.pendingDraft);
    useEffect(() => {
        if (!pendingDraft) return;
        const d = useMainAgentStore.getState().takePendingDraft();
        if (!d) return;
        if (d.send) send(d.text);
        else setDraft(mergeComposerDraft(draftRef.current, d.text));
        inputRef.current?.focus();
    }, [send, pendingDraft, setDraft]);
    const waiting = useMainAgentWaiting();

    // B-993: a transcript joins the draft; the owner edits and sends it
    const onTranscript = useCallback((text: string) => {
        setDraft(mergeTranscript(draftRef.current, text));
        // touch: leave the soft keyboard closed — the send button is right there
        if (!window.matchMedia?.('(pointer: coarse)').matches) inputRef.current?.focus();
    }, [setDraft]);

    const submit = () => {
        if (!draft.trim()) return;
        send(draft);
        setDraft('');
        flush();
    };

    return (
        <>
            {offlineMachine && <div className="ma-banner" role="status">{copy.offlineBanner(offlineMachine)}</div>}
            {!gates && <div className="ma-banner" role="status" data-gates="missing">{copy.gatesMissing}</div>}
            {pending && (
                <div className="ma-banner ma-banner--warn" role="status">
                    <span>{copy.permissionBanner}</span>
                    <button type="button" className="ma-link-btn" onClick={() => navigate(`/session/${sessionId}`)}>{copy.permissionOpen}</button>
                </div>
            )}
            <MainAgentLog
                sessionId={sessionId}
                transcript={transcript}
                live={!!session?.thinking}
                latestFailure={latestFailure}
                isLoaded={isLoaded}
                hasMoreOlder={hasMoreOlder}
                isLoadingOlder={isLoadingOlder}
                copy={copy}
                onOption={sendOption}
                empty={(
                    <div className="ma-empty-state">
                        <p className="ma-empty">{copy.empty}</p>
                        <div className="ma-quick" data-main-agent-quick>
                            {quickQuestions(copy, waiting).map((q) => (
                                <button key={q.key} type="button" className="ma-quick-btn" data-quick={q.key} onClick={() => send(q.text)}>{q.label}</button>
                            ))}
                        </div>
                    </div>
                )}
            />
            {pending && <PermissionCard key={`ma-permission:${sessionId}`} sessionId={sessionId} />}
            <form className="ma-composer" onSubmit={(ev) => { ev.preventDefault(); submit(); }}>
                <textarea
                    ref={inputRef}
                    className="ma-input"
                    rows={1}
                    value={draft}
                    placeholder={copy.placeholder}
                    aria-label={copy.placeholder}
                    onChange={(ev) => setDraft(ev.target.value)}
                    onCompositionStart={ime.onCompositionStart}
                    onCompositionEnd={ime.onCompositionEnd}
                    onKeyDown={(ev) => {
                        if (ev.key !== 'Enter' || ev.shiftKey || ime.isGuarded(ev.nativeEvent)) return;
                        // touch keyboards: Enter is a newline, the send button sends
                        if (window.matchMedia?.('(pointer: coarse)').matches) return;
                        ev.preventDefault();
                        submit();
                    }}
                />
                <MainAgentVoiceButton onTranscript={onTranscript} />
                <button type="submit" className="ma-send-btn" disabled={!draft.trim()} aria-label={copy.send} title={copy.send}><SendHorizontal size={18} /></button>
            </form>
        </>
    );
}
