import { Search } from 'lucide-react';
import { useCodeLookup } from '@/screens/codeLookup/CodeLookup';
import { codeQuery } from '@/screens/codeLookup/reference';
import { canResetAcpPick } from '@/components/modelModeOptions';
import { useDelayedFlag } from '@/ui/useDelayedFlag';
import { SEND_SPINNER_DELAY_MS } from './sendStatusModel';
import { sessionMachineName } from '@/utils/machineUtils';
import { selectDisplayedEffortKey } from './effortSelection';
import { wrapperSupportsSteer } from './steerSupport';
import { pendingAttachmentKinds, sessionAttachmentKinds, supportsSessionAttachments } from '@/sync/attachmentCapabilities';
import type { AttachmentPreview } from '@/sync/attachmentTypes';
import { ModelEffortMenu } from './ModelEffortMenu';
import { sessionAgentLabel } from './sessionAgentLabel';
import { harnessForFlavor, machineSupportsModelConfig, withCustomModels } from '@/sync/modelConfigModel';
import { modelConfigStore, useCustomPickerModels } from '@/sync/modelConfigStore';
import { onMessageQuote } from './messageQuote';
import { restoreToComposer, mergeRestoredDraft, onComposerRestore, onComposerRestoreFiles } from './composerRestore';
import { mergeComposerDraft } from '@/assistant/askMainAgent';
import { onDraftSendRequest } from './draftSendRequest';
import { DispatchedQueueRow, PendingQueueRow } from './SendStatusView';
import { appendMessageQuote, insertMessageQuoteAt } from './messageActionsModel';
/**
 * AgentInput — the composer. A rounded auto-growing textarea + circular send
 * button, with permissions and model in one row; context sits below.
 *
 * Sending: see utils/composerEnter (desktop Enter sends, Cmd/Ctrl/Shift+Enter
 * newline; soft keyboards newline). IME-safe: never sends mid-composition.
 */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, CloudOff, CornerDownRight, Pencil, ArrowUp, Square, Trash2, X, Shield, Gauge, Minimize2, MoreHorizontal, ListEnd, MessageCircleQuestion } from 'lucide-react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { TouchSafeDropdownRoot, TouchSafeDropdownTrigger } from '@/ui/Menu';
import { randomUUID } from 'expo-crypto';
import { sync } from '@/sync/sync';
import { sessionAbort, sessionSetPermissionMode } from '@/sync/ops';
import {
    useSession,
    useSessionRunningTool,
    useSessionUsage,
    useSetting,
    useMachine,
    storage,
} from '@/sync/storage';
import { composerDraftWriter, registerDraftFlush } from '@/app/draftFlush';
import { useTranslation } from '@/i18n/useTranslation';
import {
    getAvailableModels,
    getAvailablePermissionModes,
    getLauncherModelModes,
    withGatewayModelsFor,
    type ClaudeAccountFacts,
    getEffortLevelsForModel,
    compactResolvedModelCode,
    claudeRunningModelLabel,
    relabelDefaultModel,
    catalogRunnableKeys,
    codexModelGate,
} from '@/components/modelModeOptions';
import { checkCustomModelName, recentCustomModelsStore, useRecentCustomModels } from '@/sync/customModelInput';
import { isPartialPiCatalog, piDraftThoughtLevels } from '@/sync/piModelTable';
import { machineAgentUpdateHref, readAgentVersions } from '@/app/agentVersions';
import { isImeGuardedEvent, useImeGuard } from '@/utils/ime';
import { insertComposerNewline, insertComposerText, isSoftKeyboardDevice, resolveComposerEnter } from '@/utils/composerEnter';
import { listArrowDelta } from '@/utils/listArrowKey';
import { pastedPlainText } from '@/utils/pasteCapture';
import { onInsertToInput } from '@/app/insertToInput';
import {
    isPiAgent,
    normalizeAgentKey,
    resolveAgentDefaultConfig,
    resolveDefaultModelMode,
    resolveLatestForAgent,
    latestModelContext,
    isFollowingLatestModel,
    getCodeAgentDefaults,
    setAgentDefaultOverride,
    supportsClaudeOpus55,
    supportsClaudeFable52,
    supportsClaudeSonnet55,
    supportsClaudeHaiku55,
    type AgentDefaultField,
} from '@/sync/agentDefaults';
import { LONG_CONTEXT_SUFFIX, layoutModelPicker, longContextLocked, longContextRowPick, withLongContextTwins } from './modelPickerLayout';
import { autoEffortName, effortLevelName, localizeModelDescriptions, localizeModelNames, namedContextOptions, namedEffortOptions } from './runSetupCopy';
import { useNavigate } from 'react-router-dom';
import { useLatestModelTable } from '@/sync/latestModels';
import { claudeMachineConfigEntry, customModelsBesideFollow, followEntryModel, followLatestState, followLatestDescriptionKey, launcherReportsRunFacts, modelPickToStore, withFollowLatestOption } from '@/sync/followLatestDisplay';
import { CLAUDE_CONFIG_MODEL_CAPABILITY, LATEST_MODEL_MODE, isLatestModelMode } from '@slopus/happy-wire';
import { CODEX_WRAPPER_START_EFFORT, EFFORT_PICK_AUTO, getRunPickBase, pushRunIntent, sessionRunIntents, setRunPickBase, settledRunPick, withRunPicks } from '@/sync/runPicks';
import { apiSocket } from '@/sync/apiSocket';
import { forkCatalogSource, type LauncherModelSource } from '@/sync/launcherModels';
import { ModeMenu } from './ModeMenu';
import { codexEffortDowngrade, resolveMessageModeMeta } from '@/sync/messageMeta';
import { codexContextModelOf, codexContextOptions, reportedCodexContextIntent, resolveCodexContextMode, settledCodexContextPick } from '@/sync/codexContextMode';
import { deriveCodexRunningModel, deriveRunningModelSubtitle, runningModelForTrigger, selectDisplayedModelKey, withSelectedModelEntry } from './modelDisplay';
import { loadSessionDrafts, loadQueuedMessages, saveQueuedMessages } from '@/sync/persistence';
import {
    advanceQueueDeliveryPhase,
    deliverQueuedMessage,
    takeQueuedPrompt,
    QUEUE_START_TIMEOUT_MS,
    canReleaseQueuedMessage,
    parsePersistedQueuedMessages,
    persistableQueuedMessages,
    removeQueuedMessage,
    updateQueuedMessage,
    type QueuedMessage,
    type QueueDeliveryPhase,
} from './queuedMessages';
import { composerGate, restoreSession, useRestoreState } from '@/app/sessionRestore';
import {
    discardPendingPrompt,
    enqueuePrompt,
    loadPromptQueue,
    retryPendingPrompt,
    submitPrompt,
    movePrompt,
    removePrompt,
    supportsServerPromptQueue,
    updatePromptText,
    usePromptQueue,
    type PendingPrompt,
} from '@/sync/promptQueue';

/** B-722: how long a queue row says 「已保存」 after an edit. */
const QUEUE_SAVED_VISIBLE_MS = 1600;
type QueueSave = { state: 'saving' | 'saved' | 'failed'; text: string };

/** B-722: 保存中… / 已保存 / 未保存 · 重试 under an edited queue row. */
function QueueSaveStatus({ save, onRetry }: { save: QueueSave; onRetry: () => void }) {
    const { t } = useTranslation();
    return <span className={`ci-queue-save ci-queue-save--${save.state}`} role="status" aria-live="polite" data-save-state={save.state}>
        {save.state === 'saving' && <><Spinner size={11} /><span>{t('session.chat.saveState.saving')}</span></>}
        {save.state === 'saved' && <><Check size={12} aria-hidden /><span>{t('session.chat.saveState.saved')}</span></>}
        {save.state === 'failed' && <>
            <span>{t('session.chat.saveState.failed')}</span>
            <button type="button" className="ci-queue-save-retry" onClick={onRetry}>{t('session.chat.sendRetry')}</button>
        </>}
    </span>;
}

/** B-509: idle + server-queued items for this long = the wrapper is not popping. */
export const PROMPT_QUEUE_STALE_MS = 30_000;

// Sentinel key for the「默认」effort entry — not a real SDK effort level
// (the CLI validates against low/medium/high/xhigh/max, so this can never
// collide); picking it clears effortLevel and the wire carries effort:null.
const EFFORT_DEFAULT_KEY = 'default';
import { PresetsMenu } from './PresetsMenu';
import {
    useAttachments,
    getFilesFromClipboard,
    getFilesFromDrop,
    SUPPORTED_IMAGE_MIME_TYPES,
} from './useAttachments';
import { Modal } from '@/modal';
import { Spinner, useToast } from '@/ui';
import { abortOutcomeForError, type AbortOutcome } from './abortOutcome';
import { contextPercentOf, composerContextUsage } from './contextWindow';
import { sessionCodexContext } from '@/sync/codexContext';
import { sessionDshContext } from '@/sync/dshContext';
import { formatTokens } from './format';
import { getAllCommands } from '@/sync/suggestionCommands';
import { filterSlashSuggestions, slashCommandText } from './slashSuggestions';
import { BTW_COMMAND, canOfferBtw, parseBtwCommand } from './btwCommand';
import { canShowQuickCompact, compactSupport, parseCompactCommand } from './compactCommand';
import { goalSupport, isGoalCommand } from '@/sync/codexGoal';
import { builtinActionSuggestions, canOfferBuiltinActions, parseBuiltinActionCommand } from './wrapupCommand';
import { openBtwPanel } from './btwPanelState';
import {
    COMPOSER_MOBILE_MIN_HEIGHT,
    composerHeightCap,
    composerTextareaHeight,
} from './composerExpand';
import './input.css';
import { ComposerAttachments } from './ComposerAttachments';
import { EditedDraftChips } from './EditedDraftChips';
import { ChatAnnotationsTray } from './chatAnnotations/ChatAnnotationsTray';
import { composeAnnotatedMessage } from './chatAnnotations/chatAnnotations';
import { getChatAnnotations, getStaleAnnotationIds, removeChatAnnotations, useChatAnnotations } from './chatAnnotations/chatAnnotationsStore';
import { appendEditedDrafts, buildEditedDraftsBlock, splitEditedDrafts } from '@/sync/editableDrafts';
import { ensureDraftsLoaded, markDraftsAttached, selectPendingDrafts, useEditableDrafts } from '@/sync/editableDraftsStore';
import { shouldApplyPermissionModeLive } from './livePermissionMode';
import { derivePermissionModeDisplay } from './permissionModeDisplay';
import { resolveIntentSource } from '@/sync/yoloEnforcement';
import { ACP_SESSION_MODE_CAPABILITY, isLegacyMessageMode } from '@slopus/happy-wire';
import { hasIndependentAcpModes, canSetGeminiModel, getAgentDefaultOverride } from '@/sync/agentDefaults';
import { codexConfigNotice, codexModelSource, readCodexConfigReadError } from '@/sync/codexModelSource';
import { isAgentWorkLive } from '@/sync/agentLiveness';
import { useHeartbeatFresh } from '@/sync/heartbeatLease';
import { yieldForSendFeedback } from './sendFeedback';
import { focusAfterSend, isSoftKeyboardOpen, type SendOutcome } from './composerSendFocus';
import { useReconnectingHint } from './useReconnectingHint';
import { useNetworkPhase } from '@/sync/networkStatus';
import { offlineSendState } from './offlineSend';
import { applyFileMention, fileMentionDismissKey, fileMentionQuery } from './fileMention';
import { useFileMentionSuggestions } from './useFileMentionSuggestions';
import { highlightRuns } from '../quickopen/quickOpenScore';
import { recordQuickOpen } from '../quickopen/quickOpenHistory';
import { checkAccountModelName, machineTakesAnyAccountModel } from '@/sync/agentProfiles';
import { MACHINE_LOGIN_KEY, buildAccountSection, sessionApiModels, sessionClaudeAccount, switchSessionAccount, useSessionAccount } from './sessionAccount';
// B-688: the model/provider editor loads on first use (Vite turns CJS `react` imports into consts, so this sits after every import).
const ModelConfigEditor = lazy(() => import('@/components/modelConfig/ModelConfigEditor').then((m) => ({ default: m.ModelConfigEditor })));

// Touch-first device — gates the conditional refocus below; desktop keeps the
// historical unconditional refocus (mouse-clicking Send should return the
// caret to the textarea).
const IS_COARSE_POINTER =
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

function persistSessionQueue(sessionId: string, queue: QueuedMessage[]) {
    const all = loadQueuedMessages();
    const persisted = persistableQueuedMessages(queue);
    if (persisted.length > 0) all[sessionId] = persisted;
    else delete all[sessionId];
    saveQueuedMessages(all);
}

/**
 * B-516: the composer on an optimistic pending page. There is no session yet,
 * so sends go to the pending record's outbox and mode choices to the record
 * (the pending store writes them to the real session before anything is sent).
 */
export interface PendingComposer {
    /**
     * Append to the outbox. False = not accepted; the text stays in the
     * composer. B-929: `files` go with the text as one message; accepted = the
     * outbox owns them (their Blob URLs) from here on.
     */
    onSend: (text: string, files: AttachmentPreview[]) => boolean;
    /** Why a send is not accepted right now (failed start, owned by another tab). */
    blockedHint?: string;
    permissionMode: string | null;
    modelMode?: string | null;
    effortLevel?: string | null;
    /** B-977: Codex 「上下文」 picked on the pending page. */
    contextMode?: string | null;
    onMode: (field: AgentDefaultField, value: string | null) => void;
    /** A pending id has no session to carry `draft`. */
    initialDraft: string;
    /** The record was discarded: the unmount flush must not re-create its draft. */
    isGone?: () => boolean;
    /** B-844: the machine the session will start on — its versions and recent
     *  sessions' catalogs decide the model list and what "latest" means. */
    launcher?: LauncherModelSource;
    /** B-849a: the target machine (its update page from 「升级 CLI」). */
    machineId?: string;
    /** B-968: the account the session will start on (null = machine login / unknown). */
    account?: ClaudeAccountFacts;
}

const NO_CATALOGS: never[] = [];

/** B-849a: 「升级 CLI」 opens the machine page (its CLI update card). Own component: only it needs the router. */
function UpgradeCliLink({ machineId, label }: { machineId: string; label: string }) {
    const navigate = useNavigate();
    return <button type="button" className="me-link" onClick={() => navigate(`/machine/${encodeURIComponent(machineId)}`)}>{label}</button>;
}

/** B-894b: 「更新」 beside a B-893 Codex gate mark → the machine page's agent versions (its Update button). */
function UpgradeAgentLink({ machineId, label }: { machineId: string; label: string }) {
    const navigate = useNavigate();
    return <button type="button" className="me-link" onClick={() => navigate(machineAgentUpdateHref(machineId))}>{label}</button>;
}

export function AgentInput({ sessionId, agentFlavor, pending, sideChat = false }: {
    sessionId: string;
    /** B-861: this session can host the side-chat panel (Claude/Codex, not a mirror or a session shared with me). */
    sideChat?: boolean;
    /** Used while `session` is null (pending page): options and default overrides
     *  must follow the chosen agent, not fall back to Claude's slot. */
    agentFlavor?: string;
    pending?: PendingComposer;
}) {
    const { t, lang } = useTranslation();
    const toast = useToast();
    const session = useSession(sessionId);
    // B-891: in-place transcript comments ride along with the next message.
    const annotationCount = useChatAnnotations(sessionId).length;
    // B-642: edited drafts ride along with the next message (chips above the input).
    const draftRecords = useEditableDrafts((state) => state.drafts);
    const pendingDrafts = useMemo(() => selectPendingDrafts(draftRecords, sessionId), [draftRecords, sessionId]);
    useEffect(() => { ensureDraftsLoaded(sessionId); }, [sessionId]);
    const usage = useSessionUsage(sessionId);
    const enterToSend = useSetting('agentInputEnterToSend');
    const syncedAgentDefaults = useSetting('agentDefaultOverrides');
    // B-908: the user switched Claude's 1M off — picks and new sessions keep it off.
    const longContextOptOut = useSetting('claudeLongContextOptOut') === true;

    const taRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const ime = useImeGuard();
    const [text, setText] = useState(session?.draft ?? pending?.initialDraft ?? '');
    const draftRef = useRef(text);
    const [saveDraft] = useState(() => composerDraftWriter(sessionId, text,
        (id, value) => storage.getState().updateSessionDraft(id, value)));
    draftRef.current = text;
    const accountForLookup = storage.getState().profile?.id;
    const lookup = useCodeLookup(text, (lang ?? '').startsWith('zh'), accountForLookup, sessionId, () => {
        draftRef.current = '';
        setText('');
        saveDraft(sessionId, '', true);
    });
    const [sending, setSending] = useState(false);
    const showSending = useDelayedFlag(sending, SEND_SPINNER_DELAY_MS);
    // React state can batch Enter/click events; take the send slot synchronously.
    const sendingRef = useRef(false);
    const [aborting, setAborting] = useState(false);
    const [interveningId, setInterveningId] = useState<string | null>(null);
    const [queued, setQueued] = useState<QueuedMessage[]>(() =>
        parsePersistedQueuedMessages(loadQueuedMessages()[sessionId]),
    );
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editingText, setEditingText] = useState('');
    const [slashIndex, setSlashIndex] = useState(0);
    const [dismissedSlashText, setDismissedSlashText] = useState<string | null>(null);
    // B-035: caret position (the `@` token is the one under it), list cursor, Escape-dismissed token.
    const [caret, setCaret] = useState<number | null>(null);
    const [mentionIndex, setMentionIndex] = useState(0);
    const [dismissedMention, setDismissedMention] = useState<string | null>(null);
    const mentionListRef = useRef<HTMLDivElement | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const [permissionModeBusy, setPermissionModeBusy] = useState(false);
    // B-098 手动展开态：上限 200px ↔ ~60% 视口高。会话内状态，刻意不持久化。
    const [expanded, setExpanded] = useState(false);
    const { attachments, processing: processingAttachments, addFiles, remove, take, restore } = useAttachments(sessionId);
    const queuedRef = useRef(queued);
    queuedRef.current = queued;
    const deliveryPhaseRef = useRef<QueueDeliveryPhase>('idle');
    /** B-322: when we entered `waiting-start`, so it can time out (queuedMessages.ts). */
    const waitingStartSinceRef = useRef<number | null>(null);
    const [stuckTick, setStuckTick] = useState(0);

    useEffect(() => () => {
        for (const item of queuedRef.current) {
            for (const attachment of item.attachments ?? []) {
                if (attachment.uri?.startsWith('blob:')) URL.revokeObjectURL(attachment.uri);
            }
        }
    }, []);

    const flavor = (session?.metadata?.flavor ?? agentFlavor) as any;
    const metadata = session?.metadata ?? null;
    const independentAcp = hasIndependentAcpModes(metadata);
    const gatewayControlled = flavor === 'openclaw';
    const agentDefaultOverrides = independentAcp || gatewayControlled ? {} : syncedAgentDefaults;
    // B-929: no session yet — what this agent's wrapper takes (checked again against the real session at delivery).
    const attachmentKinds = !session && pending ? pendingAttachmentKinds(agentFlavor) : sessionAttachmentKinds(session?.metadata);
    const supportsAttachments = !session && pending ? attachmentKinds.length > 0 : supportsSessionAttachments(session?.metadata);
    const supportsAnyAttachments = attachmentKinds.includes('*/*');
    const supportsPdfAttachments = attachmentKinds.includes('application/pdf');
    // B-322: the fourth site B-295 missed. `runningTool` is last-known
    // transcript state — a tool call whose wrapper was killed never closes, and
    // it used to pin `isWorking` true forever, which held every new message in
    // the tab-local queue and kept the Stop button up over a session that had
    // nothing to stop. Liveness has exactly one entry point (铁律 13), lease
    // included.
    const leaseFresh = useHeartbeatFresh(sessionId);
    const isWorking = isAgentWorkLive({
        presence: session?.presence,
        thinking: session?.thinking,
        runningSubagentsInTurn: 0,
        heartbeatFresh: leaseFresh,
    });
    // B-1091: display-only hint so interrupting an `agy`/`dsh` background task
    // warns that the running background command will also be stopped. Never feeds `isWorking`.
    const backgroundTaskRunning = useSessionRunningTool(sessionId)?.background === true;
    // B-265: an archived session's composer restores first and queues; the
    // queue releases once the session is back (archivedAt cleared + online).
    const gate = composerGate(session);
    const restoreState = useRestoreState(sessionId);
    // B-509: prompts queued while the agent works live on the SERVER when the
    // wrapper advertises `prompt-queue-v1` and the server has the route; the
    // wrapper pops them one per turn, so closing every tab changes nothing.
    // Otherwise (old wrapper / old server / attachments) the tab-local queue
    // below keeps working exactly as before.
    const serverQueueState = usePromptQueue(sessionId);
    const serverQueue = supportsServerPromptQueue(metadata) && serverQueueState.status !== 'unsupported';
    useEffect(() => {
        if (serverQueue) void loadPromptQueue(sessionId);
    }, [serverQueue, sessionId]);
    const hasPendingPermission = Object.keys(session?.agentState?.requests ?? {}).length > 0;
    // B-568: socket down ≥1.5s → the placeholder says so (input stays usable).
    const reconnecting = useReconnectingHint();
    // B-799: offline (the top bar shows) → text sends queue in the outbox and go
    // out on their own; a send with attachments waits for the network (upload first).
    const networkOffline = useNetworkPhase() === 'offline';
    // B-283: `/btw` is a WEB command (never sent to the CLI) — list it first on
    // any Claude session; the panel itself explains when the wrapper is too old.
    // B-915: `/wrapup` and `/handoff` are WEB commands too (built-in session actions).
    const builtinActions = !pending && canOfferBuiltinActions(session);
    const slashSuggestions = dismissedSlashText === text
        ? []
        : filterSlashSuggestions(
            [
                ...(canOfferBtw(session) ? [{ command: BTW_COMMAND, description: t('session.btw.commandDescription') }] : []),
                ...(builtinActions ? builtinActionSuggestions(text, { wrapup: t('wrapup.commandDescription'), handoff: t('wrapup.handoffCommandDescription') }) : []),
                ...getAllCommands(sessionId),
            ],
            text,
        );

    useEffect(() => {
        setSlashIndex(0);
    }, [text, sessionId]);

    // B-035: `@` file mentions — only when the / list is not showing.
    const mentionToken = !lookup.intercept && slashSuggestions.length === 0 && caret !== null ? fileMentionQuery(text, caret) : null;
    const mention = mentionToken && dismissedMention !== fileMentionDismissKey(text, mentionToken) ? mentionToken : null;
    const fileMentions = useFileMentionSuggestions(sessionId, mention?.query ?? null);
    const mentionResults = mention ? fileMentions.results : [];
    const mentionQuery = mention?.query ?? null;
    useEffect(() => { setMentionIndex(0); }, [mentionQuery, sessionId]);
    useEffect(() => {
        mentionListRef.current?.querySelector<HTMLElement>(`[data-mention-index="${mentionIndex}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [mentionIndex]);
    const acceptMention = (path: string) => {
        if (!mention) return;
        const next = applyFileMention(text, mention, path);
        if (fileMentions.project) recordQuickOpen(fileMentions.project, path);
        draftRef.current = next.text;
        setText(next.text);
        setCaret(next.caret);
        requestAnimationFrame(() => {
            const ta = taRef.current;
            if (!ta) return;
            ta.focus();
            ta.setSelectionRange(next.caret, next.caret);
        });
    };

    useEffect(() => {
        persistSessionQueue(sessionId, queued);
    }, [queued, sessionId]);

    // selectors
    const agentDefaults = resolveAgentDefaultConfig(agentDefaultOverrides, flavor);
    // B-844: no session yet → the target machine and the catalogs its recent
    // sessions of this agent published stand in for the session's own.
    const latestTable = useLatestModelTable();
    const launcherCatalogs = (!session && pending?.launcher?.catalogs) || NO_CATALOGS;
    const launcherContext = session ? null : pending?.launcher?.context ?? null;
    const modelMetadata = session ? (metadata ?? {}) : null;
    const latestResolution = resolveLatestForAgent(latestTable, flavor, modelMetadata, launcherContext, longContextOptOut);
    // B-883b: the wrapper recorded that this machine's account/provider refused 1M.
    const longContextRefused = latestModelContext(modelMetadata, launcherContext).longContextUnsupported === true;
    // B-849b: the session's own choice — the wrapper-recorded intent, a pick
    // from here it has not echoed yet, else what it runs. Never the account
    // default for a session that already has one (that is for new sessions).
    const runSession = session ? withRunPicks(session) : null;
    const explicitModelMode = pending?.modelMode ?? runSession?.modelMode;
    // B-844b: agents whose default is "follow latest" get ONE entry for it (key
    // `latest`), named by what it runs here; it is selected while nobody
    // picked a model for this session and the account default follows latest.
    const offersFollowLatest = !independentAcp && isLatestModelMode(getCodeAgentDefaults(flavor).modelMode);
    // B-848: picking 「跟随最新」 here is this session's own choice (`latest`
    // stored on the session), not "whatever the account default is".
    const sessionFollowsLatest = isLatestModelMode(explicitModelMode);
    const pairedAgent = flavor === 'agy' || flavor === 'dsh';
    const nativePin = pairedAgent && metadata?.currentModelCode && metadata.currentModelCode !== latestResolution.model;
    const followingLatest = offersFollowLatest && (sessionFollowsLatest || (!nativePin && !explicitModelMode && isFollowingLatestModel(agentDefaultOverrides, flavor)));
    const acpReset = !!session && canResetAcpPick(flavor, metadata?.version);
    const nativeSelection = pairedAgent && !explicitModelMode && !getAgentDefaultOverride(agentDefaultOverrides, flavor).modelMode
        ? metadata?.currentModelCode : null;
    const modelKey = nativeSelection ?? (independentAcp ? session?.modelMode ?? metadata?.currentModelCode ?? 'default' : explicitModelMode && !sessionFollowsLatest
        ? explicitModelMode
        : resolveDefaultModelMode(sessionFollowsLatest ? undefined : agentDefaultOverrides, flavor, modelMetadata, { table: latestTable, machine: launcherContext, longContextOptOut }));
    const resolvedDefaultModel = metadata?.defaultModelCode
        ?? (modelKey === 'default' ? usage?.model : undefined);
    const defaultModelLabel = resolvedDefaultModel
        ? t('session.chat.defaultModelResolved', { model: compactResolvedModelCode(resolvedDefaultModel) })
        : t('session.chat.defaultModelUnknown');
    // B-688: the session machine's custom models (its harness config files) join the picker.
    const configMachineId = metadata?.machineId ?? '';
    const configMachine = useMachine(configMachineId);
    const targetMachine = sessionMachineName(configMachine, metadata?.host);
    const targetFolder = metadata?.path?.split(/[\\/]/).filter(Boolean).pop() ?? metadata?.path;
    const destination = [targetMachine, targetFolder].filter(Boolean).join(' · ');
    // B-850c: this session's account (rows in the run-setup panel, API account models).
    const sessionAccount = useSessionAccount(sessionId, configMachine);
    const configHarness = independentAcp ? null : harnessForFlavor(flavor);
    const canConfigureModels = !!configMachineId && !!configHarness && !!configMachine;
    const customModels = useCustomPickerModels(configMachineId, configHarness);
    // B-893: names typed into the picker (Claude / Codex), remembered per agent in this browser.
    const typedModelAgent = configHarness === 'claude' || configHarness === 'codex' ? configHarness : null;
    const recentTypedModels = useRecentCustomModels(typedModelAgent);
    const [modelEditorOpen, setModelEditorOpen] = useState(false);
    // B-851b: a fork without its own catalog yet borrows its parent's (same machine + agent).
    const parentMetadata = useSession(metadata?.models?.length ? '' : metadata?.parentSessionId ?? '')?.metadata;
    const catalogMetadata = forkCatalogSource(metadata, parentMetadata);
    // B-968: the gateway models drop out where the account is known to be Anthropic's own.
    const modelAccount = session ? sessionClaudeAccount(sessionAccount.facts) : pending?.account;
    const baseModels = localizeModelNames(flavor, withGatewayModelsFor(session ? getAvailableModels(flavor, catalogMetadata, t as any) : getLauncherModelModes(flavor, launcherCatalogs, t as any, latestTable), modelAccount), t);
    // B-849a: a draft resolves right away for its machine; one whose CLI cannot
    // report what follow-latest runs says so instead of naming a guess.
    const followState = followLatestState(latestResolution, !!session, { runFactsUnknown: !session && !launcherReportsRunFacts(flavor, launcherContext) });
    const catalogModels = session ? catalogMetadata?.models : launcherCatalogs[0]?.models;
    const resolvedModelOf = (key: string) => catalogModels?.find((model) => model.code === key)?.resolvedModel ?? null;
    // 「本机配置」 names a model only from wrapper facts. Codex: the machine's
    // config / default. Claude (B-849a2): its settings.json model is not
    // reported yet, so only what a session on this entry really runs (1M too);
    // mid-session it is not pickable — no model sent keeps the current one.
    const claudeMachineConfig = !independentAcp && normalizeAgentKey(flavor) === 'claude'
        ? claudeMachineConfigEntry({ inSession: !!session, selectedKey: explicitModelMode, configuredModel: session ? metadata?.configuredModel : launcherContext?.configuredModel, running: metadata?.currentModelCode, liveSwitch: metadata?.capabilities?.includes(CLAUDE_CONFIG_MODEL_CAPABILITY) === true })
        : null;
    const machineConfigId = claudeMachineConfig
        ? claudeMachineConfig.model
        : (metadata?.configuredModel ?? metadata?.defaultModelCode ?? null);
    const namedModels = baseModels.filter((option) => option.key !== 'default' && option.key !== LATEST_MODEL_MODE);
    const nameOfBaseModel = (id: string) => (namedModels.find((option) => option.key === id) ?? namedModels.find((option) => resolvedModelOf(option.key) === id))?.name ?? compactResolvedModelCode(id);
    const nameOfModel = (id: string) => id.endsWith(LONG_CONTEXT_SUFFIX)
        ? `${nameOfBaseModel(id.slice(0, -LONG_CONTEXT_SUFFIX.length))} · ${t('session.chat.modelPicker.longContext')}`
        : nameOfBaseModel(id);
    const machineConfigName = machineConfigId ? t('session.chat.machineConfigModel', { model: nameOfModel(machineConfigId) }) : t('session.chat.machineDefaultModel');
    // B-971b: a wrapper that says config/read failed is not too old — the label says the config failed.
    const configReadFailed = !!session && normalizeAgentKey(flavor) === 'codex' && !!readCodexConfigReadError(metadata?.configReadError);
    // B-971: on an account the reported model is the account's, not the machine config's.
    const followName = followState.kind === 'machineConfig'
        ? t(session && sessionAccount.facts?.profile ? 'session.chat.followAccountModel' : 'session.chat.followMachineConfig', { model: nameOfModel(followState.model) })
        : followState.kind === 'latest'
            ? t('session.chat.followLatestOption', { model: followState.model.endsWith(LONG_CONTEXT_SUFFIX) ? nameOfModel(followState.model) : baseModels.find((option) => option.key === followState.model)?.name ?? followState.label ?? followState.model })
            : followState.kind === 'machineDefault'
                ? t(configReadFailed ? 'session.chat.followConfigReadFailed' : 'session.chat.followLatestUpgradeCli')
                : t('session.chat.followLatestDepends');
    const pickedModels = withCustomModels(
        offersFollowLatest
            ? withFollowLatestOption(baseModels, {
                flavor,
                follow: { name: followName, description: t(followLatestDescriptionKey(followState, { configReadFailed })) },
                latestModel: followEntryModel(followState),
                selectedKey: followingLatest ? LATEST_MODEL_MODE : modelKey,
                followsMachineConfig: followState.kind === 'machineConfig',
                machineDefault: claudeMachineConfig && !claudeMachineConfig.selectable
                    ? { name: machineConfigName, description: t('session.chat.machineDefaultModelMidSession'), disabled: true }
                    : { name: machineConfigName, description: t(normalizeAgentKey(flavor) === 'claude' ? 'session.chat.machineDefaultModelDescription' : 'session.chat.machineDefaultModelDescriptionOther') },
            })
            : relabelDefaultModel(baseModels, defaultModelLabel),
        offersFollowLatest ? customModelsBesideFollow(customModels, followEntryModel(followState), followingLatest ? LATEST_MODEL_MODE : modelKey) : customModels,
        t('modelConfig.customModelDescription'),
    );
    const typedModels = recentTypedModels.filter((key) => !pickedModels.some((option) => option.key === key));
    const withTypedModels = withCustomModels(pickedModels, typedModels, t('session.chat.modelPicker.customRecent'));
    // B-849a: newest per family up top, 1M as a switch, the rest under 「更多模型」, our own descriptions.
    // B-893: plus the plain id of a `[1m]`-only catalog entry (Fable) and Codex's gpt-6 generation.
    const runnableModels = catalogModels?.length
        ? catalogRunnableKeys(normalizeAgentKey(flavor), catalogModels.map((model) => model.code), { claudeOpus55: !session || supportsClaudeOpus55(metadata), claudeFable52: !session || supportsClaudeFable52(metadata), claudeSonnet55: !session || supportsClaudeSonnet55(metadata), claudeHaiku55: !session || supportsClaudeHaiku55(metadata) })
        : null;
    // B-893: a gpt-6 model this machine's Codex does not bundle stays listed, marked.
    const codexVersion = normalizeAgentKey(flavor) !== 'codex' ? null
        : session ? readAgentVersions(configMachine?.daemonState)?.agents.find((entry) => entry.id === 'codex')?.installed ?? null
            : launcherContext?.agentVersion ?? null;
    const catalogCodes = catalogModels?.length ? new Set(catalogModels.map((model) => model.code)) : null;
    // B-894b: rows B-893 marks as needing a newer Codex get 「更新」 beside them.
    const codexGatedKeys = new Set<string>();
    // B-978: the machine's pi list came from models.json (pi could not list its
    // registry) — pi's built-in providers are missing, so the default row says so.
    const piPartialList = !session && isPiAgent(flavor) && isPartialPiCatalog(launcherCatalogs[0]);
    const listedModels = localizeModelDescriptions(flavor, withLongContextTwins(flavor, withTypedModels, t('session.chat.modelPicker.longContext')), {
        resolved: resolvedModelOf,
        keep: new Set([LATEST_MODEL_MODE, 'default', ...customModels, ...typedModels]),
        runnable: runnableModels,
        translate: t,
    }).map((option) => {
        const gate = normalizeAgentKey(flavor) === 'codex' ? codexModelGate(option.key, { catalogCodes, agentVersion: codexVersion }) : null;
        if (gate) codexGatedKeys.add(option.key);
        if (piPartialList && option.key === 'default') return { ...option, description: t('session.chat.modelPicker.piPartialList') };
        return gate ? { ...option, description: t('session.chat.modelPicker.codexNeedsUpdate', { version: gate.since }) } : option;
    });
    // B-849b2 (QA28 P2-3): a model the picker does not list is shown as itself
    // (what is sent and run), 「未知模型」 when the wrapper's catalog lacks it.
    const models = withSelectedModelEntry(listedModels, sessionFollowsLatest ? null : explicitModelMode, (id) => {
        const base = id.endsWith(LONG_CONTEXT_SUFFIX) ? id.slice(0, -LONG_CONTEXT_SUFFIX.length) : id;
        const known = !catalogModels?.length || catalogModels.some((model) => model.code === base || model.resolvedModel === base);
        return known
            ? { name: nameOfModel(id), description: null }
            : { name: t('session.chat.modelPicker.unknownModel', { model: id }), description: t('session.chat.modelPicker.unknownModelHint') };
    });
    const isGemini = normalizeAgentKey(flavor) === 'gemini';
    const geminiLegacyReadOnly = isGemini && !!session && (!canSetGeminiModel(metadata) || !metadata?.models?.length);
    const permModes = getAvailablePermissionModes(flavor, metadata, t as any).filter(mode =>
        isLegacyMessageMode(mode.key) || (metadata?.capabilities?.includes(ACP_SESSION_MODE_CAPABILITY)
            && metadata.operatingModes?.some(option => option.code === mode.key)));
    const isCodex = normalizeAgentKey(flavor) === 'codex';
    // B-975: a Codex draft judges levels by the machine's own catalog; one that
    // cannot tell its model yet gives no verdict (the landing re-checks).
    // B-978: a pi draft does the same — its models and thinking levels come from
    // the machine's `pi --list-models` table before any pi session exists.
    const piDraftCatalog = !session && isPiAgent(flavor) && launcherCatalogs[0]?.models?.length
        ? { ...launcherCatalogs[0], thoughtLevels: piDraftThoughtLevels(launcherCatalogs[0], modelKey ?? 'default') } as unknown as typeof metadata
        : null;
    const draftCatalog = piDraftCatalog ?? (isCodex && !session && launcherCatalogs[0]?.models?.length
        ? { flavor: launcherCatalogs[0].flavor, models: launcherCatalogs[0].models, defaultModelCode: launcherContext?.configuredModel ?? undefined, codexContextWindows: launcherCatalogs[0].codexContextWindows } as unknown as typeof metadata
        : metadata);
    const listedEfforts = getEffortLevelsForModel(flavor, modelKey ?? 'default', draftCatalog);
    const accountEffort = getAgentDefaultOverride(agentDefaultOverrides, flavor).effortLevel;
    const runSettings = { agentDefaultOverrides, claudeLongContextOptOut: longContextOptOut };
    const codexSendEffort = isCodex && session ? resolveMessageModeMeta(session, runSettings, latestTable).effort : undefined;
    const draftEffort = isCodex && pending ? pending.effortLevel ?? accountEffort : undefined;
    const draftModelUnknown = isCodex && !session && (modelKey ?? 'default') === 'default' && !launcherContext?.configuredModel;
    const unjudgedEffort = draftModelUnknown ? draftEffort : session && isCodex && !metadata?.models?.length ? codexSendEffort : undefined;
    const efforts = unjudgedEffort && !listedEfforts.some((option) => option.key === unjudgedEffort)
        ? [...listedEfforts, { key: unjudgedEffort, name: unjudgedEffort }]
        : listedEfforts;
    const permKey = (pending ? pending.permissionMode : session?.permissionMode) ?? (independentAcp ? metadata?.currentOperatingModeCode ?? '' : agentDefaults.permissionMode);
    const effortKey = (pending ? pending.effortLevel : runSession?.effortLevel) ?? agentDefaults.effortLevel;
    // claude-ish flavors (incl. no flavor) support the explicit「默认」effort
    const isClaudeFlavor = !independentAcp && normalizeAgentKey(flavor) === 'claude';
    // pi (flavor 'acp') is its own agent key (B-370) but shares two Claude traits: the
    // CLI publishes the permission mode really in effect (metadata.permissionMode,
    // B-350) and the model really running (metadata.currentModelCode, B-362), so the
    // honesty subtitles below apply to both. Live permission RPC / the explicit
    // 「default」 effort option stay Claude-only; Steer is Claude's and (B-628) Codex's,
    // each behind its own capability (steerSupport.ts).
    // B-969: a dsh (and agy) wrapper publishes the mode it enforces as well (file-backed, like pi).
    const publishesModeFacts = isClaudeFlavor || isPiAgent(flavor) && !independentAcp || flavor === 'dsh' || flavor === 'agy';
    const interruptsTurn = flavor === 'dsh' || flavor === 'agy';
    const interveneLabel = interruptsTurn ? t('session.chat.queueInterrupt') : t('session.chat.queueIntervene');
    const supportsSteer = wrapperSupportsSteer(flavor, metadata?.capabilities)
        && session?.agentState?.controlledByUser === false;
    const supportsLivePermissionMode = shouldApplyPermissionModeLive({
        isClaude: isClaudeFlavor,
        isDsh: flavor === 'dsh',
        isAgy: flavor === 'agy',
        isWorking: isWorking || hasPendingPermission,
        isRemote: session?.agentState?.controlledByUser === false,
        isOnline: session?.presence === 'online',
        capabilities: metadata?.capabilities,
    });
    const effectiveModelCode = modelKey === 'default'
        ? metadata?.defaultModelCode ?? metadata?.currentModelCode
        : modelKey;
    const backendDefaultEffort = catalogMetadata?.models?.find((model) => model.code === effectiveModelCode)?.defaultReasoningEffort;
    // B-849a: named stops; Claude's 「自动」 names the level only when the catalog
    // says it. Claude Code's own default differs per model and per machine
    // settings (probed 2026-10-31, CC 2.1.304: Opus 5.5 / Sonnet 5.5 → medium,
    // Fable 5.1 → high, a `modelSettings.effortLevel` wins), so no guess.
    // QA26 P2-5: Codex's 「自动」 only where it is true — a draft with no account
    // level: a new wrapper starts every thread at medium. In a session the
    // wrapper reports the level it runs (no level sent keeps it), so that shows.
    const codexDraftAuto = normalizeAgentKey(flavor) === 'codex' && !session
        && getAgentDefaultOverride(agentDefaultOverrides, flavor).effortLevel == null;
    const effortOptions = efforts.length === 0 ? [] : isClaudeFlavor
        ? [{ key: EFFORT_DEFAULT_KEY, name: autoEffortName(backendDefaultEffort, t), description: t('session.chat.effortAutoHint') }, ...namedEffortOptions(efforts, t)]
        : codexDraftAuto
            ? [{ key: EFFORT_DEFAULT_KEY, name: autoEffortName(CODEX_WRAPPER_START_EFFORT, t), description: t('session.chat.effortAutoHintCodex') }, ...namedEffortOptions(efforts, t)]
            : acpReset ? [{ key: EFFORT_DEFAULT_KEY, name: t('session.chat.acpInitialEffort'), description: t('session.chat.acpInitialEffortHint') }, ...namedEffortOptions(efforts.filter(e => e.key !== EFFORT_DEFAULT_KEY), t)]
            : namedEffortOptions(efforts, t);
    const selectedEffortKey = isClaudeFlavor
        ? selectDisplayedEffortKey(effortOptions, [effortKey, metadata?.currentThoughtLevelCode, backendDefaultEffort, EFFORT_DEFAULT_KEY])
        : selectDisplayedEffortKey(effortOptions, [
            // B-975: the picker shows exactly what the next message sends.
            codexSendEffort,
            pending ? pending.effortLevel : runSession?.effortLevel,
            getAgentDefaultOverride(agentDefaultOverrides, flavor).effortLevel,
            metadata?.currentThoughtLevelCode,
            isPiAgent(flavor) ? metadata?.currentOperatingModeCode : undefined,
            // B-849a: the Codex wrapper starts every thread at its own level
            // (medium), not the catalog's default — an old wrapper that does not
            // report its level shows none rather than that guess.
            normalizeAgentKey(flavor) === 'codex' ? undefined : backendDefaultEffort,
            codexDraftAuto ? EFFORT_DEFAULT_KEY : undefined,
            isCodex && !session ? CODEX_WRAPPER_START_EFFORT : undefined,
            normalizeAgentKey(flavor) === 'agy' ? agentDefaults.effortLevel : undefined,
        ]);
    // B-977: Codex 「上下文」 — only for a model the wrapper reports as able to run larger.
    // B-977d: a run pick like model / effort — a local pick is pending (and sent with
    // every message) until the wrapper reports it; then the report is the truth.
    const contextModelId = isCodex ? (codexContextModelOf(metadata, modelKey) ?? launcherContext?.configuredModel) : undefined;
    const contextChoices = isCodex
        ? codexContextOptions(isCodex && !session ? draftCatalog : metadata, contextModelId)
        : null;
    const contextOptions = contextChoices ? namedContextOptions(contextChoices, t) : [];
    const contextKey = contextOptions.length === 0 ? null
        : resolveCodexContextMode(isCodex && !session ? draftCatalog : metadata, pending ? pending.contextMode : runSession?.contextMode, getAgentDefaultOverride(agentDefaultOverrides, flavor).contextMode, pending ? undefined : getRunPickBase(sessionId, 'context'));
    const setContext = (key: string) => {
        setMode('updateSessionContextMode', 'contextMode', key);
    };
    // B-975: a level this model cannot run is said before the send, with the levels it can.
    const effortDowngrade = !isCodex || efforts.length === 0 ? null
        : session ? codexEffortDowngrade(session, runSettings, latestTable)
            : draftEffort && !efforts.some((option) => option.key === draftEffort) ? { requested: draftEffort, actual: selectedEffortKey === EFFORT_DEFAULT_KEY ? CODEX_WRAPPER_START_EFFORT : selectedEffortKey } : null;
    const effortModelId = modelKey && modelKey !== 'default' ? modelKey : metadata?.currentModelCode ?? metadata?.defaultModelCode ?? launcherContext?.configuredModel;
    const effortNotice = effortDowngrade ? t('session.chat.effortUnsupported', {
        model: effortModelId ? nameOfModel(effortModelId) : t('session.chat.effortThisModel'),
        level: effortLevelName(effortDowngrade.requested, effortDowngrade.requested, t),
        actual: effortDowngrade.actual ? effortLevelName(effortDowngrade.actual, effortDowngrade.actual, t) : t('session.chat.effortAutoPlain'),
        options: namedEffortOptions(efforts, t).map((option) => option.name).join(' / '),
    }) : null;
    // B-362: intent → running model (ACP runners publish it) → first option; never show
    // a model the session is not on just because the default key is not in the list.
    const displayedModelKey = selectDisplayedModelKey({
        selectedKey: followingLatest ? LATEST_MODEL_MODE : modelKey,
        running: metadata?.currentModelCode,
        optionKeys: models.map((option) => option.key),
    });
    const laidOut = layoutModelPicker(models, {
        flavor,
        selectedKey: displayedModelKey,
        followModel: offersFollowLatest ? followEntryModel(followState) : null,
        resolved: resolvedModelOf,
        runnable: runnableModels,
        customKeys: [...customModels, ...typedModels],
    });
    // B-908: Claude Code runs the selection at 1M whatever the switch says — show it on, locked.
    const switchModel = displayedModelKey === LATEST_MODEL_MODE ? followEntryModel(followState) : displayedModelKey;
    const switchLocked = !!session && !!laidOut.longContext && longContextLocked({
        flavor,
        selectedModel: switchModel ? (resolvedModelOf(switchModel.replace(/\[1m\]$/, '')) ?? switchModel) : null,
        running: metadata?.currentModelCode,
        contextWindow: metadata?.currentContextWindow,
        capabilities: metadata?.capabilities,
    });
    const pickerLayout = switchLocked && laidOut.longContext ? { ...laidOut, longContext: { ...laidOut.longContext, on: true, locked: true } } : laidOut;
    // B-849a: an old CLI's Codex/Gemini wrapper does not report its machine
    // config model, so what follow-latest runs there is unknown — say that.
    const runFactsUnknown = offersFollowLatest && followState.kind === 'machineDefault' && displayedModelKey === LATEST_MODEL_MODE;
    // B-971: say who chose the model — a pinned new-session default is named as
    // such, and when it hides a model this machine's Codex config pins, the
    // picker says so and offers the config back (for this session only).
    const modelSource = codexModelSource({
        flavor,
        explicitModelMode,
        defaultModelMode: getAgentDefaultOverride(agentDefaultOverrides, flavor).modelMode,
        configuredModel: session ? metadata?.configuredModel : launcherContext?.configuredModel,
        onAccount: !!(session && sessionAccount.facts?.profile),
    });
    const newSessionDefaultLabel = modelSource.kind === 'newSessionDefault' && displayedModelKey === modelSource.model
        ? t('session.chat.newSessionDefaultModel', { model: nameOfModel(modelSource.model) })
        : undefined;
    const configOverriddenNotice = modelSource.kind === 'newSessionDefault' && modelSource.overriddenConfig && offersFollowLatest
        ? {
            text: t('session.chat.modelPicker.configOverridden', { model: nameOfModel(modelSource.overriddenConfig) }),
            extra: <button type="button" className="me-link" data-use-machine-config onClick={() => setMode('updateSessionModelMode', 'modelMode', LATEST_MODEL_MODE)}>{t('session.chat.modelPicker.useMachineConfig')}</button>,
        }
        : undefined;
    // B-971b: a 0.2.227+ wrapper also reports this machine's own config model
    // and why config/read failed — an account session says the account's
    // model replaces the config's; a failed read says why and how to fix it.
    const configNotice = session ? codexConfigNotice({
        source: modelSource,
        configuredModel: metadata?.configuredModel,
        machineConfigModel: metadata?.machineConfigModel,
        configReadError: metadata?.configReadError,
    }) : null;
    const machineConfigNotice = configNotice?.kind === 'configReadFailed'
        ? {
            text: t('session.chat.modelPicker.configReadFailed', { reason: configNotice.reason }),
            extra: configNotice.legacyProfile ? <span data-config-fix>{t('session.chat.modelPicker.configLegacyProfileFix', { profile: configNotice.legacyProfile })}</span> : undefined,
        }
        : configNotice?.kind === 'accountOverridesConfig'
            ? { text: t('session.chat.modelPicker.configAccountOverrides', { machine: nameOfModel(configNotice.machineModel), account: nameOfModel(configNotice.accountModel) }) }
            : undefined;
    const upgradeMachineId = metadata?.machineId ?? pending?.machineId;
    // B-850c: 账号 on top of the panel; switching restarts in place (confirm says
    // so). An API account pins its model: the list is that account's models and
    // a pick re-binds with it.
    const accountFacts = session ? sessionAccount.facts : null;
    const accountSection = accountFacts ? buildAccountSection(accountFacts, t, {
        openSettings: sessionAccount.openSettings,
        openMachine: sessionAccount.openMachine,
    }) : null;
    const chooseAccount = (key: string) => {
        if (!accountFacts?.state) return;
        const target = key === MACHINE_LOGIN_KEY ? null : accountFacts.state.accounts.find((account) => account.id === key);
        if (target === undefined) return;
        void switchSessionAccount({ sessionId, facts: accountFacts, target, working: isWorking }, t);
    };
    const apiAccount = sessionApiModels(accountFacts);
    const apiModelOptions = apiAccount ? apiAccount.models.map((id) => ({ key: id, name: id, description: null })) : null;
    const accountPrefix = sessionAccount.restarting
        ? t('accounts.restartingTo', { label: sessionAccount.restarting.label ?? t('accounts.machineLogin') })
        : accountFacts?.profile ? `${accountFacts.profile.status === 'unavailable' ? '⚠ ' : ''}${accountFacts.profile.label}` : undefined;
    // B-262 A4: honest subtitle — what the CLI has confirmed vs. what we intend.
    const permissionDisplayState = publishesModeFacts
        ? derivePermissionModeDisplay({
            displayed: permKey,
            published: metadata?.permissionMode,
            dangerouslySkipPermissions: metadata?.dangerouslySkipPermissions,
            intentSource: resolveIntentSource({
                published: metadata?.permissionMode,
                local: session?.permissionMode,
                override: getAgentDefaultOverride(agentDefaultOverrides, flavor).permissionMode,
            }),
            busy: permissionModeBusy,
        })
        : 'confirmed';
    const permissionSubtitle = !session ? undefined : (() => {
        switch (permissionDisplayState) {
            case 'confirmed': return undefined;
            case 'pending': return t('session.chat.permissionModeState.pending');
            case 'conflict': return t('session.chat.permissionModeState.conflict', { mode: metadata?.permissionMode ?? '?' });
            case 'startup-yolo': return t('session.chat.permissionModeState.startupYolo');
            case 'unconfirmed-intent': return t('session.chat.permissionModeState.unconfirmedIntent');
            case 'unconfirmed-guess': return t('session.chat.permissionModeState.unconfirmedGuess');
            case 'unconfirmed-other': return t('session.chat.permissionModeState.unconfirmedOther');
        }
    })();
    // B-292: the selector value is client intent and flips on tap; this is the
    // only thing on screen that reports what the agent is actually running.
    // B-844d: Codex reports its thread's real model; say so when the selection differs.
    const codexRunning = normalizeAgentKey(flavor) === 'codex'
        ? deriveCodexRunningModel({
            stickyModel: metadata?.stickyModel,
            running: metadata?.currentModelCode,
            intended: followingLatest
                ? ('model' in followState ? followState.model : metadata?.defaultModelCode)
                : modelKey === 'default' ? metadata?.defaultModelCode : modelKey,
        })
        : undefined;
    const modelSubtitle = codexRunning
        ? t('session.chat.modelRunningOther', { model: compactResolvedModelCode(codexRunning) })
        : (() => {
            // B-849a: only when it differs from the entry on screen, and said in words.
            const running = deriveRunningModelSubtitle({ isClaude: publishesModeFacts, selectedKey: modelKey, running: metadata?.currentModelCode });
            // B-908: system/init drops `[1m]` — running claude-fable-5-2 on a claude-fable-5-2[1m] pick is the same model.
            const sameModel = !!metadata?.currentModelCode && metadata.currentModelCode.replace(/\[1m\]$/, '') === modelKey.replace(/\[1m\]$/, '');
            return running && !sameModel ? t('session.chat.modelRunning', { model: running }) : undefined;
        })();
    // B-908: the closed entry names what the wrapper reports running (「Fable 5.2 · 1M」) once it runs the selection.
    const runningTriggerModel = isClaudeFlavor && session && !apiModelOptions
        ? runningModelForTrigger({
            running: metadata?.currentModelCode,
            contextWindow: metadata?.currentContextWindow,
            intended: followingLatest ? followEntryModel(followState) : modelKey === 'default' ? metadata?.defaultModelCode : modelKey,
            resolve: resolvedModelOf,
        })
        : undefined;
    const runningTriggerLabel = runningTriggerModel ? claudeRunningModelLabel(runningTriggerModel, nameOfBaseModel) : undefined;
    const modelOptionKeys = new Set(models.map((option) => option.key));
    const pickModelRow = (key: string) => longContextRowPick(key, { flavor, optionKeys: modelOptionKeys, optOut: longContextOptOut, unsupported: longContextRefused });
    const rememberLongContext = (on: boolean) => {
        if (!isClaudeFlavor || longContextOptOut === !on) return;
        sync.applySettings({ claudeLongContextOptOut: !on });
    };
    // context meter — always visible when we have a usage snapshot.
    const context = composerContextUsage(isPiAgent(flavor), session?.agentState?.contextUsage, usage, metadata?.currentModelCode, metadata?.currentContextWindow, normalizeAgentKey(flavor) === 'codex' ? sessionCodexContext(session) : sessionDshContext(session));
    const contextKnown = context.tokens !== null;
    const contextSize = context.tokens ?? 0;
    const contextWindow = context.window;
    const percentUsed = contextKnown ? contextPercentOf(contextSize, contextWindow) : null;
    const contextTokens = contextKnown ? `${isPiAgent(flavor) ? '≈' : ''}${formatTokens(contextSize)}` : '—';
    const contextTotal = contextWindow === null ? null : formatTokens(contextWindow);
    const meterTone = percentUsed === null ? 'ok' : percentUsed >= 95 ? 'crit' : percentUsed >= 90 ? 'warn' : 'ok';
    // B-727: say where the denominator came from when it is not the agent's own number.
    const windowNote = !context.estimated ? null
        : context.windowSource === 'unknown' ? t('session.chat.contextWindowUnknown')
        : context.windowSource === 'inferred' ? t('session.chat.contextWindowInferred') : null;
    const meterTitle = `${contextWindow === null ? contextSize.toLocaleString() : `${contextSize.toLocaleString()} / ${contextWindow.toLocaleString()}`} tokens${windowNote ? ` · ${windowNote}` : ''}`;
    const showQuickCompact = canShowQuickCompact({
        pending: Boolean(pending),
        online: session?.presence === 'online',
        gate,
        support: compactSupport(session),
        contextKnown,
        contextSize,
    });

    // grow textarea — 收起时按内容自适应，展开时直接占满 ~60% 视口；不能只
    // 提高 max-height，否则空/短输入点击展开后没有任何视觉反馈（B-217）。
    const resizeTextarea = useCallback(() => {
        const ta = taRef.current;
        if (!ta) return;
        const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
        const cap = composerHeightCap(expanded, viewportHeight);
        ta.style.maxHeight = `${cap}px`;
        ta.style.height = 'auto';
        ta.style.height = `${composerTextareaHeight(
            expanded,
            ta.scrollHeight,
            viewportHeight,
            IS_COARSE_POINTER ? COMPOSER_MOBILE_MIN_HEIGHT : 0,
        )}px`;
    }, [expanded]);

    useLayoutEffect(() => {
        resizeTextarea();
    }, [text, resizeTextarea]);

    // window.resize 覆盖桌面窗口；visualViewport.resize 覆盖移动端软键盘和
    // 浏览器 chrome 改变可用高度。两者可能同时触发，写同一确定值是幂等的。
    useEffect(() => {
        const viewport = window.visualViewport;
        window.addEventListener('resize', resizeTextarea);
        viewport?.addEventListener('resize', resizeTextarea);
        return () => {
            window.removeEventListener('resize', resizeTextarea);
            viewport?.removeEventListener('resize', resizeTextarea);
        };
    }, [resizeTextarea]);

    // 展开/收起切换：同一个 textarea，不做 modal；把焦点还给输入框（与
    // insertPreset 的 rAF refocus 手法一致），点按钮不丢焦点。
    const toggleExpanded = () => {
        setExpanded((v) => !v);
        requestAnimationFrame(() => taRef.current?.focus());
    };

    // B-577: a selection quote goes where the caret is — but only once the
    // textarea has been focused in this mount; before that its selection
    // offsets say nothing about where the user was writing, so append.
    const caretKnownRef = useRef(false);
    useEffect(() => {
        const ta = taRef.current;
        if (!ta) return;
        const onFocus = () => { caretKnownRef.current = true; };
        ta.addEventListener('focus', onFocus);
        return () => ta.removeEventListener('focus', onFocus);
    }, []);
    useEffect(() => onMessageQuote(sessionId, (quote, mode) => {
        const ta = taRef.current;
        if (mode === 'cursor' && ta && caretKnownRef.current) {
            const next = insertMessageQuoteAt(draftRef.current, quote, ta.selectionStart, ta.selectionEnd);
            draftRef.current = next.text;
            setText(next.text);
            requestAnimationFrame(() => {
                const el = taRef.current;
                if (!el) return;
                el.focus();
                el.setSelectionRange(next.caret, next.caret);
            });
            return;
        }
        setText((current) => appendMessageQuote(current, quote));
        requestAnimationFrame(() => taRef.current?.focus());
    }), [sessionId]);

    // B-929: files returned from a pending first message. Left drafts keep their own stash key.
    useEffect(() => onComposerRestoreFiles(sessionId, (items) => restore(items)), [sessionId, restore]);
    // B-513: a failed message taken back from the transcript.
    useEffect(() => onComposerRestore(sessionId, (restored, mode) => {
        const next = mode === 'append' ? mergeComposerDraft(draftRef.current, restored) : mergeRestoredDraft(restored, draftRef.current);
        draftRef.current = next;
        setText(next);
        requestAnimationFrame(() => taRef.current?.focus());
    }), [sessionId]);

    // An idle tab must not save its stale copy over another tab on hide or
    // pagehide. All save paths compare the latest text with this tab's last
    // local save. The lookup preference can change after mounting.
    const lookupEnabled = useRef(lookup.enabled);
    lookupEnabled.current = lookup.enabled;
    const pendingRef = useRef(pending);
    pendingRef.current = pending;
    const flushDraft = () => {
        if (pendingRef.current?.isGone?.()) return;
        const next = codeQuery(draftRef.current, !lookupEnabled.current) ? '' : draftRef.current;
        saveDraft(sessionId, next);
    };
    useEffect(() => {
        const id = setTimeout(flushDraft, 400);
        return () => clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- flushDraft reads refs
    }, [text, sessionId, lookup.enabled]);

    // Route switches remount the composer by session id. Flush the latest
    // value before unmount so a sub-debounce draft stays with its own session.
    useEffect(() => () => {
        flushDraft();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- flushDraft reads refs
    }, [sessionId]);

    // B-315: a background auto-update reloads the page without unmounting
    // anything, so the cleanup above never runs. Register the same flush for
    // the update path to call on its way out.
    useEffect(() => registerDraftFlush(() => {
        flushDraft();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- flushDraft reads refs
    }), [sessionId]);

    const releaseQueuedAttachments = (item: QueuedMessage) => {
        for (const attachment of item.attachments ?? []) {
            if (attachment.uri?.startsWith('blob:')) URL.revokeObjectURL(attachment.uri);
        }
    };

    // B-283: `/btw` is a web command on Claude sessions. This is the ONLY exit
    // to the main conversation for queued items (auto-release, edit-and-save,
    // intervene, persisted-queue reload), so the routing lives here too.
    const routeBtw = (text: string): boolean => {
        if (!canOfferBtw(session)) return false;
        const btw = parseBtwCommand(text);
        if (!btw) return false;
        openBtwPanel(sessionId, btw.question);
        return true;
    };

    // B-915: `/wrapup` runs the built-in 收尾 turn (template + protocol tail),
    // `/handoff` opens the 交接给… dialog; neither literal reaches the agent.
    const routeBuiltinAction = (text: string): boolean => {
        if (!canOfferBuiltinActions(session)) return false;
        const action = parseBuiltinActionCommand(text);
        if (!action) return false;
        // Loaded on use: the action module reaches sync / restore / KV, which the composer's own tests stub piecemeal.
        void import('@/app/sessionWrapup').then((m) => {
            if (action === 'wrapup') void m.startWrapup(sessionId);
            else m.openHandoffDialog(sessionId);
        });
        return true;
    };

    const sendQueuedItem = async (item: QueuedMessage, delivery: 'queue' | 'steer' = 'queue') => {
        if (routeBtw(item.text)) {
            releaseQueuedAttachments(item);
            return;
        }
        if (routeBuiltinAction(item.text)) {
            releaseQueuedAttachments(item);
            return;
        }
        // Owner 10-30: a session that cannot compact gets Very Happy's answer, not the model's.
        const compact = parseCompactCommand(item.text);
        if (compact !== null && compactSupport(session) === 'unsupported') {
            toast.show(t('session.chat.compactUnsupported'), 'info');
            releaseQueuedAttachments(item);
            return;
        }
        if (compact !== null) item = { ...item, text: compact };
        await deliverQueuedMessage(() => sync.sendMessage(sessionId, item.text, {
            source: 'chat',
            delivery,
            attachments: item.attachments,
            modeMeta: item.modeMeta,
        }), () => releaseQueuedAttachments(item));
    };

    const doAbort = async (): Promise<AbortOutcome> => {
        if (aborting) return 'failed';
        setAborting(true);
        const started = Date.now();
        try {
            await sessionAbort(sessionId);
            return 'ok';
        } catch (error) {
            // B-320: never swallow. See ./abortOutcome.ts for why timeout and
            // failure must be told apart before they reach the user.
            return abortOutcomeForError(error);
        } finally {
            const elapsed = Date.now() - started;
            if (elapsed < 300) await new Promise((r) => setTimeout(r, 300 - elapsed));
            setAborting(false);
        }
    };

    /**
     * `request` (B-914): a draft card's 「发送」 — send exactly this text as the
     * user, leaving whatever is being typed (text, files, comments) in the
     * composer. Edited drafts still ride along (B-642). `onResult` reports
     * whether the message was accepted (sent or queued); not called = refused.
     */
    // B-975: never sent at another level than the one chosen without a yes; a yes
    // is the choice, so it is asked once per session. Cancel keeps the draft.
    const effortConfirmRef = useRef(false);
    const confirmEffort = async (): Promise<boolean> => {
        if (!effortDowngrade || !effortNotice) return true;
        if (effortConfirmRef.current) return false;
        effortConfirmRef.current = true;
        try {
            const actual = effortDowngrade.actual;
            const ok = await Modal.confirm(t('session.chat.effortConfirmTitle'), effortNotice, { confirmText: t('session.chat.effortConfirmSend', { level: actual ? effortLevelName(actual, actual, t) : t('session.chat.effortAutoPlain') }) });
            if (ok) setMode('updateSessionEffortLevel', 'effortLevel', actual ?? (pending ? null : EFFORT_PICK_AUTO));
            return ok;
        } finally {
            effortConfirmRef.current = false;
        }
    };

    const doSend = async (delivery: 'queue' | 'steer' = 'queue', request?: { text: string; source?: 'quick'; onResult: (accepted: boolean) => void }) => {
        const draft = request ? request.text : draftRef.current;
        if (!request && lookup.intercept) return lookup.lookup();
        const value = draft.trim();
        const sendFiles = !request && attachments.length > 0;
        // B-891: a send may be just the comments (no text). A pending session has no transcript to comment on.
        const notes = pending || request ? [] : getChatAnnotations(sessionId).filter((a) => a.body.trim());
        if ((!value && !sendFiles && notes.length === 0) || sendingRef.current || processingAttachments) return;
        if (pending && request) return;
        if (pending) {
            // B-516: no session yet — queue into the pending outbox. B-929: files
            // go with the text as one message (uploaded once the session is up);
            // `/btw` needs a live session. Every refusal says why — nothing is dropped.
            if (value && parseBtwCommand(value)) {
                toast.show(t('pendingSession.btwLater'), 'info');
                return;
            }
            if (value && parseBuiltinActionCommand(value)) {
                toast.show(t('wrapup.pendingSession'), 'info');
                return;
            }
            if (sendFiles && !supportsAttachments) {
                toast.show(t('pendingSession.attachmentsLater'), 'info');
                return;
            }
            // No await without a question: the send stays in the click stack (B-722).
            if (effortDowngrade && (!(await confirmEffort()) || draftRef.current !== draft)) return;
            const files = sendFiles ? take() : [];
            if (!pending.onSend(value, files)) {
                if (files.length > 0) restore(files);
                toast.show(pending.blockedHint ?? t('pendingSession.notAccepted'), 'info');
                return;
            }
            draftRef.current = '';
            setText('');
            saveDraft(sessionId, '', true);
            requestAnimationFrame(() => taRef.current?.focus());
            return;
        }
        if (!session) return;
        // B-283: `/btw [question]` opens the side-question panel and NEVER
        // reaches the main conversation (attachments stay in the composer).
        // Non-Claude sessions keep sending the text verbatim.
        // A draft-card request is 「发：…」 / 「Send it…」 — never /btw or /compact.
        if (routeBtw(value)) {
            setText('');
            draftRef.current = '';
            saveDraft(sessionId, '', true);
            return;
        }
        // B-915: `/wrapup` / `/handoff` never reach the conversation as text either.
        if (routeBuiltinAction(value)) {
            setText('');
            draftRef.current = '';
            saveDraft(sessionId, '', true);
            return;
        }
        // Owner 10-30: `/compact` goes as the bare command (canonical, without the
        // edited-drafts block) — anything around it turns it into chat — and a
        // session that cannot compact is told so here instead of by the model.
        // B-953: a Codex `/goal …` is a command the wrapper runs — sent bare like /compact
        // (a wrapper with codex-goal-v1 also has codex-compact-v1, so the guard below never refuses it).
        const compactCommand = parseCompactCommand(value) ?? (isGoalCommand(value) && goalSupport(session) === 'supported' ? value.trim() : null);
        // `/compact` stays the bare command; the comments wait for the next message.
        const attachedNotes = compactCommand !== null ? [] : notes;
        if (!value && !sendFiles && attachedNotes.length === 0) return;
        if (compactCommand !== null && compactSupport(session) === 'unsupported') {
            toast.show(t('session.chat.compactUnsupported'), 'info');
            return;
        }
        // B-953: on an older Codex wrapper `/goal` would reach the model as chat.
        if (isGoalCommand(value) && goalSupport(session) === 'unsupported') {
            toast.show(t('session.chat.goalUnsupported'), 'info');
            return;
        }
        if (effortDowngrade && compactCommand === null && (!(await confirmEffort()) || (!request && draftRef.current !== draft))) { request?.onResult(false); return; }
        // Captured BEFORE the async send: did the textarea own focus (⇒ the
        // soft keyboard was up) when the user hit send? On iOS, tapping a
        // button does NOT move focus off the textarea, so this stays true for
        // the normal "keyboard up, tap send" flow — and false when the user
        // had already put the keyboard away and taps send afterwards. In that
        // second case a refocus outside the gesture stack would NOT re-open
        // the keyboard but WOULD leave "focused textarea, no keyboard" — a
        // dead state where the next tap fires no focus event and the keyboard
        // can't be summoned. Mobile-only; desktop always refocuses.
        const hadFocus = !request && document.activeElement === taRef.current;
        // B-568: read before the send — sending may itself move the viewport.
        const softKeyboard = IS_COARSE_POINTER && hadFocus && isSoftKeyboardOpen({
            keyboardOpenAttr: taRef.current?.closest('[data-keyboard-open="true"]') != null,
            visualHeight: window.visualViewport?.height ?? null,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            screenWidth: window.screen?.width ?? 0,
            screenHeight: window.screen?.height ?? 0,
        });
        sendingRef.current = true;
        setSending(true);
        const createdAt = Date.now();
        // B-642: snapshot the pending edited drafts at submit time; they are
        // marked as seen by the model only once this submission is accepted.
        const attachedDrafts = compactCommand !== null ? [] : selectPendingDrafts(
            request?.source === 'quick' ? {} : useEditableDrafts.getState().drafts, sessionId,
        );
        const withNotes = composeAnnotatedMessage(attachedNotes, value, (lang ?? '').startsWith('zh') ? 'zh' : 'en', getStaleAnnotationIds(sessionId));
        const sendValue = compactCommand ?? appendEditedDrafts(withNotes, buildEditedDraftsBlock(attachedDrafts.map(({ rec }) => ({ title: rec.title, base: rec.base, text: rec.text }))));
        let takenAttachments: QueuedMessage['attachments'];
        let draftTaken = false;
        let queueOwnsItem = false;
        let outcome: SendOutcome = 'failed';
        try {
            // Take only this submission before yielding. The user may start a
            // new draft or attach another file while the request is in flight.
            takenAttachments = sendFiles ? take() : undefined;
            if (!request) {
                draftRef.current = '';
                setText('');
                draftTaken = true;
                // Clear the submitted draft in the same transaction. A late write
                // after the frame could overwrite a freshly remounted composer's
                // draft for this session.
                saveDraft(sessionId, '', true);
            }
            const makeItem = (): QueuedMessage => ({
                id: randomUUID(),
                text: sendValue,
                createdAt,
                modeMeta: resolveMessageModeMeta(storage.getState().sessions?.[sessionId] ?? session, storage.getState().settings),
                attachments: takenAttachments,
            });
            let serverSubmit: Promise<'queued' | 'unsupported'> | null = null;
            let serverItem: QueuedMessage | null = null;
            if (gate === 'restore-first' || (isWorking && delivery === 'queue')) {
                if (serverQueue && !takenAttachments) {
                    // B-509: durable from the server's acceptance on. B-722: the
                    // dock shows the row in this click stack (sending → server row,
                    // or failed / waiting-for-network with Retry), so the row —
                    // not the composer — owns the text from here on.
                    serverItem = makeItem();
                    serverSubmit = submitPrompt(sessionId, serverItem.text, serverItem.modeMeta);
                    queueOwnsItem = true;
                    // B-680: restore in parallel; the wrapper pops the queue once it is up.
                    if (gate === 'restore-first') void restoreSession(sessionId);
                } else {
                    // Queue ownership must transfer in the click stack: navigating
                    // away during the frame must not lose an accepted submission.
                    const next = [...queuedRef.current, makeItem()];
                    persistSessionQueue(sessionId, next);
                    queuedRef.current = next;
                    setQueued(next);
                    queueOwnsItem = true;
                }
            }
            if (!queueOwnsItem && !takenAttachments) {
                // B-722: a text-only send shows its bubble in this click stack
                // (sync.sendMessage applies it before any await); the bubble's
                // own send state is the feedback, so nothing waits for a frame.
                await sendQueuedItem(makeItem(), delivery);
                outcome = 'sent';
                return;
            }

            // A resolved promise / one rAF resumes before paint. Yield through
            // the frame instead, so busy is visible before relay/restore work.
            // The release effect also waits for this submission's feedback.
            await yieldForSendFeedback();

            if (serverSubmit && serverItem) {
                // B-654: its own name — shadowing `outcome` left the caret
                // decision below reading 'failed' after a successful enqueue.
                let enqueued: 'queued' | 'unsupported' | 'failed';
                try {
                    enqueued = await serverSubmit;
                } catch {
                    // The dock row shows the failure with Retry / Back to input.
                    enqueued = 'failed';
                }
                if (enqueued === 'unsupported') {
                    // Old server: this session falls back to the tab-local queue.
                    const next = [...queuedRef.current, serverItem];
                    persistSessionQueue(sessionId, next);
                    queuedRef.current = next;
                    setQueued(next);
                }
                outcome = 'queued';
                return;
            }

            if (queueOwnsItem) {
                // Its existing restore/idle gate owns eventual queue delivery.
                outcome = 'queued';
                if (gate === 'restore-first') void restoreSession(sessionId);
                return;
            }

            await sendQueuedItem(makeItem(), delivery);
            outcome = 'sent';
        } catch {
            // Preserve the exact failed draft and any text/files composed
            // meanwhile, including attachment-only sends and preflight errors.
            if (draftTaken && !queueOwnsItem) {
                const current = draftRef.current;
                const restoredDraft = mergeRestoredDraft(draft, current);
                draftRef.current = restoredDraft;
                setText(restoredDraft);
            }
            if (takenAttachments && !queueOwnsItem) restore(takenAttachments);
        } finally {
            // `queueOwnsItem` too: the server-queue branch assigns a block-scoped
            // `outcome`, so the outer one still reads 'failed' after a successful enqueue.
            if ((outcome !== 'failed' || queueOwnsItem) && attachedDrafts.length > 0) {
                markDraftsAttached(attachedDrafts.map(({ kvKey, rec }) => ({ kvKey, text: rec.text })));
            }
            // B-891: the comments now live in the sent/queued text; drop exactly those drafts.
            if ((outcome !== 'failed' || queueOwnsItem) && attachedNotes.length > 0) {
                removeChatAnnotations(sessionId, attachedNotes.map((a) => a.id));
            }
            sendingRef.current = false;
            setSending(false);
            request?.onResult(outcome !== 'failed' || queueOwnsItem);
            // B-568: a touch send that reached the agent puts the keyboard away;
            // queued/failed sends keep the B-114 rule (composerSendFocus.ts).
            const caret = focusAfterSend({ coarse: IS_COARSE_POINTER, hadFocus, softKeyboard, outcome });
            if (request) { /* B-914: a draft card's send leaves focus where it is */ }
            else if (caret === 'focus') requestAnimationFrame(() => taRef.current?.focus());
            else if (caret === 'blur') taRef.current?.blur();
        }
    };

    // B-914: a draft card's 「发送」 goes through this composer (draftSendRequest.ts).
    const doSendRef = useRef(doSend);
    doSendRef.current = doSend;
    useEffect(() => onDraftSendRequest(sessionId, async (text, source) => {
        let accepted = false;
        await doSendRef.current('queue', { text, source, onResult: (ok) => { accepted = ok; } });
        return accepted;
    }), [sessionId]);

    const interveneQueued = async (id: string) => {
        if (!supportsSteer || !isWorking || editingId === id || deliveryPhaseRef.current === 'intervening' || sendingRef.current) return;
        const index = queuedRef.current.findIndex((item) => item.id === id);
        if (index < 0) return;
        const item = queuedRef.current[index];
        deliveryPhaseRef.current = 'intervening';
        setInterveningId(id);
        setQueued((current) => removeQueuedMessage(current, id));
        try {
            await sendQueuedItem(item, 'steer');
            deliveryPhaseRef.current = 'waiting-start';
            waitingStartSinceRef.current = Date.now();
        } catch {
            deliveryPhaseRef.current = 'failed';
            setQueued((current) => [...current.slice(0, index), item, ...current.slice(index)]);
            toast.error(t('session.chat.queueDeliveryFailed'));
        } finally {
            setInterveningId(null);
        }
    };

    // B-509 server-queue actions. Steer = take the item off the server FIRST
    // (an item the wrapper already popped is a message now; steering it again
    // would run it twice), then send it into the live turn.
    const [serverBusyId, setServerBusyId] = useState<string | null>(null);
    const sendServerEntry = (entry: typeof serverQueueState.items[number], delivery: 'steer' | 'queue') =>
        takeQueuedPrompt(
            () => removePrompt(sessionId, entry.id),
            () => sync.sendMessage(sessionId, entry.text, { source: 'chat', delivery, modeMeta: entry.modeMeta }),
            () => {
                if (restoreToComposer(sessionId, entry.text)) return;
                const store = storage.getState();
                const current = store.sessions[sessionId]?.draft ?? loadSessionDrafts()[sessionId] ?? '';
                store.updateSessionDraft(sessionId, mergeRestoredDraft(entry.text, current));
            },
        );
    const interveneServerQueued = async (id: string) => {
        if (!supportsSteer || !isWorking || editingId === id || serverBusyId !== null || sendingRef.current) return;
        const entry = serverQueueState.items.find((item) => item.id === id);
        if (!entry) return;
        setServerBusyId(id);
        try {
            if (!await sendServerEntry(entry, 'steer')) toast.error(t('session.chat.queueCancelTooLate'));
        } catch {
            toast.error(t('session.chat.queueDeliveryFailed'));
        } finally {
            setServerBusyId(null);
        }
    };
    // B-722: a queue edit shows 保存中… → 已保存 (or 未保存 · 重试) on its row.
    const [queueSaves, setQueueSaves] = useState<Record<string, QueueSave>>({});
    const queueSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    const setQueueSave = (key: string, save: QueueSave | null) => {
        clearTimeout(queueSaveTimers.current[key]);
        delete queueSaveTimers.current[key];
        setQueueSaves((current) => {
            const next = { ...current };
            if (save) next[key] = save;
            else delete next[key];
            return next;
        });
        if (save?.state === 'saved') queueSaveTimers.current[key] = setTimeout(() => setQueueSave(key, null), QUEUE_SAVED_VISIBLE_MS);
    };
    useEffect(() => () => { for (const timer of Object.values(queueSaveTimers.current)) clearTimeout(timer); }, []);
    const saveServerEdit = async (id: string, text: string) => {
        const trimmed = text.trim();
        if (!trimmed) return;
        const key = `server:${id}`;
        // The row takes the new text at once (promptQueue.updateText); the editor closes.
        setEditingId(null);
        setQueueSave(key, { state: 'saving', text: trimmed });
        try {
            const updated = await updatePromptText(sessionId, id, trimmed);
            if (!updated) {
                setQueueSave(key, null);
                toast.error(t('session.chat.queueCancelTooLate'));
            } else setQueueSave(key, { state: 'saved', text: trimmed });
        } catch {
            setQueueSave(key, { state: 'failed', text: trimmed });
        }
    };
    const deleteServerQueued = async (id: string) => {
        setServerBusyId(id);
        try {
            await removePrompt(sessionId, id);
        } catch {
            toast.error(t('session.chat.queueCancelFailed'));
        } finally {
            setServerBusyId(null);
            if (editingId === id) setEditingId(null);
        }
    };
    const moveServerQueued = async (id: string, delta: -1 | 1) => {
        setServerBusyId(id);
        try {
            await movePrompt(sessionId, id, delta);
        } catch {
            toast.error(t('session.chat.queueEditFailed'));
        } finally {
            setServerBusyId(null);
        }
    };

    // B-509 review: a wrapper that never pops the queue (CLI rolled back but the
    // session's capability stayed; wrapper wedged) would leave prompts sitting
    // on the server forever while the agent shows idle. After 30 s of
    // 「idle + items」 the composer says so and offers to send the head now.
    const [serverQueueStale, setServerQueueStale] = useState(false);
    const serverQueueHasItems = serverQueue && serverQueueState.items.length > 0;
    useEffect(() => {
        if (!serverQueueHasItems || isWorking || gate === 'restore-first') {
            setServerQueueStale(false);
            return;
        }
        const timer = setTimeout(() => setServerQueueStale(true), PROMPT_QUEUE_STALE_MS);
        return () => clearTimeout(timer);
    }, [serverQueueHasItems, isWorking, gate, serverQueueState.items[0]?.id]);
    const sendServerHeadNow = async () => {
        const entry = serverQueueState.items[0];
        if (!entry || serverBusyId !== null || sendingRef.current) return;
        setServerBusyId(entry.id);
        try {
            // Off the server FIRST (a wrapper that wakes up must not run it too), then a plain send.
            if (!await sendServerEntry(entry, 'queue')) toast.error(t('session.chat.queueCancelTooLate'));
        } catch {
            toast.error(t('session.chat.queueDeliveryFailed'));
        } finally {
            setServerBusyId(null);
        }
    };

    // B-509: a session that just gained the server queue moves its tab-local
    // text items over once (attachment items stay local: not persisted anyway).
    useEffect(() => {
        if (!serverQueue || serverQueueState.status !== 'ready') return;
        const legacy = queuedRef.current.filter((item) => !item.attachments?.length);
        if (legacy.length === 0) return;
        void (async () => {
            for (const item of legacy) {
                try {
                    // The legacy item's id is the server localId: a second tab
                    // migrating the same item hits the idempotent path, not a duplicate.
                    if (await enqueuePrompt(sessionId, item.text, item.modeMeta, item.id) !== 'queued') return;
                } catch {
                    return;
                }
                setQueued((current) => removeQueuedMessage(current, item.id));
            }
        })();
    }, [serverQueue, serverQueueState.status, sessionId]);

    const deleteQueued = (id: string) => {
        const item = queuedRef.current.find((candidate) => candidate.id === id);
        if (item) releaseQueuedAttachments(item);
        if (deliveryPhaseRef.current === 'failed' && queuedRef.current[0]?.id === id) deliveryPhaseRef.current = 'idle';
        setQueued((current) => removeQueuedMessage(current, id));
        if (editingId === id) setEditingId(null);
    };

    // Release one queued message per agent turn. Removing the item before the
    // async send makes the action idempotent across renders; a failed send is
    // restored at the head for an explicit retry.
    useEffect(() => {
        deliveryPhaseRef.current = advanceQueueDeliveryPhase(
            deliveryPhaseRef.current,
            isWorking,
            waitingStartSinceRef.current === null ? 0 : Date.now() - waitingStartSinceRef.current,
        );
        if (deliveryPhaseRef.current !== 'waiting-start') waitingStartSinceRef.current = null;
        if (sendingRef.current) return;
        // B-265: hold while archived AND while a restore is still settling
        // (the store entry is dropped once presence held 'online' for 2 s).
        const releaseGate = gate === 'restore-first' || (restoreState && restoreState.phase !== 'failed') ? 'restore-first' : 'send';
        if (!canReleaseQueuedMessage(deliveryPhaseRef.current, isWorking, releaseGate, editingId !== null) || queued.length === 0) return;

        const item = queued[0];
        // B-509: with the server queue on, text items are migrated there (effect
        // above) and released by the wrapper — never from this tab.
        if (serverQueue && !item.attachments?.length) return;
        deliveryPhaseRef.current = 'waiting-start';
        waitingStartSinceRef.current = Date.now();
        setQueued((current) => current.slice(1));
        void sendQueuedItem(item).catch(() => {
            deliveryPhaseRef.current = 'failed';
            setQueued((current) => [item, ...current]);
            toast.error(t('session.chat.queueDeliveryFailed'));
        });
    }, [isWorking, queued, sessionId, gate, restoreState, stuckTick, editingId, sending, serverQueue]);

    // B-322: the timeout above needs a clock of its own. Being stuck in
    // `waiting-start` is by definition the case where nothing changes, so
    // nothing re-runs the effect and the escape edge would never be evaluated.
    // One timer, armed only while actually waiting with a non-empty queue.
    useEffect(() => {
        if (deliveryPhaseRef.current !== 'waiting-start' || queued.length === 0) return;
        const timer = setTimeout(() => setStuckTick((n) => n + 1), QUEUE_START_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [queued, stuckTick, isWorking]);

    // B-509: one list for the composer. Server items first (the wrapper runs
    // them in this order); tab-local items (old wrapper, or attachments) after.
    // B-722: rows the server has not confirmed yet follow the server items (that is where they land).
    const dispatchedCount = serverQueue ? serverQueueState.dispatched?.length ?? 0 : 0;
    // B-804: rows the wrapper already took come first — they run before anything still queued.
    const queueRows: Array<{ id: string; text: string; draftBlock: string; source: 'server' | 'local' | 'pending' | 'dispatched'; pendingState?: PendingPrompt['state'] }> = (serverQueue
        ? [
            ...(serverQueueState.dispatched ?? []).map((row) => ({ id: row.localId, text: row.text, source: 'dispatched' as const })),
            ...serverQueueState.items.map((item) => ({ id: item.id, text: item.text, source: 'server' as const })),
            ...(serverQueueState.pending ?? []).map((row) => ({ id: row.localId, text: row.text, source: 'pending' as const, pendingState: row.state })),
            ...queued.filter((item) => !!item.attachments?.length).map((item) => ({ id: item.id, text: item.text, source: 'local' as const })),
        ]
        : [
            // B-815: a retried / taken-over row the server stopped queueing waits failed here for 放回输入框.
            ...(serverQueueState.pending ?? []).map((row) => ({ id: row.localId, text: row.text, source: 'pending' as const, pendingState: row.state })),
            ...queued.map((item) => ({ id: item.id, text: item.text, source: 'local' as const })),
        ])
        // B-642: the attached-drafts block is for the model; the dock shows and edits the user's text.
        .map((row) => ({ ...row, ...splitEditedDraftsRow(row.text) }));

    // Focus the textarea with the caret at the end — after an insert the next
    // keystroke (Enter to send, or more typing) must land after the new text.
    const focusComposerEnd = () => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
    };

    const insertPreset = (presetText: string) => {
        setText((prev) => (prev.trim().length === 0 ? presetText : `${prev.replace(/\s*$/, '')}\n${presetText}`));
        requestAnimationFrame(focusComposerEnd);
    };

    // Insert target for the notes dock (vh:insert-to-input) — same semantics
    // as picking a preset: append, never send. Latest closure via ref so the
    // listener binds once.
    const insertPresetRef = useRef(insertPreset);
    insertPresetRef.current = insertPreset;
    useEffect(() => onInsertToInput((textToInsert) => insertPresetRef.current(textToInsert)), []);

    const onPickFiles = () => fileInputRef.current?.click();

    const addAttachmentFiles = async (files: File[]) => {
        const allowedFiles = supportsAnyAttachments
            ? files
            : files.filter((file) => {
                const type = file.type.toLowerCase();
                return SUPPORTED_IMAGE_MIME_TYPES.includes(type as typeof SUPPORTED_IMAGE_MIME_TYPES[number])
                    || (supportsPdfAttachments && (type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')));
            });
        const blockedFiles = files.filter((file) => !allowedFiles.includes(file));
        const result = await addFiles(allowedFiles);
        if (result.tooLarge.length > 0) {
            Modal.alert(
                t('imageUpload.fileTooLargeTitle'),
                t('imageUpload.fileTooLargeMessage', { name: result.tooLarge[0].name, maxMb: 50 }),
            );
        } else if (blockedFiles.length > 0) {
            Modal.alert(
                t('imageUpload.pdfRequiresCliTitle'),
                t('imageUpload.pdfRequiresCliMessage'),
            );
        } else if (result.unsupported.length > 0) {
            Modal.alert(
                t('imageUpload.unsupportedFileTitle'),
                t('imageUpload.unsupportedFileMessage'),
            );
        }
    };

    const onFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files ? Array.from(e.target.files) : [];
        if (files.length) void addAttachmentFiles(files);
        e.target.value = '';
    };

    // Insert the paste's earliest-read text instead of letting Chrome re-read
    // the pasteboard (see utils/pasteCapture: Wispr Flow's second dictation vanished).
    const insertPastedText = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const text = pastedPlainText(e.nativeEvent, e.clipboardData);
        if (text === null) return;
        e.preventDefault();
        insertComposerText(e.currentTarget, text);
    };

    const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        if (!supportsAttachments) {
            if (pending && getFilesFromClipboard(e.nativeEvent).length > 0) {
                e.preventDefault();
                toast.show(t('pendingSession.attachmentsLater'), 'info');
                return;
            }
            insertPastedText(e);
            return;
        }
        const files = getFilesFromClipboard(e.nativeEvent);
        if (files.length) {
            e.preventDefault();
            void addAttachmentFiles(files);
            return;
        }
        insertPastedText(e);
    };

    const onDrop = (e: React.DragEvent) => {
        setDragOver(false);
        const hasFiles = Array.from(e.dataTransfer.types).includes('Files');
        if (hasFiles) {
            e.preventDefault();
            if (!supportsAttachments) {
                // B-929: a pending page of an agent that only says after it starts.
                if (pending && !session) toast.show(t('pendingSession.attachmentsLater'), 'info');
                else Modal.alert(t('imageUpload.notSupportedTitle'), t('imageUpload.notSupportedMessage'));
                return;
            }
            const files = getFilesFromDrop(e.nativeEvent);
            if (files.length) void addAttachmentFiles(files);
        }
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        // IME guard — never send mid-composition (critical for Chinese input).
        // useImeGuard combines the local composing flag, isComposing/'Process'
        // on the event, and the post-compositionend window (Safari fires the
        // committing Enter AFTER compositionend with isComposing false).
        if (slashSuggestions.length > 0 && !ime.isGuarded(e)) {
            // B-640: only a bare ↑/↓ moves the list. With a modifier it is a
            // caret/selection key (⌘↑/⌘↓ = start/end of text on macOS) and
            // belongs to the textarea.
            const delta = listArrowDelta(e);
            if (delta !== null) {
                e.preventDefault();
                setSlashIndex((current) => (current + delta + slashSuggestions.length) % slashSuggestions.length);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setDismissedSlashText(text);
                return;
            }
            if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey)) {
                e.preventDefault();
                const next = slashCommandText(slashSuggestions[slashIndex] ?? slashSuggestions[0]);
                setText(next);
                setDismissedSlashText(next);
                requestAnimationFrame(() => taRef.current?.focus());
                return;
            }
        }
        if (mention && !ime.isGuarded(e)) {
            const delta = listArrowDelta(e);
            if (delta !== null && mentionResults.length > 0) {
                e.preventDefault();
                setMentionIndex((current) => (current + delta + mentionResults.length) % mentionResults.length);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setDismissedMention(fileMentionDismissKey(text, mention));
                return;
            }
            if (mentionResults.length > 0 && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey))) {
                e.preventDefault();
                acceptMention((mentionResults[mentionIndex] ?? mentionResults[0]).path);
                return;
            }
        }
        // Enter policy (desktop Enter sends / Cmd·Ctrl·Shift+Enter newline;
        // soft keyboards always newline) lives in resolveComposerEnter.
        // Steering stays on the queued message's own action.
        const action = resolveComposerEnter(e, { guarded: ime.isGuarded(e), enterToSend, softKeyboard: isSoftKeyboardDevice() });
        if (action === 'send') {
            e.preventDefault();
            void doSend('queue');
        } else if (action === 'newline') {
            e.preventDefault();
            insertComposerNewline(e.currentTarget);
        }
    };

    const setMode = (
        fn: 'updateSessionModelMode' | 'updateSessionPermissionMode' | 'updateSessionEffortLevel' | 'updateSessionContextMode',
        field: AgentDefaultField,
        key: string | null,
    ) => {
        if (pending) pending.onMode(field, key);
        else {
            // B-849b: remember which session choice this pick replaces, so a later
            // choice from another device wins over it (sync/runPicks.ts).
            if (field === 'modelMode' || field === 'effortLevel') setRunPickBase(sessionId, field === 'modelMode' ? 'model' : 'effort', sessionRunIntents(metadata)[field === 'modelMode' ? 'model' : 'effort']);
            // B-977d: so is 「上下文」 (it rides the next message; no RPC push).
            else if (field === 'contextMode') setRunPickBase(sessionId, 'context', reportedCodexContextIntent(metadata));
            storage.getState()[fn](sessionId, key);
            if (session && (field === 'modelMode' || field === 'effortLevel')) void pushPick(field, key);
        }
        // B-848 (B-849a step 1): a pick here changes THIS session only — the
        // account default for new sessions moves only through the explicit
        // 「设为新会话默认」 below (or Settings → Agents).
    };

    // B-849b: tell the wrapper now — every device shows the pick and a send
    // without meta (CLI, team wake) runs it. No wrapper (older CLI, offline):
    // the pick stays pending and rides the next message.
    const pushPick = async (field: 'modelMode' | 'effortLevel', key: string | null) => {
        const state = storage.getState();
        const current = state.sessions?.[sessionId];
        if (!current) return;
        const meta = resolveMessageModeMeta({ ...current, [field]: key }, state.settings);
        const params = field === 'modelMode'
            ? (meta.modelIntent !== undefined ? { modelIntent: meta.modelIntent, model: meta.model ?? null } : null)
            : (meta.effortIntent !== undefined ? { effortIntent: meta.effortIntent, effort: meta.effort ?? null } : null);
        if (params) await pushRunIntent(current, params, (id, method, body) => apiSocket.sessionRPC(id, method, body));
    };

    // B-849b: once the wrapper echoed a pick (or another device's later choice
    // replaced it) it stops being a local value.
    const modelIntent = metadata?.modelIntent;
    const effortIntent = metadata?.effortIntent;
    useEffect(() => {
        const current = session;
        if (!current) return;
        if (settledRunPick(current, 'model') === 'clear') {
            storage.getState().updateSessionModelMode(sessionId, null);
            setRunPickBase(sessionId, 'model', undefined);
        }
        if (settledRunPick(current, 'effort') === 'clear') {
            storage.getState().updateSessionEffortLevel(sessionId, null);
            setRunPickBase(sessionId, 'effort', undefined);
        }
        if (current.contextMode && settledCodexContextPick(current.metadata, current.contextMode, getRunPickBase(sessionId, 'context')) === 'clear') {
            storage.getState().updateSessionContextMode(sessionId, null);
            setRunPickBase(sessionId, 'context', undefined);
        }
    }, [sessionId, session, modelIntent, effortIntent, metadata?.codexContextMode]);

    // B-848: the one place a composer pick becomes the account default — an
    // explicit, confirmed act naming the agent and the value.
    const setAsNewSessionDefault = async () => {
        if (independentAcp || gatewayControlled) return;
        const modelName = models.find((option) => option.key === displayedModelKey)?.name ?? displayedModelKey ?? '';
        const effortName = effortOptions.find((option) => option.key === selectedEffortKey)?.name;
        const value = [modelName, effortName].filter(Boolean).join(' · ');
        const ok = await Modal.confirm(t('session.chat.modelPicker.setDefaultTitle'), t('session.chat.modelPicker.setDefaultBody', { agent: sessionAgentLabel(normalizeAgentKey(flavor), normalizeAgentKey(flavor)), value }), { confirmText: t('session.chat.modelPicker.setDefaultConfirm') });
        if (!ok) return;
        let next = storage.getState().settings.agentDefaultOverrides;
        if (!geminiLegacyReadOnly) next = setAgentDefaultOverride(next, flavor, 'modelMode', displayedModelKey ? modelPickToStore(displayedModelKey) : null);
        if (effortOptions.length > 0) next = setAgentDefaultOverride(next, flavor, 'effortLevel', selectedEffortKey && selectedEffortKey !== EFFORT_DEFAULT_KEY ? selectedEffortKey : null);
        sync.applySettings({ agentDefaultOverrides: next });
        toast.show(t('session.chat.modelPicker.setDefaultDone'), 'success');
    };

    const setPermissionAsNewSessionDefault = async () => {
        if (independentAcp || gatewayControlled || !permKey) return;
        const modeName = permModes.find((option) => option.key === permKey)?.name ?? permKey;
        const ok = await Modal.confirm(
            t('session.chat.modelPicker.setDefaultTitle'),
            t('session.chat.modelPicker.setDefaultBody', {
                agent: sessionAgentLabel(normalizeAgentKey(flavor), normalizeAgentKey(flavor)),
                value: modeName,
            }),
            { confirmText: t('session.chat.modelPicker.setDefaultConfirm') },
        );
        if (!ok) return;
        const next = setAgentDefaultOverride(storage.getState().settings.agentDefaultOverrides, flavor, 'permissionMode', permKey);
        sync.applySettings({ agentDefaultOverrides: next });
        toast.show(t('session.chat.modelPicker.setDefaultDone'), 'success');
    };

    const setEffort = (key: string) => {
        if ((isClaudeFlavor || codexDraftAuto || acpReset) && key === EFFORT_DEFAULT_KEY) {
            // B-849b: in a session 「自动」 is a choice of its own (`default`), not
            // "no choice" — the account default must not replace it.
            setMode('updateSessionEffortLevel', 'effortLevel', pending ? null : EFFORT_PICK_AUTO);
        } else {
            setMode('updateSessionEffortLevel', 'effortLevel', key);
        }
    };

    const setPermissionMode = async (key: string) => {
        if (permissionModeBusy) return;
        let appliedKey = key;
        if (supportsLivePermissionMode) {
            setPermissionModeBusy(true);
            // Mirror into the store so web-side yolo enforcement/alignment
            // never races the user's own mode change (B-262).
            storage.getState().setPermissionModeBusy(sessionId, true);
            try {
                const response = await sessionSetPermissionMode(sessionId, key);
                appliedKey = response.mode;
            } catch {
                Modal.alert(t('common.error'), t('session.chat.permissionModeChangeFailed'));
                return;
            } finally {
                setPermissionModeBusy(false);
                storage.getState().setPermissionModeBusy(sessionId, false);
            }
        }
        setMode('updateSessionPermissionMode', 'permissionMode', appliedKey);
    };

    const hasAnnotations = !pending && annotationCount > 0;
    const hasDraft = text.trim().length > 0 || attachments.length > 0 || hasAnnotations || processingAttachments;
    const offlineSend = offlineSendState(networkOffline, attachments.length > 0);
    const canSend = hasDraft && !sending && !processingAttachments && offlineSend !== 'blocked';
    const offlineLabel = offlineSend === 'blocked' ? t('session.chat.sendOfflineAttachments')
        : offlineSend === 'queue' ? `${t('session.chat.sendOfflineQueue')} · ${t('session.chat.sendOfflineHint')}` : null;

    // B-601: no safe-area padding here — `.sd-foot` (session.css) owns the
    // home-indicator gap; a second one doubled the band under the composer.
    return (
        <div className="ci" data-vh-transient-draft={sending || processingAttachments || attachments.length || editingId
            || queued.some(item => item.attachments?.length) || codeQuery(text, !lookup.enabled) ? '' : undefined}>
            {lookup.panel}
            <EditedDraftChips drafts={pendingDrafts} />
            {!pending && <ChatAnnotationsTray sessionId={sessionId} />}
            <ComposerAttachments attachments={attachments} onRemove={remove} />

            {isPiAgent(flavor) && attachments.some((attachment) => attachment.mimeType.startsWith('image/')) && (
                <p className="ci-attachment-hint">{t('imageUpload.visionModelHint')}</p>
            )}

            {queueRows.length > 0 && (
                <section className="ci-queue" aria-label={t('session.chat.queueTitle')} data-queue-source={serverQueue ? 'server' : 'local'}>
                    <div className="ci-queue-head sr-only">
                        <span>{t('session.chat.queueTitle')}</span>
                        <span className="ci-queue-count">{queueRows.length}</span>
                        <span className="ci-queue-device">{serverQueue ? t('session.chat.queueServerHint') : t('session.chat.queueDeviceHint')}</span>
                    </div>
                    {deliveryPhaseRef.current === 'failed' && <div className="ci-queue-failure" role="status">
                        <span>{t('session.chat.queueDeliveryFailed')}</span>
                        <button type="button" className="ci-queue-action ci-queue-action--retry" onClick={() => { deliveryPhaseRef.current = 'idle'; setStuckTick(value => value + 1); }}>{t('common.retry')}</button>
                    </div>}
                    {gate === 'restore-first' && <div className="ci-queue-note" role="status" aria-live="polite" data-queue-destination="restore">
                        <CloudOff size={13} aria-hidden />
                        <span>{t('session.chat.queueAfterRestore')}</span>
                    </div>}
                    {serverQueueStale && <div className="ci-queue-failure" role="status" data-queue-stale>
                        <span>{t('session.chat.queueNotConsumed')}</span>
                        <button type="button" className="ci-queue-action ci-queue-action--retry" disabled={serverBusyId !== null} onClick={() => void sendServerHeadNow()}>{t('session.chat.queueSendNow')}</button>
                    </div>}
                    <div className="ci-queue-list">
                        {queueRows.map((row, index) => {
                            if (row.source === 'dispatched') return <DispatchedQueueRow key={`dispatched:${row.id}`} text={row.text} />;
                            if (row.source === 'pending') {
                                return <PendingQueueRow
                                    key={`pending:${row.id}`}
                                    text={row.text}
                                    state={row.pendingState ?? 'sending'}
                                    onRetry={() => void retryPendingPrompt(sessionId, row.id).catch(() => {})}
                                    onRestore={() => {
                                        const taken = discardPendingPrompt(sessionId, row.id);
                                        if (!taken) return;
                                        const next = mergeRestoredDraft(taken.text, draftRef.current);
                                        draftRef.current = next;
                                        setText(next);
                                        requestAnimationFrame(() => taRef.current?.focus());
                                    }}
                                    onDelete={() => { discardPendingPrompt(sessionId, row.id); }}
                                />;
                            }
                            const busy = row.source === 'server' && serverBusyId === row.id;
                            const saveEdit = () => {
                                if (!editingText.trim()) return;
                                const nextText = appendEditedDrafts(editingText.trim(), row.draftBlock);
                                if (row.source === 'server') void saveServerEdit(row.id, nextText);
                                else {
                                    // Tab-local: saved the moment it is written (localStorage).
                                    setQueued((current) => updateQueuedMessage(current, row.id, nextText));
                                    setEditingId(null);
                                    setQueueSave(`local:${row.id}`, { state: 'saved', text: nextText });
                                }
                            };
                            return (
                            <div className="ci-queue-item" key={`${row.source}:${row.id}`} data-queue-item-source={row.source} aria-busy={busy}>
                                <ListEnd className="ci-queue-index" size={17} aria-hidden />
                                {editingId === row.id ? (
                                    <textarea
                                        className="ci-queue-edit"
                                        value={editingText}
                                        rows={2}
                                        autoFocus
                                        aria-label={t('session.chat.queueEdit')}
                                        placeholder={t('session.chat.queueEditingPlaceholder')}
                                        onChange={(event) => setEditingText(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (isImeGuardedEvent(event)) return;
                                            if (event.key === 'Escape') { setEditingId(null); return; }
                                            const action = resolveComposerEnter(event, { guarded: false, enterToSend, softKeyboard: isSoftKeyboardDevice() });
                                            if (action === 'send') { event.preventDefault(); if (editingText.trim()) saveEdit(); }
                                            else if (action === 'newline') { event.preventDefault(); insertComposerNewline(event.currentTarget); }
                                        }}
                                    />
                                ) : queueSaves[`${row.source}:${row.id}`] ? (
                                    <div className="ci-queue-body">
                                        <span className="ci-queue-text">{row.text || t('session.chat.attachmentOnly')}</span>
                                        <QueueSaveStatus save={queueSaves[`${row.source}:${row.id}`]} onRetry={() => void saveServerEdit(row.id, queueSaves[`${row.source}:${row.id}`].text)} />
                                    </div>
                                ) : (
                                    <span className="ci-queue-text">{row.text || t('session.chat.attachmentOnly')}</span>
                                )}
                                <div className="ci-queue-actions">
                                    {editingId === row.id ? (
                                        <button
                                            type="button"
                                            className="ci-queue-action"
                                            disabled={!editingText.trim() || busy}
                                            onClick={saveEdit}
                                            aria-label={t('session.chat.queueSave')}
                                            title={t('session.chat.queueSave')}
                                        >{busy ? <Spinner size={14} /> : <Check size={15} />}</button>
                                    ) : (
                                        <TouchSafeDropdownRoot>
                                            <TouchSafeDropdownTrigger asChild>
                                                <button type="button" className="ci-queue-action" disabled={busy} aria-label={t('session.chat.queueMore')} title={t('session.chat.queueMore')}>{busy ? <Spinner size={14} /> : <MoreHorizontal size={16} />}</button>
                                            </TouchSafeDropdownTrigger>
                                            <DropdownMenu.Portal>
                                                <DropdownMenu.Content className="pm-content" side="top" align="end" sideOffset={8}>
                                                    <DropdownMenu.Item className="pm-item" onSelect={() => { setEditingId(row.id); setEditingText(row.text); }}><Pencil size={14} />{t('session.chat.queueEdit')}</DropdownMenu.Item>
                                                    {row.source === 'server' && index > dispatchedCount && (
                                                        <DropdownMenu.Item className="pm-item" onSelect={() => void moveServerQueued(row.id, -1)}><ChevronUp size={14} />{t('session.chat.queueMoveUp')}</DropdownMenu.Item>
                                                    )}
                                                    {row.source === 'server' && index - dispatchedCount < serverQueueState.items.length - 1 && (
                                                        <DropdownMenu.Item className="pm-item" onSelect={() => void moveServerQueued(row.id, 1)}><ChevronDown size={14} />{t('session.chat.queueMoveDown')}</DropdownMenu.Item>
                                                    )}
                                                    <DropdownMenu.Label className="pm-head">{row.source === 'server' ? t('session.chat.queueServerHint') : t('session.chat.queueDeviceHint')}</DropdownMenu.Label>
                                                </DropdownMenu.Content>
                                            </DropdownMenu.Portal>
                                        </TouchSafeDropdownRoot>
                                    )}
                                    <button
                                        type="button"
                                        className="ci-queue-action"
                                        disabled={busy}
                                        onClick={() => { if (row.source === 'server') void deleteServerQueued(row.id); else deleteQueued(row.id); }}
                                        aria-label={t('session.chat.queueDelete')}
                                        title={t('session.chat.queueDelete')}
                                    ><Trash2 size={15} /></button>
                                    {editingId === row.id && <button type="button" className="ci-queue-action" aria-label={t('common.cancel')} title={t('common.cancel')} onClick={() => setEditingId(null)}><X size={16} /></button>}
                                    {supportsSteer && isWorking && editingId !== row.id && (
                                        <button
                                            type="button"
                                            className="ci-queue-action ci-queue-action--intervene"
                                            onClick={() => { if (row.source === 'server') void interveneServerQueued(row.id); else void interveneQueued(row.id); }}
                                            disabled={interveningId !== null || serverBusyId !== null}
                                            aria-busy={interveningId === row.id || busy}
                                            aria-label={interveneLabel}
                                            title={interveneLabel}
                                        >{interveningId === row.id || busy ? <Spinner size={14} /> : <CornerDownRight size={16} />}<span>{interveneLabel}</span></button>
                                    )}
                                </div>
                            </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {slashSuggestions.length > 0 && (
                <div className="ci-slash" role="listbox" aria-label={t('session.chat.slashCommands')}>
                    <div className="ci-slash-head">{t('session.chat.slashCommands')}</div>
                    {slashSuggestions.map((item, index) => (
                        <button
                            key={item.command}
                            type="button"
                            role="option"
                            aria-selected={index === slashIndex}
                            aria-disabled={item.unavailable || undefined}
                            className={`ci-slash-item${index === slashIndex ? ' ci-slash-item--active' : ''}${item.unavailable ? ' ci-slash-item--unavailable' : ''}`}
                            onMouseEnter={() => setSlashIndex(index)}
                            onClick={() => {
                                const next = slashCommandText(item);
                                setText(next);
                                setDismissedSlashText(next);
                                requestAnimationFrame(() => taRef.current?.focus());
                            }}
                        >
                            <span className="ci-slash-command">/{item.command}</span>
                            {item.command === 'compact'
                                ? <span className="ci-slash-desc">{item.unavailable ? t('session.chat.compactUnavailable') : t('session.chat.compactDescription')}</span>
                                : item.description && <span className="ci-slash-desc">{item.description}</span>}
                        </button>
                    ))}
                </div>
            )}

            {mention && (mentionResults.length > 0 || fileMentions.loading || fileMentions.unavailable) && (
                <div className="ci-slash" role="listbox" aria-label={t('session.chat.fileMentions')} ref={mentionListRef}>
                    <div className="ci-slash-head">{t('session.chat.fileMentions')}</div>
                    {mentionResults.length === 0 && (
                        <div className="ci-slash-empty">{fileMentions.loading ? t('session.chat.fileMentionsLoading') : t('session.chat.fileMentionsUnavailable')}</div>
                    )}
                    {mentionResults.map((match, index) => {
                        const slash = match.path.lastIndexOf('/');
                        const name = match.path.slice(slash + 1);
                        const dir = slash >= 0 ? match.path.slice(0, slash) : '';
                        return (
                            <button
                                key={match.path}
                                type="button"
                                role="option"
                                data-mention-index={index}
                                aria-selected={index === mentionIndex}
                                className={`ci-slash-item${index === mentionIndex ? ' ci-slash-item--active' : ''}`}
                                onMouseEnter={() => setMentionIndex(index)}
                                // Keep the textarea focused (and its caret) on desktop; the click still fires.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => acceptMention(match.path)}
                            >
                                <span className="ci-slash-command ci-slash-command--file">
                                    {highlightRuns(name, match.positions, slash + 1).map((r, i) => r.hit ? <mark key={i} className="ci-mention-hit">{r.text}</mark> : <span key={i}>{r.text}</span>)}
                                </span>
                                {dir && (
                                    <span className="ci-slash-desc">
                                        {highlightRuns(dir, match.positions, 0).map((r, i) => r.hit ? <mark key={i} className="ci-mention-hit">{r.text}</mark> : <span key={i}>{r.text}</span>)}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}

            {effortNotice && <div className="ci-effort-notice" role="status" data-testid="effort-unsupported">{effortNotice}</div>}
            {/* composer */}
            <div
                className={`ci-composer${dragOver ? ' ci-composer--drag' : ''}`}
                onDragOver={(e) => {
                    if (Array.from(e.dataTransfer.types).includes('Files')) {
                        e.preventDefault();
                        setDragOver(true);
                    }
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
            >
                <input
                    ref={fileInputRef}
                    type="file"
                    accept={supportsAnyAttachments ? undefined : [
                        ...SUPPORTED_IMAGE_MIME_TYPES,
                        ...(supportsPdfAttachments ? ['application/pdf', '.pdf'] : []),
                    ].join(',')}
                    multiple
                    style={{ display: 'none' }}
                    onChange={onFileInputChange}
                />
                <textarea
                    ref={taRef}
                    className="ci-textarea"
                    value={text}
                    rows={1}
                    placeholder={networkOffline ? t('session.chat.sendOfflinePlaceholder') : reconnecting ? t('session.reconnectingPlaceholder') : t('session.inputPlaceholder')}
                    onChange={(e) => { draftRef.current = e.target.value; setText(e.target.value); setCaret(e.target.selectionStart); }}
                    // B-035: caret for the `@` token. Not onSelect: React derives it from
                    // selectionchange, which can fire inside insertComposerText before its
                    // input event and re-render away the inserted text.
                    onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
                    onClick={(e) => setCaret(e.currentTarget.selectionStart)}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    onCompositionStart={ime.onCompositionStart}
                    onCompositionEnd={ime.onCompositionEnd}
                    aria-label={t('common.message')}
                />
                <div className="ci-composer-toolbar">
                    <div className="ci-composer-tools">
                        <PresetsMenu onPick={insertPreset} onCancel={() => taRef.current?.focus()}
                            onAttach={supportsAttachments ? onPickFiles : undefined}
                            attachAnyFile={supportsAnyAttachments}
                            onExpand={expanded || text.length > 200 || text.includes('\n') ? toggleExpanded : undefined}
                            expanded={expanded} />
                        {gatewayControlled ? <span className="ci-gateway-note">{t('session.chat.gatewayPermissions')}</span> : permModes.length > 0 && <ModeMenu
                            label={t('session.chat.permissionLabel')}
                            icon={<Shield size={18} aria-hidden />}
                            options={permModes}
                            value={permKey}
                            onChange={(key) => { void setPermissionMode(key); }}
                            busy={permissionModeBusy}
                            subtitle={permissionSubtitle}
                            footer={independentAcp ? undefined : {
                                note: t('session.chat.modelPicker.sessionOnly'),
                                action: { label: t('session.chat.modelPicker.setDefault'), onSelect: () => { void setPermissionAsNewSessionDefault(); } },
                            }}
                        />}

                    </div>
                    <div className="ci-model-controls">
                    <ModelEffortMenu
                        label={t('session.chat.modelPicker.title')}
                        modelLabel={apiModelOptions ? t('accounts.apiModels') : t('session.chat.modelLabel')}
                        options={apiModelOptions ?? models}
                        layout={apiModelOptions ? undefined : pickerLayout}
                        value={apiAccount ? apiAccount.pinned : displayedModelKey ?? null}
                        onChange={(key) => apiAccount && accountFacts
                            ? void switchSessionAccount({ sessionId, facts: accountFacts, target: apiAccount.account, model: key, working: isWorking, modelOnly: true }, t)
                            : setMode('updateSessionModelMode', 'modelMode', key)}
                        account={accountSection ? { label: t('accounts.sectionLabel'), ...accountSection, onChoose: chooseAccount } : undefined}
                        triggerPrefix={accountPrefix}
                        customModel={apiModelOptions && apiAccount?.account && machineTakesAnyAccountModel(accountFacts?.state ?? null) ? {
                            // B-1005: an API account runs whatever its gateway serves — type a name, the account re-binds with it.
                            entryLabel: t('session.chat.modelPicker.customEntry'),
                            placeholder: t('session.chat.modelPicker.customPlaceholder'),
                            submitLabel: t('session.chat.modelPicker.customUse'),
                            hint: t('session.chat.modelPicker.accountCustomHint'),
                            check: (raw) => {
                                const result = checkAccountModelName(raw);
                                return result.ok ? result : { ok: false, error: t(`session.chat.modelPicker.customErrors.${result.reason}`) };
                            },
                        } : typedModelAgent && !apiModelOptions && !isGemini ? {
                            entryLabel: t('session.chat.modelPicker.customEntry'),
                            placeholder: t('session.chat.modelPicker.customPlaceholder'),
                            submitLabel: t('session.chat.modelPicker.customUse'),
                            hint: t('session.chat.modelPicker.customHint'),
                            check: (raw) => {
                                const result = checkCustomModelName(raw);
                                if (!result.ok) return { ok: false, error: t(`session.chat.modelPicker.customErrors.${result.reason}`) };
                                recentCustomModelsStore.getState().remember(typedModelAgent, result.value);
                                return result;
                            },
                        } : undefined}
                        subtitle={modelSubtitle}
                        rowExtra={upgradeMachineId ? (option) => codexGatedKeys.has(option.key) ? <UpgradeAgentLink machineId={upgradeMachineId} label={t('session.chat.modelPicker.updateCodex')} /> : null : undefined}
                        notice={configNotice?.kind === 'configReadFailed' ? machineConfigNotice : runFactsUnknown ? { text: t('session.chat.modelPicker.unknownNote'), extra: upgradeMachineId ? <UpgradeCliLink machineId={upgradeMachineId} label={t('session.chat.modelPicker.upgradeCli')} /> : undefined } : machineConfigNotice ?? (apiModelOptions ? undefined : configOverriddenNotice)}
                        readOnly={geminiLegacyReadOnly && !apiModelOptions ? { value: metadata?.currentModelCode ? t('session.chat.machineConfigModel', { model: metadata.currentModelCode }) : t('session.chat.modelPicker.geminiReadOnly'), hint: t('session.chat.modelPicker.geminiReadOnlyHint') } : undefined}
                        triggerLabel={geminiLegacyReadOnly && !apiModelOptions ? (metadata?.currentModelCode ? t('session.chat.machineConfigModel', { model: metadata.currentModelCode }) : t('session.chat.machineDefaultModel')) : (isGemini && !apiModelOptions && metadata?.currentModelCode) || runningTriggerLabel || (apiModelOptions ? undefined : newSessionDefaultLabel)}
                        pickRow={apiModelOptions ? undefined : pickModelRow}
                        onLongContextToggle={apiModelOptions ? undefined : rememberLongContext}
                        effort={{ label: t('session.chat.effortLabel'), options: effortOptions, value: selectedEffortKey, onChange: setEffort }}
                        context={contextOptions.length > 0 ? { label: t('session.chat.contextLabel'), options: contextOptions, value: contextKey, onChange: setContext, ...(!session ? { hint: t('session.chat.contextDefaultHint', { value: contextOptions.find((o) => o.key === contextKey)?.name ?? '' }) } : {}) } : undefined}
                        longContextLabel={t('session.chat.modelPicker.longContext')}
                        longContextLockedHint={t('session.chat.modelPicker.longContextLockedHint')}
                        longContextHint={longContextRefused ? t('session.chat.modelPicker.longContextRefusedHint') : t('session.chat.modelPicker.longContextHint')}
                        moreLabel={t('session.chat.modelPicker.more')}
                        footer={{ note: t('session.chat.modelPicker.sessionOnly'), action: independentAcp || gatewayControlled || (geminiLegacyReadOnly && !apiModelOptions && effortOptions.length === 0) ? undefined : { label: t('session.chat.modelPicker.setDefault'), onSelect: () => { void setAsNewSessionDefault(); } } }}
                        customize={canConfigureModels && !apiModelOptions ? { label: t('modelConfig.customize'), onSelect: () => setModelEditorOpen(true) } : undefined}
                        onOpen={() => {
                            if (canConfigureModels && machineSupportsModelConfig(configMachine) && configMachine?.active) void modelConfigStore.getState().load(configMachineId);
                        }}
                    />
                    {modelEditorOpen && <Suspense fallback={null}>
                        <ModelConfigEditor open={modelEditorOpen} onOpenChange={setModelEditorOpen} machineId={configMachineId} harness={configHarness} />
                    </Suspense>}
                    </div>
                    <div className="ci-composer-actions">
                        {/* B-861: while the main turn runs, side chat is the way to ask
                            without queueing behind it or interrupting it. */}
                        {sideChat && isWorking && !pending && (
                            <button
                                type="button"
                                className="ci-side-chat"
                                onClick={() => openBtwPanel(sessionId)}
                                title={t('session.btw.entryHint')}
                                aria-label={`${t('session.btw.entry')} — ${t('session.btw.entryHint')}`}
                                data-side-chat
                            >
                                <MessageCircleQuestion size={16} aria-hidden />
                                {t('session.btw.entry')}
                            </button>
                        )}
                        {isWorking && !sending && !processingAttachments && (!hasDraft || aborting) ? (
                            <button
                                type="button"
                                className="ci-send ci-send--abort"
                                onClick={() => {
                                    // B-320: the outcome MUST be consumed here.
                                    // This used to be `void doAbort()`, so every
                                    // failed stop was invisible.
                                    void doAbort().then((outcome) => {
                                        if (outcome === 'timeout') toast.error(t('session.chat.stopStillSettling'));
                                        else if (outcome === 'failed') toast.error(t('session.chat.stopFailed'));
                                        // B-509: Stop does not clear the server queue — say so, the
                                        // next item goes out as soon as the wrapper is idle.
                                        else if (serverQueue && serverQueueState.items.length > 0) toast.show(t('session.chat.queueStillPending', { count: serverQueueState.items.length }), 'info');
                                    });
                                }}
                                disabled={aborting}
                                aria-busy={aborting}
                                aria-label={t('session.chat.stop')}
                                title={t('session.chat.stop')}
                            >
                                {aborting ? <Spinner size={14} /> : <Square size={16} fill="currentColor" />}
                            </button>
                        ) : lookup.intercept ? (
                            <button type="button" className="ci-send" disabled={!lookup.canLookup} onClick={() => void lookup.lookup()}
                                aria-label={(lang ?? '').startsWith('zh') ? '仅自己查询' : 'Private lookup'}
                                title={(lang ?? '').startsWith('zh') ? '仅自己查询' : 'Private lookup'}><Search size={16} /></button>
                        ) : <button
                            type="button"
                            className={`ci-send${offlineSend ? ' ci-send--offline' : ''}`}
                            onClick={() => void doSend('queue')}
                            disabled={!canSend}
                            aria-busy={sending || processingAttachments}
                            data-offline-send={offlineSend ?? undefined}
                            aria-label={sending ? t('session.chat.sending') : offlineLabel ?? (gate === 'restore-first' ? t('restore.restoreAndSend') : isWorking ? t('session.chat.queueSend') : t('session.chat.send'))}
                            title={offlineLabel ?? (gate === 'restore-first' ? t('restore.restoreAndSend') : isWorking ? t('session.chat.queueSend') : t('session.chat.send'))}
                        >
                            {showSending || processingAttachments ? <Spinner size={16} /> : offlineSend ? <CloudOff size={17} /> : <ArrowUp size={18} />}
                        </button>}
                    </div>
                </div>
            </div>

            <div className="ci-status">
                {destination && <span className="ci-target" title={[targetMachine, metadata?.path].filter(Boolean).join(' · ')}>{destination}</span>}
                <div className={`ci-meter ci-meter--${meterTone}`} aria-label={t('session.chat.contextUsage')} title={contextKnown ? meterTitle : context.compacted ? t('session.chat.contextCompactedHint') : undefined}>
                    <Gauge size={14} aria-hidden />
                    <span>{percentUsed === null ? t('session.chat.contextUsage') : t('session.chat.contextMeter', { percent: Math.round(percentUsed) })}</span>
                    <span className="ci-meter-tokens">{!contextKnown && context.compacted ? t('session.chat.contextCompacted') : `${contextTotal === null ? contextTokens : `${contextTokens} / ${contextTotal}`} tokens`}</span>
                    {showQuickCompact && (
                        <button
                            type="button"
                            className="ci-compact-btn"
                            disabled={sending || processingAttachments}
                            onClick={() => void doSend('queue', {
                                text: '/compact',
                                source: 'quick',
                                onResult: (accepted) => {
                                    if (accepted && isWorking) toast.show?.(t('session.chat.compactQueuedToast'), 'info');
                                },
                            })}
                            title={t(isWorking ? 'session.chat.compactButtonQueuedTitle' : 'session.chat.compactButtonTitle')}
                            aria-label={t('session.chat.compactButton')}
                            data-testid="quick-compact-btn"
                        >
                            <Minimize2 size={11} aria-hidden />
                            <span>{t('session.chat.compactButton')}</span>
                        </button>
                    )}
                </div>
                <span className="ci-hint">
                    {offlineSend === 'blocked' ? t('session.chat.sendOfflineAttachments')
                        : offlineSend === 'queue' ? t('session.chat.sendOfflineHint')
                        : isWorking
                        ? supportsSteer
                            ? (interruptsTurn
                                ? (backgroundTaskRunning ? t('session.chat.queueInterruptBackgroundHint') : t('session.chat.queueInterruptHint'))
                                : t('session.chat.queueSteerHint'))
                            : t('session.chat.queueHint')
                        : isSoftKeyboardDevice() ? t('session.chat.touchEnterHint')
                        : enterToSend ? t('session.chat.enterToSend') : t('session.chat.shiftEnterToSend')}
                </span>
            </div>
        </div>
    );
}

/** B-642: a queue row's text split into what the user wrote and the attached-drafts block. */
function splitEditedDraftsRow(text: string): { text: string; draftBlock: string } {
    const { body, block } = splitEditedDrafts(text);
    return { text: body, draftBlock: block };
}
