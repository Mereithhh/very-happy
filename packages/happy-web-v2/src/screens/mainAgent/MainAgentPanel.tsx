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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Bot, ExternalLink, MoreHorizontal, PanelRightClose, RotateCcw, SendHorizontal, Server, Settings } from 'lucide-react';
import { ActionDropdownMenu, Button, Spinner, StatusDot, type MenuItemDef } from '@/ui';
import { useIsDesktop } from '@/app/useMediaQuery';
import { quickQuestions, useMainAgentWaiting } from '@/assistant/mainAgentEntries';
import { Summary } from '@/ui/Summary';
import { Modal } from '@/modal';
import { useTranslation } from '@/i18n/useTranslation';
import { useImeGuard } from '@/utils/ime';
import { machineLabel } from '@/utils/machineUtils';
import { useSession, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { Markdown } from '@/screens/session/Markdown';
import { suggestionOptionLocalId } from '@slopus/happy-wire';
import { derivePendingPermission, deriveTranscript, type TranscriptEntry } from '@/assistant/assistantView';
import { NoopWakeFold, SystemPromptCard } from '@/screens/session/SystemPromptCard';
import { groupNoopWakes } from './systemTurns';
import { hasMainAgentGates, mainAgentDot, mainAgentStatusDot, MAIN_AGENT_OTHER_MACHINE_ERROR, type MainAgentState } from '@/assistant/mainAgent';
import { mainAgentCopy, type MainAgentCopy } from '@/assistant/mainAgentCopy';
import { useMainAgentActions } from '@/assistant/useMainAgent';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { mergeComposerDraft } from '@/assistant/askMainAgent';
import type { Machine } from '@/sync/storageTypes';
import { mainAgentToolView } from './toolCards/mainAgentToolView';
import { MainAgentToolCard } from './toolCards/MainAgentToolCard';
import { mainAgentToolCopy } from './toolCards/mainAgentToolCopy';
import { MAIN_AGENT_CHORD_HINT } from '@/screens/command/mainAgentPalette';
import { MainAgentVoiceButton } from './MainAgentVoiceButton';
import { mergeTranscript } from './mainAgentVoice';
import './mainAgent.css';

export function MainAgentPanel({ state, variant, onClose }: {
    state: MainAgentState;
    variant: 'dock' | 'page';
    onClose: () => void;
}) {
    const { lang } = useTranslation();
    const copy = mainAgentCopy(lang);
    const toolCopy = mainAgentToolCopy(lang);
    const navigate = useNavigate();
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
    // B-991 (P3-1): the phone page keeps the title whole — status as a dot, the machine and the actions in ⋯
    const isDesktop = useIsDesktop();
    const compact = variant === 'page' && !isDesktop;
    const menuItems: MenuItemDef[] = [
        ...(machine ? [{ key: 'machine', label: copy.headMachine(`${machineLabel(machine)} · ${statusText}`), icon: Server, disabled: true, onSelect: () => {} } satisfies MenuItemDef] : []),
        ...(session ? [{ key: 'new', label: copy.newConversation, icon: RotateCcw, disabled: actions.spawning, separatorBefore: !!machine, onSelect: () => { void onNewConversation(); } } satisfies MenuItemDef] : []),
        ...(session ? [{ key: 'open', label: copy.openSession, icon: ExternalLink, onSelect: () => { navigate(`/session/${session.id}`); } } satisfies MenuItemDef] : []),
        { key: 'settings', label: copy.openSettings, icon: Settings, separatorBefore: !!machine && !session, onSelect: () => { navigate('/settings/main-agent'); } },
    ];

    return (
        <section className="ma-panel" data-variant={variant} aria-label={copy.title}>
            <header className="ma-head">
                {variant === 'page' && (
                    <button type="button" className="ma-icon-btn" onClick={onClose} aria-label={copy.back} title={copy.back}><ArrowLeft size={18} /></button>
                )}
                <div className="ma-head-title">
                    <Bot size={16} aria-hidden />
                    <span className="ma-head-name">{copy.title}</span>
                    {state.kind !== 'loading' && compact && (
                        <span className="ma-head-status" data-compact role="img" aria-label={statusText}>
                            <StatusDot status={dotStatus} pulse={dot === 'thinking'} title={statusText} />
                        </span>
                    )}
                    {state.kind !== 'loading' && !compact && (
                        <span className="ma-head-status">
                            <StatusDot status={dotStatus} pulse={dot === 'thinking'} title={statusText} />
                            <span className="ma-head-status-text">{statusText}</span>
                            {machine && <span className="ma-head-machine mono">· {machineLabel(machine)}</span>}
                        </span>
                    )}
                </div>
                <div className="ma-head-actions">
                    {compact && (
                        <ActionDropdownMenu items={menuItems} sheetTitle={copy.title}>
                            <button type="button" className="ma-icon-btn" aria-label={copy.headMenu} title={copy.headMenu} data-main-agent-menu>
                                {actions.spawning ? <Spinner size={16} /> : <MoreHorizontal size={18} />}
                            </button>
                        </ActionDropdownMenu>
                    )}
                    {!compact && session && (
                        <button type="button" className="ma-icon-btn" onClick={() => void onNewConversation()} disabled={actions.spawning} aria-label={copy.newConversation} title={copy.newConversation}>
                            {actions.spawning ? <Spinner size={16} /> : <RotateCcw size={16} />}
                        </button>
                    )}
                    {!compact && session && (
                        <button type="button" className="ma-icon-btn" onClick={() => navigate(`/session/${session.id}`)} aria-label={copy.openSession} title={copy.openSession}><ExternalLink size={16} /></button>
                    )}
                    {!compact && <button type="button" className="ma-icon-btn" onClick={() => navigate('/settings/main-agent')} aria-label={copy.openSettings} title={copy.openSettings}><Settings size={16} /></button>}
                    {variant === 'dock' && (
                        <button type="button" className="ma-icon-btn" onClick={onClose} aria-label={toolCopy.dockCollapse} title={`${toolCopy.dockCollapse} · ${MAIN_AGENT_CHORD_HINT}`}><PanelRightClose size={17} /></button>
                    )}
                </div>
            </header>
            <MainAgentBody state={state} copy={copy} actions={actions} />
        </section>
    );
}

function MainAgentBody({ state, copy, actions }: { state: MainAgentState; copy: MainAgentCopy; actions: ReturnType<typeof useMainAgentActions> }) {
    const navigate = useNavigate();
    if (state.kind === 'loading') return <div className="ma-center"><Spinner size={20} /></div>;
    if (state.kind === 'ready') return <MainAgentConversation sessionId={state.session.id} gates={hasMainAgentGates(state.session)} offlineMachine={state.offline ? (state.machine ? machineLabel(state.machine) : copy.statusOffline) : null} copy={copy} />;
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
    const chosen = picked && candidates.some((m) => m.id === picked) ? picked : recommended?.id ?? null;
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
                    <Button variant="primary" loading={actions.spawning} disabled={!chosen} onClick={() => chosen && void actions.enable(chosen)}>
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
    const { messages, isLoaded } = useSessionMessages(sessionId);
    const transcript = useMemo(() => deriveTranscript(messages, { keepOptions: true, withTool: true }), [messages]);
    const pending = useMemo(() => derivePendingPermission(session?.agentState), [session?.agentState]);

    // B-923: the draft lives in the store, so hiding the column (⌘⇧E, a narrower window) or moving to the page keeps it
    const draft = useMainAgentStore((st) => st.composerDraft);
    const setDraft = useMainAgentStore((st) => st.setComposerDraft);
    const inputRef = useRef<HTMLTextAreaElement | null>(null);
    const logRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        const el = logRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [transcript.length, session?.thinking]);
    // keep the latest turn in view when the log shrinks (soft keyboard, drawer resize) — if it was at the bottom
    useEffect(() => {
        const el = logRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        let atBottom = true;
        const onScroll = () => { atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24; };
        const ro = new ResizeObserver(() => { if (atBottom) el.scrollTop = el.scrollHeight; });
        el.addEventListener('scroll', onScroll, { passive: true });
        ro.observe(el);
        return () => { ro.disconnect(); el.removeEventListener('scroll', onScroll); };
    }, []);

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
        else setDraft(mergeComposerDraft(useMainAgentStore.getState().composerDraft, d.text));
        inputRef.current?.focus();
    }, [send, pendingDraft, setDraft]);
    const waiting = useMainAgentWaiting();

    // B-993: a transcript joins the draft; the owner edits and sends it
    const onTranscript = useCallback((text: string) => {
        setDraft(mergeTranscript(useMainAgentStore.getState().composerDraft, text));
        // touch: leave the soft keyboard closed — the send button is right there
        if (!window.matchMedia?.('(pointer: coarse)').matches) inputRef.current?.focus();
    }, [setDraft]);

    const submit = () => {
        if (!draft.trim()) return;
        send(draft);
        setDraft('');
    };

    // B-987: system prompts render as cards; a wake-up the agent only acknowledged folds into one line
    const rows = useMemo(() => groupNoopWakes(transcript, { live: !!session?.thinking }), [transcript, session?.thinking]);
    const renderEntry = (e: TranscriptEntry) => {
        if (e.role === 'thinking') return null;
        if (e.role === 'tool') {
            // B-923: main agent tools render as semantic cards; anything else keeps the generic row
            const card = e.tool ? mainAgentToolView(e.tool) : null;
            if (card) return <MainAgentToolCard key={e.id} view={card} mainAgentSessionId={sessionId} />;
            return e.detail ? (
                <details key={e.id} className="ma-tool">
                    <Summary className="ma-tool-summary"><span className="mono">{e.toolName}</span>{e.toolState && e.toolState !== 'completed' && <span className="ma-tool-state">· {e.toolState}</span>}</Summary>
                    <pre className="ma-tool-body mono">{e.detail}</pre>
                </details>
            ) : (
                <div key={e.id} className="ma-tool"><span className="mono">{e.toolName}</span></div>
            );
        }
        if (e.role === 'user') return e.system
            ? <div key={e.id} className="ma-system"><SystemPromptCard prompt={e.system} createdAt={e.createdAt} /></div>
            : <div key={e.id} className="ma-msg" data-role="user">{e.text}</div>;
        return <div key={e.id} className="ma-msg" data-role="assistant"><Markdown text={e.text} onOption={sendOption} /></div>;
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
            <div className="ma-log" role="log" aria-live="polite" ref={logRef}>
                {!isLoaded && <div className="ma-center"><Spinner size={18} /></div>}
                {isLoaded && transcript.length === 0 && (
                    <div className="ma-empty-state">
                        <p className="ma-empty">{copy.empty}</p>
                        {/* B-991 (P2-3): one tap asks; the first names how many wait on you */}
                        <div className="ma-quick" data-main-agent-quick>
                            {quickQuestions(copy, waiting).map((q) => (
                                <button key={q.key} type="button" className="ma-quick-btn" data-quick={q.key} onClick={() => send(q.text)}>{q.label}</button>
                            ))}
                        </div>
                    </div>
                )}
                {rows.map((row) => row.type === 'noop-wakes'
                    ? <NoopWakeFold key={row.key} wakes={row.wakes.map((w) => ({ id: w.wake.id, count: w.count, createdAt: w.wake.createdAt, body: [w.wake, ...w.turn].map(renderEntry) }))} />
                    : renderEntry(row.entry))}
                {session?.thinking && <div className="ma-thinking" aria-label={copy.statusThinking}><Spinner size={14} /> {copy.statusThinking}</div>}
            </div>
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
