import { launchIssue } from '@/utils/agentAvailability';
import { ProjectSuggestionBanner } from '@/screens/projects/ProjectSuggestionBanner';
import { SessionPreviews } from './SessionPreviews';
import { SubagentDock } from './SubagentDock';
import { PermissionCard } from './PermissionCard';
import { ForkOrigin } from './ForkOrigin';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { useSession, useSetting, useLocalSetting, useIsDataReady, storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { useKeyboardViewportPin } from '@/app/useKeyboardViewportPin';
import { useMediaQuery } from '@/app/useMediaQuery';
import { boardFoldAction } from './board/boardFold';
import { useFilesPanelWidth } from '@/screens/files/useFilesPanelWidth';
import { useTranslation } from '@/i18n/useTranslation';
import { ChangelogHintSlot } from '@/app/ChangelogHintSlot';
import { EmptyState, Button, OrbitLoader, toast } from '@/ui';
import { LeadViewStripToggle, SessionTeamContext } from './SessionTeamContext';
import { ChatHeader } from './ChatHeader';
import { ChatList } from './ChatList';
import { AgentInput, type PendingComposer } from './AgentInput';
import { useAfterSplashPaint } from '@/app/afterSplashPaint';
import { PendingSessionBody, PendingSessionHeader } from './PendingSessionParts';
import { composerKey, isPendingSessionId, landingRedirect } from '@/sync/pendingSessions';
import { clearPendingSessionKeys, pendingDraft, pendingSessions, usePendingRecord } from '@/sync/pendingSessionsRuntime';
import { notesPanelTransition, type NotesPanelSnapshot } from './notesPanelTransition';
import { setNotesPanelOpen } from '../notes/notesPanelState';
import { BROWSER_CAPABILITY } from '@slopus/happy-wire';
import { previewChatLink, type PreviewRequest } from '../workspace/browserAddress';
import { BrowserStrip } from './BrowserStrip';
import { SessionWorkspacePanel } from './SessionWorkspacePanel';
import { HumanAttentionBanner } from './HumanAttentionBanner';
import { TurnFailureBanner } from './TurnFailureBanner';
import { CodexGoalBanner } from './CodexGoalBanner';
import { QuickOpen } from '../quickopen/QuickOpen';
import { useRetainedWorkspace } from '../workspace/useRetainedWorkspace';
import { onBtwOpen } from './btwPanelState';
import { onSubagentOpen } from './subagentPanelState';
import { canOfferBtw, supportsBtw } from './btwCommand';
import { btwStore } from '@/sync/btwStore';
import { MirrorBanner } from './MirrorBanner';
import { MirrorInputBar } from './MirrorInputBar';
import { SharedSessionBanner } from './SharedSessionBanner';
import { SharedComposer } from './SharedComposer';
import { canOperate, canSendAsGrantee, isSharedWithMe } from '@/app/sessionAccess';
import { OperatorControls } from './OperatorControls';
import { onOperatorEvent } from '@/sync/operatorTransport';
import { SessionArchivedBanner } from './SessionArchivedBanner';
import { StaleWrapperBanner } from './StaleWrapperBanner';
import { ModelSupportBanner } from './ModelSupportBanner';
import { AccountUnavailableBanner } from './AccountUnavailableBanner';
import { AccountHistoryRejectedBanner } from './HistoryRejected.tsx';
import { spawnAccountBlockText } from '@/components/accounts/SpawnAccountPicker';
import { readMachineAgentProfiles, resolveSpawnAccount, spawnClaudeAccount } from '@/sync/agentProfiles';
import { projectAccountsOf } from '@/sync/accountChoice';
import { machineLabel } from '@/utils/machineUtils';
import { useProjects } from '@/sync/projects';
import { AutomationAttentionBanner } from './AutomationAttentionBanner';
import { WorktreeSetupBanner } from './WorktreeSetupBanner';
import { OversizeSkippedBanner } from './OversizeSkippedBanner';
import { canOfferRestore } from '@/app/sessionRestore';
import { useHibernationAutoWake } from '@/app/useHibernationAutoWake';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { isMirrorSession } from '@/assistant/assistantSession';
import { newSessionTimingComposerMounted, newSessionTimingInStore, newSessionTimingPendingShown } from '@/app/newSessionTiming';
import { didOpenSessionWorkspace, isHistoryPanel, isSessionWorkspaceVisible, readSessionPanel, readSubagentTarget, toggleHistoryPanel, withSessionPanel, withSubagentPanel, type SessionPanelTab } from './sessionPanelState';
import { ChatBackdrop } from './ChatBackdrop';
import { BoardHeaderButton, BoardMobile } from './board/BoardMobile';
import { loadAttentionItems, useAttentionStore } from '@/sync/attentionStore';
import { useSessionBoard } from './board/useSessionBoard';
import { BackButton } from '@/app/BackButton';
import { sessionGate, shouldLookUpSession, type SessionLookup } from './sessionLookup';
import { ChatSyncStatus } from './ChatSyncStatus';
import { useLauncherModelSource } from '@/sync/useLauncherModelSource';
import './session.css';

/** The transcript's frame (ChatList's own empty layout) for the one cold-start paint before it renders. */
function ColdTranscriptPlaceholder() {
    return <div className="cl cl--loading"><div className="cl-scroll"><div className="cl-inner" /></div></div>;
}

export function SessionDetailScreen({
    sessionIdOverride,
    embedded = false,
    hideHeader = false,
}: {
    sessionIdOverride?: string;
    /** B-1046: Embedded mode (SplitPeekPane / MainAgentPage) isolates URL ?panel=, global viewing id, BackButton, and Cmd+P QuickOpen. */
    embedded?: boolean;
    hideHeader?: boolean;
} = {}) {
    const { id: paramId } = useParams();
    const routeId = sessionIdOverride ?? paramId;
    const navigate = useNavigate();
    const location = useLocation();
    const { t } = useTranslation();
    // B-823 (QA9 O-2): under the cold-start splash the composer commits first, the transcript after that paint.
    const transcriptNow = useAfterSplashPaint();
    // B-516 single tree: a pending record (optimistic new session) renders this
    // same layout. `id` is the effective id — the pending id until the outbox
    // is flushed, then its real id (the composer only switches then, so a new
    // message can never overtake the outbox).
    const pending = usePendingRecord(routeId);
    const pendingMode = !!pending && pending.state !== 'landed';
    const id = pending
        ? (pending.state === 'landed' && pending.realId ? pending.realId : pending.pendingId)
        : routeId;
    const pendingId = pendingMode ? pending!.pendingId : null;
    const session = useSession(id ?? '');
    const bannerMachine = storage((s) => {
        const mid = session?.metadata?.machineId;
        return mid ? s.machines[mid] : undefined;
    });
    // B-587: opening a hibernated session wakes it.
    useHibernationAutoWake(pendingMode ? undefined : id);
    // B-844: the pending page's model picker reads the target machine (before any early return).
    const pendingLauncher = useLauncherModelSource(pending?.agent, pendingMode ? pending?.machineId : null);
    // B-850c (Q3): a draft whose account cannot be used is not started — the card says why.
    const pendingMachine = storage((s) => (pendingMode && pending ? s.machines[pending.machineId] : undefined));
    // B-850e: …including the project default it would start on.
    const pendingProjects = useProjects();
    const pendingSpawnAccount = pendingMode && pending
        ? resolveSpawnAccount(readMachineAgentProfiles(pendingMachine), pending.agent, pending.agentProfileId, Date.now(), { project: projectAccountsOf(pending.onSpawnedProject?.projectId, pendingProjects.projects), machineId: pending.machineId })
        : null;
    const pendingAccountBlock = pendingMode && pending?.state === 'draft' && pendingSpawnAccount
        ? (pendingMachine && launchIssue(pendingMachine.metadata, pending.agent, t)) ?? spawnAccountBlockText(pendingSpawnAccount, pendingMachine ? machineLabel(pendingMachine) : pending.machineId.slice(0, 8), t)
        : null;
    const [routeSearchParams, setRouteSearchParams] = useSearchParams();
    const [changesRequest, requestChanges] = useState<{ sessionId: string; review: boolean }>();
    const [embeddedSearchParams, setEmbeddedSearchParams] = useState<URLSearchParams>(() => new URLSearchParams());
    const searchParams = embedded ? embeddedSearchParams : routeSearchParams;
    const panelTab = readSessionPanel(searchParams.get('panel'));
    const dockOpen = useMainAgentStore((s) => s.dockOpen);
    const dockAvailable = useMainAgentStore((s) => s.dockAvailable);
    const notesOpen = useLocalSetting('notesPanelOpen');
    const notesTransition = useRef<NotesPanelSnapshot|null>(null);
    // One aside, two tenants: the files panel (three tabs) or the `/btw`
    // side-question panel (B-283). `filesOpen` drives the files toggle only.
    // `?panel=btw` on a session that cannot host it (gemini/pi, terminal
    // mirror, pasted URL) is ignored rather than mounting a dead panel.
    // B-861: Codex sessions host it too.
    // B-619: a session shared WITH me has no machine access from this account —
    // no files panel, no /btw, no session RPC of any kind.
    const sharedWithMe = !!session && isSharedWithMe(session);
    // B-619: the owner withdrew the share (or deleted the session) while I was
    // looking at it — the row is purged by sync; say so and go home instead of
    // leaving a spinner that would wait forever.
    const wasSharedRef = useRef(false);
    useEffect(() => {
        if (sharedWithMe) { wasSharedRef.current = true; return; }
        if (wasSharedRef.current && !session && !pendingMode) {
            wasSharedRef.current = false;
            toast.error(t('share.revokedToast'));
            navigate('/', { replace: true });
        }
    }, [sharedWithMe, session, pendingMode, navigate, t]);
    // B-867: an operator grantee also gets /btw, approvals and interrupts (through the server broker).
    const operator = !!session && canOperate(session);
    const btwAllowed = !!session && !isMirrorSession(session) && (!sharedWithMe || operator) && canOfferBtw(session);
    const btwOpen = panelTab === 'btw' && btwAllowed;
    // B-512 timing: store arrival (fallback when the update path didn't mark
    // it) and composer mount end a pending new-session trace. Effects run
    // after children mount, so AgentInput is on screen here. No-ops unless a
    // new-session trace for this id is open.
    const composerShown = !!session && !isMirrorSession(session) && !sharedWithMe;
    useEffect(() => {
        if (!id || !session || pendingMode) return;
        newSessionTimingInStore(id);
        if (composerShown) newSessionTimingComposerMounted(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only the presence edge matters
    }, [id, !!session, composerShown]);
    // B-317: the sub-agent drawer is a third tenant. It is only ever opened by
    // clicking a card, so a `?panel=agent` without a target is not a panel.
    const subagentTarget = panelTab === 'subagent' ? readSubagentTarget(searchParams) : null;
    const subagentOpen = subagentTarget !== null;
    const historyTab = isHistoryPanel(panelTab) ? panelTab : null;
    // B-766: the 汇报板 — only where the server has the feature and the session holds items / advertises the board tools.
    const hasBoard = useSessionBoard(id ?? '');
    const boardAllowed = hasBoard && !!session && !isMirrorSession(session) && !sharedWithMe;
    const boardLoadable = !!id && !!session && !pendingMode && !isMirrorSession(session) && !sharedWithMe;
    useEffect(() => { if (boardLoadable) void loadAttentionItems(id!); }, [id, boardLoadable]);
    const boardOpen = panelTab === 'board' && boardAllowed;
    const boardPhone = useMediaQuery('(max-width: 767px)');
    const browserDefault = useSetting('browserOpenByDefault');
    const previewLinks = useSetting('previewChatLinks');
    const [browserOverride, showBrowser] = useState<{ id: string; open: boolean }>();
    const [previewRequest, setPreviewRequest] = useState<PreviewRequest>();
    const previewAllowed = !!session && !sharedWithMe && !isMirrorSession(session);
    const browserAllowed = !!session?.active && !session.archivedAt && !sharedWithMe && !isMirrorSession(session)
        && session.metadata?.capabilities?.includes(BROWSER_CAPABILITY);
    const [boardSheet, setBoardSheet] = useState(false);
    const filesOpen = panelTab !== null && panelTab !== 'btw' && panelTab !== 'subagent' && panelTab !== 'notes' && panelTab !== 'board' && !historyTab;
    const workspaceOpen = btwOpen || filesOpen || subagentOpen || panelTab === 'notes' || boardOpen || !!historyTab;
    const previousWorkspaceLocation = useRef(location);
    useLayoutEffect(() => {
        const dock = useMainAgentStore.getState();
        if (workspaceOpen && dock.dockOpen && didOpenSessionWorkspace(previousWorkspaceLocation.current, location)) {
            dock.setDockOpen(false);
        }
        previousWorkspaceLocation.current = location;
    }, [location, workspaceOpen]);
    // The URL keeps the selected tab and target while the dock temporarily hides the workspace.
    const panelOpen = isSessionWorkspaceVisible(workspaceOpen, dockOpen, dockAvailable);
    const visiblePanelTab = panelOpen ? panelTab : null;
    const retainedPanel = useRetainedWorkspace(id ?? '', workspaceOpen ? { tab: panelTab!, subagentTarget } : null);
    const setPanelSearch = (next: URLSearchParams, replace: boolean) => {
        const dock = useMainAgentStore.getState();
        if (!embedded && dock.dockOpen && next.has('panel')) dock.setDockOpen(false);
        if (next.toString() !== searchParams.toString()) {
            if (embedded) setEmbeddedSearchParams(new URLSearchParams(next));
            else setRouteSearchParams(next, { replace });
        }
    };
    const setPanel = (tab: SessionPanelTab | null, replace = false) => {
        setPanelSearch(withSessionPanel(searchParams, tab), replace);
    };
    const openSubagent = (messageId: string, replace: boolean) => {
        setPanelSearch(withSubagentPanel(searchParams, messageId), replace);
    };
    const openSubagentRef = useRef(openSubagent);
    openSubagentRef.current = openSubagent;
    const subagentOpenRef = useRef(subagentOpen);
    subagentOpenRef.current = subagentOpen;
    const setPanelRef = useRef(setPanel);
    setPanelRef.current = setPanel;
    const btwOpenRef = useRef(btwOpen);
    btwOpenRef.current = btwOpen;
    // B-867: revoke / downgrade / expiry closes the operator's side panel at once,
    // before the session row is re-read (which then closes every other gate).
    useEffect(() => {
        if (!operator || !id) return;
        return onOperatorEvent('revoked', (e) => {
            if (e.sessionId !== id) return;
            toast.error(t('share.operator.revoked'));
            if (btwOpenRef.current) setPanelRef.current(null, true);
        });
    }, [operator, id, t]);
    // URL owns the visible pane; notesPanelOpen remains the global shortcut signal.
    useEffect(() => {
        if (embedded) return;
        const current = {id,panel:panelTab,open:notesOpen};
        const action = notesPanelTransition(notesTransition.current,current);
        notesTransition.current = current;
        if (action.open !== undefined) setNotesPanelOpen(action.open);
        if ('panel' in action) setPanelRef.current(action.panel ?? null,true);
    }, [embedded,id,panelTab,notesOpen]);
    // Composer `/btw [question]` → open this session's panel (replace, not
    // push, when it is already open) and ask when the wrapper supports it and
    // nothing is running; otherwise park the text as the panel draft so it is
    // never lost (upgrade notice / running question explain why).
    useEffect(() => {
        if (!id) return;
        return onBtwOpen((detail) => {
            if (detail.sessionId !== id) return;
            setPanelRef.current('btw', btwOpenRef.current);
            const question = detail.question?.trim();
            if (!question) return;
            const current = storage.getState().sessions[id];
            const running = btwStore.getState().sessions[id]?.exchanges.some((e) => e.status === 'running') === true;
            if (supportsBtw(current) && !running) void btwStore.getState().ask(id, question);
            else btwStore.getState().setDraft(id, question);
        });
    }, [id]);
    // B-766: 「看板 ›」 on a transcript pointer opens the board on that item —
    // the top sheet on phones, the aside tab elsewhere.
    const boardPhoneRef = useRef(boardPhone);
    boardPhoneRef.current = boardPhone;
    const panelTabRef = useRef(panelTab);
    panelTabRef.current = panelTab;
    const visiblePanelTabRef = useRef(visiblePanelTab);
    visiblePanelTabRef.current = visiblePanelTab;
    useEffect(() => {
        if (!id) return;
        return useAttentionStore.subscribe((state, prev) => {
            const focus = state.focus;
            if (!focus || focus === prev.focus || focus.sessionId !== id) return;
            if (boardPhoneRef.current) setBoardSheet(true);
            else if (visiblePanelTabRef.current !== 'board') setPanelRef.current('board', panelTabRef.current !== null);
        });
    }, [id]);
    // B-795: a fold / unfold moves an open board to its other home instead of closing it.
    const boardPhonePrev = useRef(boardPhone);
    useEffect(() => {
        const prev = boardPhonePrev.current;
        boardPhonePrev.current = boardPhone;
        const action = boardFoldAction(prev, boardPhone, { sheetOpen: boardSheet, panelIsBoard: panelTabRef.current === 'board' });
        if (action === 'sheet-to-panel' && boardAllowed) setPanelRef.current('board', true); // a fold is not a navigation: replace
        else if (action === 'panel-to-sheet') { setPanelRef.current(null, true); setBoardSheet(true); }
        if (!boardPhone) setBoardSheet(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on the phone ↔ wide crossing only
    }, [boardPhone]);
    // A sub-agent card anywhere in the transcript opens the drawer on itself.
    // Replace (not push) while the drawer is already open, so switching cards
    // does not stack history entries the back button has to walk through.
    useEffect(() => {
        if (!id) return;
        return onSubagentOpen((detail) => {
            if (detail.sessionId !== id) return;
            openSubagentRef.current(detail.messageId, subagentOpenRef.current);
        });
    }, [id]);
    // Desktop (>=1100px, matching session.css): the files panel is an inline
    // right sidebar — draggable width, persisted in localSettings.filesPanelWidth
    // (shared with the terminal's file browser, B-088). Narrow viewports keep
    // the full overlay: no handle, no inline width.
    const filesWide = useMediaQuery('(min-width: 1100px)');
    // B-609: the handle is a pointer-event separator, so wide touch screens
    // (iPad) get it too (coarse pointers get a wider hit area in CSS).
    const filesResizable = filesWide;
    // Dragging past the collapse threshold closes the aside through the same
    // path as the scrim / close button; the stored width is left untouched.
    const { width: filesWidth, collapseArmed: filesCollapseArmed, handleProps: filesHandleProps } = useFilesPanelWidth({
        onCollapse: () => setPanelRef.current(null, true),
    });
    // iOS: while the soft keyboard is up, pin this screen to the visual
    // viewport so the composer sits above the keyboard and the message list's
    // scroll math matches what's actually visible (see the hook's write-up).
    const sdRef = useRef<HTMLDivElement>(null);
    useKeyboardViewportPin(sdRef);

    // B-516: the pending page is on screen → end the global new-chat lock
    // and record the pending-shown mark; failures while here need no toast.
    useEffect(() => {
        if (!pendingId) return;
        pendingSessions.markShown(pendingId);
        newSessionTimingPendingShown();
        pendingSessions.setViewing(pendingId);
        return () => {
            pendingSessions.setViewing(null);
            // B-801: leaving a draft leaves nothing behind (its text is stashed for
            // the next 「新会话」). After the composer's unmount flush; a remount
            // that shows the same draft again (StrictMode, quick back) keeps it.
            setTimeout(() => { pendingSessions.leaveDraft(pendingId); }, 0);
        };
    }, [pendingId]);
    // Only THIS page, while it still shows the pending id, moves on to the
    // real session (replace, search kept). A user who left is never pulled back.
    const redirectTo = landingRedirect(routeId, pending);
    useEffect(() => {
        if (redirectTo) navigate(`/session/${redirectTo}${location.search}`, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- fire on the landing edge only
    }, [redirectTo]);
    // pendingId -> its realId: the composer instance is kept (same key); drop
    // what it left under the pending id (runs after the composer's own cleanup).
    const previousId = useRef(id);
    useEffect(() => {
        const previous = previousId.current;
        previousId.current = id;
        if (previous && previous !== id && isPendingSessionId(previous) && id && pendingSessions.aliasOf(id) === previous) {
            clearPendingSessionKeys(previous);
        }
    }, [id]);
    // A record another tab owns is read-only here; if that tab is gone, take it over.
    const foreignPending = pendingMode && !pendingSessions.isOwnedHere(pending!.pendingId);
    useEffect(() => {
        if (foreignPending) void pendingSessions.resume();
    }, [foreignPending]);
    const pendingInitialDraft = useMemo(() => (pendingId ? pendingDraft(pendingId) : ''), [pendingId]);
    // B-801: back / forward to a draft page this tab left → the same draft again, text included.
    const reopenable = isPendingSessionId(routeId) && !pending && pendingSessions.canReopenDraft(routeId!);
    useEffect(() => {
        if (reopenable) pendingSessions.reopenDraft(routeId!);
    }, [reopenable, routeId]);

    // B-798 P1-8: an id the loaded list does not have → ask the server for it
    // (old sessions fall outside the list's 150 rows); only a 404 is 「不存在」.
    const dataReady = useIsDataReady();
    const [lookup, setLookup] = useState<{ id: string | undefined; state: SessionLookup; attempt: number }>({ id, state: 'idle', attempt: 0 });
    const lookupState: SessionLookup = lookup.id === id ? lookup.state : 'idle';
    const lookupAttempt = lookup.id === id ? lookup.attempt : 0;
    useEffect(() => {
        if (!id || !shouldLookUpSession({ dataReady, inStore: !!session, pending: !!pending, lookup: lookupState })) return;
        let live = true;
        setLookup({ id, state: 'checking', attempt: lookupAttempt });
        sync.fetchSessionById(id)
            .then((result) => { if (live) setLookup({ id, state: result === 'missing' ? 'missing' : 'idle', attempt: lookupAttempt }); })
            .catch(() => { if (live) setLookup({ id, state: 'failed', attempt: lookupAttempt }); });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- lookupState is read, not watched: the 'checking' write must not cancel its own request
    }, [id, dataReady, !!session, !!pending, lookupAttempt]);

    // Trigger the initial message fetch + mark this session as the one being
    // viewed (drives message sync, read state, and web-resume refresh).
    // Skipped while pending: there is no session to fetch or mark read.
    useEffect(() => {
        if (!id || pendingMode) return;
        if (!embedded) storage.getState().setCurrentViewingSession(id);
        sync.onSessionEnter(id);
        return () => {
            if (!embedded && storage.getState().currentViewingSessionId === id) {
                storage.getState().setCurrentViewingSession(null);
            }
        };
    }, [id, pendingMode, embedded]);

    if (!id) {
        return (
            <EmptyState
                title={t('common.error')}
                actions={<Button onClick={() => navigate('/')}>{t('common.back')}</Button>}
            />
        );
    }

    // A pending id without a record: discarded, or opened in another browser.
    if (reopenable) return null;
    if (isPendingSessionId(routeId) && !pending) {
        return (
            <EmptyState
                title={t('pendingSession.goneTitle')}
                actions={<Button onClick={() => navigate('/')}>{t('common.back')}</Button>}
            />
        );
    }

    // Session not yet in storage: still syncing, being looked up, or gone (B-798 P1-8).
    if (!session && !pending) {
        const gate = sessionGate({ dataReady, lookup: lookupState });
        return (
            <div className="sd-loading" data-gate={gate}>
                <BackButton />
                {gate === 'loading' ? (
                    <>
                        <OrbitLoader size="compact" label={t('session.chat.loadingMessages')} />
                        {import.meta.env.DEV && <span className="sd-loading__id mono">Session {id}</span>}
                    </>
                ) : (
                    <EmptyState
                        title={gate === 'missing' ? t('session.notFoundTitle') : t('session.loadFailedTitle')}
                        actions={gate === 'missing'
                            ? <Button onClick={() => navigate('/', { replace: true })}>{t('common.home')}</Button>
                            : <Button onClick={() => setLookup({ id, state: 'idle', attempt: lookupAttempt + 1 })}>{t('common.retry')}</Button>}
                    />
                )}
            </div>
        );
    }

    // B-105 terminal mirror: strictly read-only. The composer ROW is absent —
    // not disabled — (AgentInput.canSend ignores presence, a live composer on
    // a daemon-hosted mirror WILL misfire), which also makes the model /
    // permission / effort menus unreachable. Banners replace the foot's role.
    const mirror = !!session && isMirrorSession(session);
    const pendingComposer: PendingComposer | undefined = pendingMode && pending ? {
        onSend: (text, files) => !pendingAccountBlock && pendingSessions.append(pending.pendingId, text, files),
        permissionMode: pending.permissionMode,
        modelMode: pending.modelMode,
        effortLevel: pending.effortLevel,
        contextMode: pending.contextMode,
        onMode: (field, value) => pendingSessions.setMode(pending.pendingId, field, value),
        initialDraft: pendingInitialDraft,
        isGone: () => !pendingSessions.get(pending.pendingId),
        launcher: pendingLauncher,
        machineId: pending.machineId,
        account: spawnClaudeAccount(pendingSpawnAccount),
        blockedHint: foreignPending
            ? t('pendingSession.otherTab')
            : pendingAccountBlock ? pendingAccountBlock
            : pending.state === 'failed' ? (pending.deferred ? t('pendingSession.failedDraftKept') : t('pendingSession.retryFirst')) : undefined,
    } : undefined;

    return (
        <div className={`sd${panelOpen && session ? ' sd--files-open' : ''}${embedded ? ' sd--embedded' : ''}`} ref={sdRef} data-pending={pending && !session ? pending.state : undefined}>
            <div className="sd-main">
                {!hideHeader && (!session ? <PendingSessionHeader record={pending!} /> : <ChatHeader
                    sessionId={id}
                    onPreview={previewAllowed ? () => setPanel('web', panelOpen) : undefined}
                    onBrowser={browserAllowed ? () => showBrowser({ id, open: true }) : undefined}
                    onInspectIssue={sharedWithMe ? undefined : () => setPanel('issue', panelOpen)}
                    filesOpen={panelOpen && filesOpen}
                    onToggleFiles={sharedWithMe ? undefined : () => visiblePanelTab === 'browse' ? setPanel(null, true) : setPanel('browse')}
                    btwOpen={panelOpen && btwOpen}
                    onToggleBtw={btwAllowed
                        ? () => (visiblePanelTab === 'btw' ? setPanel(null, true) : setPanel('btw'))
                        : undefined}
                    boardAction={boardAllowed ? <BoardHeaderButton sessionId={id} active={boardPhone ? boardSheet : visiblePanelTab === 'board'}
                        onClick={() => boardPhone ? setBoardSheet((v) => !v) : visiblePanelTab === 'board' ? setPanel(null, true) : setPanel('board', panelOpen)} /> : undefined}
                />)}
                {browserAllowed && <BrowserStrip key={`browser:${id}`} sessionId={id}
                    open={browserOverride?.id === id ? browserOverride.open : browserDefault === true}
                    onClose={() => showBrowser({ id, open: false })}
                    onPreview={() => setPanel('web', panelOpen)} />}
                {/* B-976: 「有 N 条更新说明」 under the title bar (phones; desktop with the sidebar folded) */}
                <ChangelogHintSlot key="changelog-hint-slot" kind="session" />
                {session?.metadata?.parentSessionId && <ForkOrigin parentSessionId={session.metadata.parentSessionId} />}
                {/* B-766: phones get the 汇报板 as a summary strip + top sheet under the header. */}
                {boardAllowed && boardPhone && <BoardMobile key={`board:${id}`} sessionId={id} open={boardSheet} onOpenChange={setBoardSheet} trailing={<LeadViewStripToggle sessionId={id} />} />}
                {session && <SessionTeamContext sessionId={id} />}
                {mirror && <MirrorBanner sessionId={id} />}
                {/* B-619: whose session this is and what I may do here. */}
                {sharedWithMe && <SharedSessionBanner sessionId={id} />}
                {/* B-508: an automation run is waiting on this session → say which and offer 「知道了」.
                    Sibling keys MUST differ (`<slot>:<id>`, never a bare id): `.sd-main` has false holes,
                    so React reconciles it by key map, and two same-key siblings orphan one fiber —
                    its DOM stays and a fresh copy is inserted on every re-render (duplicated strip). */}
                {session && !mirror && !sharedWithMe && <AutomationAttentionBanner key={`automation-attention:${id}`} sessionId={id} />}
                {/* B-649 / B-1069: folder belongs to a project this session is not in → suggest (never auto-join). */}
                {session && !mirror && !sharedWithMe && <ProjectSuggestionBanner key={`project-suggestion:${id}`} sessionId={id} />}
                {/* B-510: an agent asked for a person (request_human). */}
                {session && !mirror && <HumanAttentionBanner key={`human-attention:${id}`} sessionId={id} />}
                {/* B-913: the last turn stopped on a model API error → say so, offer 重试 */}
                {session && !mirror && !sharedWithMe && <TurnFailureBanner key={`turn-failure:${id}`} sessionId={id} />}
                {/* B-953: a Codex goal (/goal) — objective, state, tokens; pause / resume */}
                {session && !mirror && !sharedWithMe && <CodexGoalBanner key={`codex-goal:${id}`} sessionId={id} />}
                {/* recoverability: inactive session (archived OR offline) → restore banner */}
                {session && !mirror && !sharedWithMe && canOfferRestore(session, bannerMachine) && <SessionArchivedBanner sessionId={id} />}
                {/* B-462: live session still on an older wrapper than the machine runs → offer a restart */}
                {session && !mirror && !sharedWithMe && !canOfferRestore(session, bannerMachine) && <StaleWrapperBanner sessionId={id} />}
                {/* B-487: the wanted model cannot run on this wrapper / agent CLI → say so and offer the fix */}
                {session && !mirror && !sharedWithMe && !canOfferRestore(session, bannerMachine) && <ModelSupportBanner sessionId={id} />}
                {/* B-850c: the bound account cannot be used — the wrapper refuses turns (never the machine login) */}
                {session && !mirror && !sharedWithMe && <AccountUnavailableBanner key={`account-unavailable:${id}`} sessionId={id} machine={bannerMachine} />}
                {/* B-850c2: the new (Codex) account refused this history — new session / switch back */}
                {session && !mirror && !sharedWithMe && <AccountHistoryRejectedBanner key={`account-history:${id}`} sessionId={id} machine={bannerMachine} />}
                {/* B-585: this session's worktree setup is waiting for approval / running / failed */}
                {session && !mirror && !sharedWithMe && <WorktreeSetupBanner key={`worktree-setup:${id}`} sessionId={id} />}
                {/* B-942: records from this session the server skipped for being too large */}
                {session && !sharedWithMe && <OversizeSkippedBanner key={`oversize-skipped:${id}`} sessionId={id} />}
                <div className="sd-body" onClick={previewLinks && previewAllowed ? event => {
                    const url = previewChatLink(event);
                    if (!url) return;
                    event.preventDefault();
                    setPreviewRequest({ sessionId: id, url });
                    setPanel('web', panelOpen);
                } : undefined}>
                    {/* B-752: calm ASCII field behind the transcript (fixed, not scrolled). */}
                    <ChatBackdrop sessionId={id} />
                    {session
                        ? (transcriptNow ? <ChatList key={id} sessionId={id} showLiveStatus={!mirror}
                            onChanges={mirror || sharedWithMe ? undefined : (review) => {
                                requestChanges({ sessionId: id, review });
                                setPanel('changed', panelOpen);
                            }} /> : <ColdTranscriptPlaceholder />)
                        : <PendingSessionBody record={pending!} />}
                    {session && <ChatSyncStatus sessionId={id} />}
                </div>
                {!mirror && !sharedWithMe && (
                    <div className="sd-foot">
                        {/* B-602: count chips only; the records open in the aside (toggle, replace while it is open). */}
                        {session && <SessionPreviews sessionId={id} active={panelOpen ? historyTab : null}
                            onToggle={tab => setPanel(toggleHistoryPanel(visiblePanelTab, tab), panelOpen)} />}
                        {session && <SubagentDock sessionId={id} />}
                        {/* B-563: pending approvals / questions stay pinned right
                            above the composer while the transcript scrolls. */}
                        {session && <PermissionCard key={`permission:${id}`} sessionId={id} />}
                        {/* Queue/draft/attachment ownership is session-scoped.
                            Force a clean composer instance when the session changes so
                            an unsent item can never cross into another session. The one
                            allowed id change without remount is a pending id -> its own
                            real id (B-516), keyed by the pending alias. */}
                        <AgentInput
                            key={composerKey(id, pendingSessions.aliasOf)}
                            sessionId={id}
                            agentFlavor={session ? undefined : pending?.agent}
                            pending={pendingComposer}
                            sideChat={btwAllowed}
                        />
                    </div>
                )}
                {/* B-107: the mirror's only interactive surface — a pty-channel
                    input bar (NOT a session composer; the mirror session stays
                    read-only, input flows back via the transcript). The bar
                    self-hides when the terminal is gone or claude exited. */}
                {mirror && <MirrorInputBar sessionId={id} />}
                {/* B-619: a driver's only write path; viewers get nothing below the transcript.
                    PermissionCard is deliberately absent — approvals stay with the owner. */}
                {/* B-867: an operator answers permission requests and interrupts / re-modes (capped) on top. */}
                {sharedWithMe && session && operator && (
                    <div className="sd-foot sd-foot--operator">
                        <PermissionCard key={`permission:${id}`} sessionId={id} />
                        <OperatorControls sessionId={id} />
                    </div>
                )}
                {sharedWithMe && session && canSendAsGrantee(session) && <SharedComposer sessionId={id} />}
            </div>
            {retainedPanel && session && (
                <>
                    {panelOpen && <div className="sd-files-scrim" onClick={() => setPanel(null, true)} aria-hidden />}
                    {panelOpen && filesResizable && (
                        <div className="app-resize-handle sd-files-handle" {...filesHandleProps} />
                    )}
                    <aside className={`sd-files${filesCollapseArmed ? ' sd-files--collapse-armed' : ''}`} hidden={!panelOpen} inert={!panelOpen} style={{ ...(filesWide ? { width: filesWidth } : {}), ...(!panelOpen ? { display: 'none' } : {}) }}>
                        <SessionWorkspacePanel key={id} sessionId={id}
                            changesRequest={changesRequest?.sessionId === id ? changesRequest : undefined}
                            onChangesHandled={() => requestChanges(undefined)} visible={panelOpen} panel={retainedPanel.tab} subagentTarget={retainedPanel.subagentTarget}
                            previewRequest={previewAllowed && previewRequest?.sessionId === id ? previewRequest : undefined}
                            onPreviewHandled={() => setPreviewRequest(undefined)}
                            onBrowser={browserAllowed ? () => {
                                showBrowser({ id, open: true });
                                if (!filesWide || embedded) setPanel(null, true);
                            } : undefined}
                            btwAllowed={btwAllowed} onPanel={tab=>setPanel(tab,true)}
                            onSubagent={messageId=>openSubagent(messageId,true)} onClose={()=>setPanel(null,true)}/>

                    </aside>
                </>
            )}
            {/* B-576 ⌘P quick open: mounted here so its ⌘P/Ctrl+P interception exists only on the primary session page. */}
            {!embedded && session && id && !pendingMode && <QuickOpen sessionId={id} />}
        </div>
    );
}
