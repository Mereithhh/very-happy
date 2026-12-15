import { create } from "zustand";
import { useShallow } from 'zustand/react/shallow'
import equal from 'fast-deep-equal'

function useDeepEqual<T>(selector: (state: StorageState) => T): (state: StorageState) => T {
    const prev = React.useRef<T>(undefined);
    return (state: StorageState) => {
        const next = selector(state);
        return equal(prev.current, next) ? prev.current! : (prev.current = next);
    };
}
import { Session, Machine } from "./storageTypes";
import { finishedWork } from './unreadTransition';
import type { GitStatusFiles } from "./gitStatusFiles";
import type { ProjectFilesList } from "./projectFiles";
import { applySendStateUpdate, createReducer, isDroppedBySeq, reducer, ReducerState, type SendStateUpdate } from "./reducer/reducer";
import { Message } from "./typesMessage";
import { currentRunningTool } from "./runningTool";
import { interruptsTurn, orderInterrupts } from "./interruptOrder";
import { compareMessagesNewestFirst, sortIncomingBySeq } from "./messageOrder";

/**
 * The chat list: newest-first, minus ranges a `transcript-drop` tombstone hid
 * (B-528). The map keeps hidden messages so a range that narrows (optimistic
 * tombstone → its echo) brings them back on the next rebuild.
 */
function visibleMessagesNewestFirst(messagesMap: Record<string, Message>, reducerState: ReducerState, flavor?: string | null): Message[] {
    const visible = Object.values(messagesMap)
        .filter((message) => !isDroppedBySeq(reducerState, message.seq))
        .sort(compareMessagesNewestFirst);
    return orderInterrupts(visible, reducerState, flavor);
}
import { claimLiveStreamKeys } from '@/sync/liveStreamStore';
import { streamKeysOf } from '@/sync/liveStream';
import { resolvePlanModeFromBatch } from "./planModeBatch";
import { supersededMachineIds, withoutSupersededMachines } from './supersededMachines';
import { resolveIncomingPermissionMode, resolvePlanExitPermissionMode, resolveSessionPermissionMode } from './sessionModeSync';
import { NormalizedMessage } from "./typesRaw";
import { getSessionName, getSessionSubtitle, getSessionAvatarId, type SessionState } from '@/utils/sessionUtils';
import { applySettings, Settings } from "./settings";
import { LocalSettings, applyLocalSettings } from "./localSettings";
import { Purchases, customerInfoToPurchases } from "./purchases";
import { Profile } from "./profile";
import { UserProfile, RelationshipUpdatedEvent } from "./friendTypes";
import { loadSettings, loadLocalSettings, saveLocalSettings, saveSettings, loadPurchases, savePurchases, loadProfile, saveProfile, loadSessionDrafts, saveSessionDrafts, loadSessionPermissionModes, saveSessionPermissionModes, loadSessionModelModes, saveSessionModelModes, loadSessionEffortLevels, saveSessionEffortLevels, loadSessionContextModes, saveSessionContextModes, loadUnreadSessionIds, saveUnreadSessionIds } from "./persistence";
import type { CustomerInfo } from './revenueCat/types';
import React from "react";
import { sync } from "./sync";
import { getCurrentRealtimeSessionId, getVoiceSession } from '@/realtime/RealtimeSession';
import { DecryptedArtifact } from "./artifactTypes";
import { isHiddenSession, isMirrorSession } from "@/assistant/assistantSession";
import { FeedItem } from "./feedTypes";
import {
    applySessionInactiveHold,
    holdSessionInactive,
    releaseSessionInactive,
} from './sessionArchiveHold';
import { withSessionPermissionMode } from './sessionPermissionPreference';
import { collectYoloDecisions, newPermissionRequests, type YoloEnforcementDecision } from './yoloEnforcement';
import { sanitizeSessionPermissionModes } from './permissionModeOutbound';
import { forgetHeartbeat } from './heartbeatLease';
import { keepNewerSessionVersions } from './sessionSnapshot';

// Debounce timer for realtimeMode changes
let realtimeModeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const REALTIME_MODE_DEBOUNCE_MS = 150;

// Tombstones for deleted sessions. Deletion is confirmed by the server
// (DELETE response / delete-session update), but in-flight work can still
// race it back into the store: an `update-session` handler that captured
// the session before deletion and applies it after (the kill-before-delete
// flow emits exactly such an update), or a /v1/sessions fetch whose
// response was computed before the server delete. Since `applySessions`
// merges and never prunes, one such straggler used to resurrect the
// session in the sidebar permanently. Any session id recorded here is
// ignored by `applySessions`. In-memory only — a fresh app load fetches
// the authoritative list from the server anyway.
const deletedSessionTombstones = new Set<string>();

export function isSessionDeleted(sessionId: string): boolean {
    return deletedSessionTombstones.has(sessionId);
}

/**
 * Centralized session online state resolver
 * Returns either "online" (string) or a timestamp (number) for last seen
 */
function resolveSessionOnlineState(session: { active: boolean; activeAt: number }): "online" | number {
    // Session is online if the active flag is true
    return session.active ? "online" : session.activeAt;
}

/**
 * Checks if a session should be shown in the active sessions group
 */
function isSessionActive(session: { active: boolean; activeAt: number }): boolean {
    // Use the active flag directly, no timeout checks
    return session.active;
}

// Known entitlement IDs
export type KnownEntitlements = 'pro';

interface SessionMessages {
    messages: Message[];
    messagesMap: Record<string, Message>;
    reducerState: ReducerState;
    isLoaded: boolean;
    // True when the server reported more older messages exist beyond the
    // oldest one we currently have. Drives the "load older" affordance in
    // the chat list. Defaults to false until the initial fetch resolves —
    // the UI must not show a stale paginate-up spinner before that.
    hasMoreOlder: boolean;
    // True while a backward (older-history) page is in flight. Used by the
    // chat list to render a loading footer at the top of the inverted list
    // and to suppress duplicate triggers from FlatList onEndReached.
    isLoadingOlder: boolean;
}

// Machine type is now imported from storageTypes - represents persisted machine data

// Display-only row data — all primitives, cheap to deep-equal
export interface SessionRowData {
    id: string;
    name: string;
    subtitle: string;
    avatarId: string;
    flavor: string | null;
    state: SessionState;
    // Only present on inactive sessions — active sessions never show "last seen"
    // and activeAt updates on every heartbeat, causing needless deep-equal diffs
    activeAt?: number;
    createdAt?: number;
    hasDraft: boolean;
    active: boolean;
    machineId: string | null;
    path: string | null;
    homeDir: string | null;
    completedTodosCount: number;
    totalTodosCount: number;
    hasUnread: boolean;
}

function buildSessionRowData(session: Session, unreadSessionIds?: Set<string>): SessionRowData {
    const isOnline = session.presence === "online";
    const hasPermissions = !!(session.agentState?.requests && Object.keys(session.agentState.requests).length > 0);

    let state: SessionState;
    if (!isOnline) {
        state = 'disconnected';
    } else if (hasPermissions) {
        state = 'permission_required';
    } else if (session.thinking) {
        state = 'thinking';
    } else {
        state = 'waiting';
    }

    return {
        id: session.id,
        name: getSessionName(session),
        subtitle: getSessionSubtitle(session),
        avatarId: getSessionAvatarId(session),
        flavor: session.metadata?.flavor ?? null,
        state,
        ...(!session.active && { activeAt: session.activeAt, createdAt: session.createdAt }),
        hasDraft: !!session.draft,
        active: session.active,
        // createdAt is stable (set once at creation), so including it for active
        // sessions too — used to sort sidebar groups by recency — doesn't add
        // heartbeat churn. activeAt (which updates every heartbeat) stays
        // inactive-only to avoid needless deep-equal diffs.
        createdAt: session.createdAt,
        ...(!session.active && { activeAt: session.activeAt }),
        machineId: session.metadata?.machineId ?? null,
        path: session.metadata?.path ?? null,
        homeDir: session.metadata?.homeDir ?? null,
        completedTodosCount: session.todos?.filter(todo => todo.status === 'completed').length ?? 0,
        totalTodosCount: session.todos?.length ?? 0,
        hasUnread: unreadSessionIds?.has(session.id) ?? false,
    };
}

// Unified list item type for SessionsList component
export type SessionListViewItem =
    | { type: 'header'; title: string }
    | { type: 'active-sessions'; sessions: SessionRowData[] }
    | { type: 'archive-toggle'; hidden: boolean }
    | { type: 'project-group'; displayPath: string; machine: Machine }
    | { type: 'session'; session: SessionRowData };

// Legacy type for backward compatibility - to be removed
export type SessionListItem = string | Session;

interface StorageState {
    settings: Settings;
    settingsVersion: number | null;
    localSettings: LocalSettings;
    purchases: Purchases;
    profile: Profile;
    sessions: Record<string, Session>;
    sessionsData: SessionListItem[] | null;  // Legacy - to be removed
    sessionListViewData: SessionListViewItem[] | null;
    sessionMessages: Record<string, SessionMessages>;
    pathGitStatusFiles: Record<string, GitStatusFiles | null>; // keyed by "machineId:path"
    pathProjectFiles: Record<string, ProjectFilesList | null>;  // keyed by "machineId:path"
    sessionFileCache: Record<string, Record<string, { content: string | null; diff: string | null; isBinary: boolean; cachedAt: number }>>;
    machines: Record<string, Machine>;
    artifacts: Record<string, DecryptedArtifact>;  // New artifacts storage
    friends: Record<string, UserProfile>;  // All relationships (friends, pending, requested, etc.)
    users: Record<string, UserProfile | null>;  // Global user cache, null = 404/failed fetch
    feedItems: FeedItem[];  // Simple list of feed items
    feedHead: string | null;  // Newest cursor
    feedTail: string | null;  // Oldest cursor
    feedHasMore: boolean;
    feedLoaded: boolean;  // True after initial feed fetch
    friendsLoaded: boolean;  // True after initial friends fetch
    realtimeStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
    realtimeMode: 'idle' | 'agent-speaking' | 'user-speaking';
    voiceSessionGeneration: number;
    socketStatus: 'disconnected' | 'connecting' | 'connected' | 'error';
    socketLastConnectedAt: number | null;
    socketLastDisconnectedAt: number | null;
    isDataReady: boolean;
    nativeUpdateStatus: { available: boolean; updateUrl?: string } | null;
    applySessions: (sessions: (Omit<Session, 'presence'> & { presence?: "online" | number })[]) => void;
    applyMachines: (machines: Machine[], replace?: boolean) => void;
    deleteMachine: (machineId: string) => void;
    applyLoaded: () => void;
    applyReady: () => void;
    /** `sendingLocalIds` (B-513): this client's optimistic inputs in the batch, marked sending before they are reduced. */
    applyMessages: (sessionId: string, messages: NormalizedMessage[], options?: { sendingLocalIds?: readonly string[] }) => { changed: string[], hasReadyEvent: boolean };
    /** B-513: outbox outcomes (acks / failures / retries / take-backs) re-convert only the affected rows. */
    applyOutboxResult: (sessionId: string, update: SendStateUpdate) => void;
    applyMessagesLoaded: (sessionId: string) => void;
    /** B-813: forget a session's transcript (a cached run the server contradicted) so it reloads cold. */
    resetSessionMessages: (sessionId: string) => void;
    applyOlderMessagesPagination: (sessionId: string, info: { hasMore: boolean }) => void;
    applyOlderMessagesLoading: (sessionId: string, isLoading: boolean) => void;
    applySettings: (settings: Settings, version: number) => void;
    applySettingsLocal: (settings: Partial<Settings>) => void;
    applyLocalSettings: (settings: Partial<LocalSettings>) => void;
    applyPurchases: (customerInfo: CustomerInfo) => void;
    applyProfile: (profile: Profile) => void;
    applyGitStatusFiles: (pathKey: string, files: GitStatusFiles | null) => void;
    applyProjectFiles: (pathKey: string, files: ProjectFilesList | null) => void;
    getSessionPathKey: (sessionId: string) => string | null;
    applyFileCache: (sessionId: string, filePath: string, content: string | null, diff: string | null, isBinary: boolean) => void;
    applyNativeUpdateStatus: (status: { available: boolean; updateUrl?: string } | null) => void;
    setRealtimeStatus: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void;
    setRealtimeMode: (mode: 'idle' | 'agent-speaking' | 'user-speaking', immediate?: boolean) => void;
    clearRealtimeModeDebounce: () => void;
    incrementVoiceSessionGeneration: () => void;
    setSocketStatus: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void;
    getActiveSessions: () => Session[];
    updateSessionDraft: (sessionId: string, draft: string | null) => void;
    updateSessionPermissionMode: (sessionId: string, mode: string | null) => void;
    /** B-262: per-session "mode RPC in flight" — read by enforcement/alignment to stay out of the user's way. */
    permissionModeBusy: Record<string, boolean>;
    setPermissionModeBusy: (sessionId: string, busy: boolean) => void;
    /** B-262: request ids this device auto-approved under yolo (allow path), for the completed card's note. */
    yoloAutoApproved: Record<string, Record<string, true>>;
    markYoloAutoApproved: (sessionId: string, requestId: string) => void;
    updateSessionModelMode: (sessionId: string, mode: string | null) => void;
    updateSessionEffortLevel: (sessionId: string, level: string | null) => void;
    /** B-977: the Codex 「上下文」 for this session ('standard' | 'extended'); null = clear. */
    updateSessionContextMode: (sessionId: string, mode: string | null) => void;
    resetSessionAgentOverrides: (sessionId: string) => void;
    // Optimistically flip a session's active state locally (e.g. archive UX) so
    // it leaves the active-sessions group immediately. The next server sync
    // (applySessions) is authoritative and will correct/confirm this.
    setSessionArchivedAtLocal: (sessionId: string, archivedAt: number | null) => void;
    setSessionActiveLocal: (sessionId: string, active: boolean) => void;
    // Artifact methods
    applyArtifacts: (artifacts: DecryptedArtifact[]) => void;
    addArtifact: (artifact: DecryptedArtifact) => void;
    updateArtifact: (artifact: DecryptedArtifact) => void;
    deleteArtifact: (artifactId: string) => void;
    deleteSession: (sessionId: string) => void;
    // Friend management methods
    applyFriends: (friends: UserProfile[]) => void;
    applyRelationshipUpdate: (event: RelationshipUpdatedEvent) => void;
    getFriend: (userId: string) => UserProfile | undefined;
    getAcceptedFriends: () => UserProfile[];
    // User cache methods
    applyUsers: (users: Record<string, UserProfile | null>) => void;
    getUser: (userId: string) => UserProfile | null | undefined;
    assumeUsers: (userIds: string[]) => Promise<void>;
    // Feed methods
    applyFeedItems: (items: FeedItem[]) => void;
    clearFeed: () => void;
    // Unread session tracking (memory-only)
    unreadSessionIds: Set<string>;
    currentViewingSessionId: string | null;
    markSessionRead: (sessionId: string) => void;
    markSessionUnread: (sessionId: string) => void;
    setCurrentViewingSession: (sessionId: string | null) => void;
}

// Helper function to build unified list view data from sessions and machines
function buildSessionListViewData(
    sessions: Record<string, Session>,
    unreadSessionIds?: Set<string>,
): SessionListViewItem[] {
    // Separate active and inactive sessions
    const activeSessions: Session[] = [];
    const inactiveSessions: Session[] = [];

    Object.values(sessions).forEach(session => {
        // B-053/B-105: hidden sessions (assistant meta-session, terminal
        // mirrors) never join the normal list — still reachable at
        // /session/<id> for audit.
        if (isHiddenSession(session)) return;
        if (isSessionActive(session)) {
            activeSessions.push(session);
        } else {
            inactiveSessions.push(session);
        }
    });

    // Sort by creation date (newest first) — matches applySessions behavior
    activeSessions.sort((a, b) => b.createdAt - a.createdAt);
    inactiveSessions.sort((a, b) => b.createdAt - a.createdAt);

    // Build unified list view data
    const listData: SessionListViewItem[] = [];

    // Add active sessions as a single item at the top (if any)
    if (activeSessions.length > 0) {
        listData.push({ type: 'active-sessions', sessions: activeSessions.map(s => buildSessionRowData(s, unreadSessionIds)) });
    }

    // Group inactive sessions by date
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);

    let currentDateGroup: Session[] = [];
    let currentDateString: string | null = null;

    for (const session of inactiveSessions) {
        const sessionDate = new Date(session.createdAt);
        const dateString = sessionDate.toDateString();

        if (currentDateString !== dateString) {
            // Process previous group
            if (currentDateGroup.length > 0 && currentDateString) {
                const groupDate = new Date(currentDateString);
                const sessionDateOnly = new Date(groupDate.getFullYear(), groupDate.getMonth(), groupDate.getDate());

                let headerTitle: string;
                if (sessionDateOnly.getTime() === today.getTime()) {
                    headerTitle = 'Today';
                } else if (sessionDateOnly.getTime() === yesterday.getTime()) {
                    headerTitle = 'Yesterday';
                } else {
                    const diffTime = today.getTime() - sessionDateOnly.getTime();
                    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
                    headerTitle = `${diffDays} days ago`;
                }

                listData.push({ type: 'header', title: headerTitle });
                currentDateGroup.forEach(sess => {
                    listData.push({ type: 'session', session: buildSessionRowData(sess, unreadSessionIds) });
                });
            }

            // Start new group
            currentDateString = dateString;
            currentDateGroup = [session];
        } else {
            currentDateGroup.push(session);
        }
    }

    // Process final group
    if (currentDateGroup.length > 0 && currentDateString) {
        const groupDate = new Date(currentDateString);
        const sessionDateOnly = new Date(groupDate.getFullYear(), groupDate.getMonth(), groupDate.getDate());

        let headerTitle: string;
        if (sessionDateOnly.getTime() === today.getTime()) {
            headerTitle = 'Today';
        } else if (sessionDateOnly.getTime() === yesterday.getTime()) {
            headerTitle = 'Yesterday';
        } else {
            const diffTime = today.getTime() - sessionDateOnly.getTime();
            const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
            headerTitle = `${diffDays} days ago`;
        }

        listData.push({ type: 'header', title: headerTitle });
        currentDateGroup.forEach(sess => {
            listData.push({ type: 'session', session: buildSessionRowData(sess, unreadSessionIds) });
        });
    }

    return listData;
}

export type { YoloEnforcementDecision } from './yoloEnforcement';
let permissionEnforcer: ((decisions: YoloEnforcementDecision[]) => void) | null = null;
/** B-262: injected by sync at startup (storage must not import ops — circular). */
export function setPermissionEnforcer(fn: ((decisions: YoloEnforcementDecision[]) => void) | null) {
    permissionEnforcer = fn;
}

export const storage = create<StorageState>()((set, get) => {
    let { settings, version } = loadSettings();
    let localSettings = loadLocalSettings();
    let purchases = loadPurchases();
    let profile = loadProfile();
    let sessionDrafts = loadSessionDrafts();
    // B-262 A1: a dead selector key (dontAsk) may still sit in the device map;
    // drop it before it can be displayed or sent (no released CLI accepts it).
    let sessionPermissionModes = (() => {
        const loaded = loadSessionPermissionModes();
        const cleaned = sanitizeSessionPermissionModes(loaded);
        if (cleaned !== loaded) saveSessionPermissionModes(cleaned);
        return cleaned;
    })();
    let sessionModelModes = loadSessionModelModes();
    let sessionEffortLevels = loadSessionEffortLevels();
    let sessionContextModes = loadSessionContextModes();
    return {
        settings,
        settingsVersion: version,
        localSettings,
        purchases,
        profile,
        sessions: {},
        machines: {},
        artifacts: {},  // Initialize artifacts
        friends: {},  // Initialize relationships cache
        users: {},  // Initialize global user cache
        feedItems: [],  // Initialize feed items list
        feedHead: null,
        feedTail: null,
        feedHasMore: false,
        feedLoaded: false,  // Initialize as false
        friendsLoaded: false,  // Initialize as false
        sessionsData: null,  // Legacy - to be removed
        sessionListViewData: null,
        sessionMessages: {},
        pathGitStatusFiles: {},
        pathProjectFiles: {},
        sessionFileCache: {},
        realtimeStatus: 'disconnected',
        realtimeMode: 'idle',
        voiceSessionGeneration: 0,
        socketStatus: 'disconnected',
        socketLastConnectedAt: null,
        socketLastDisconnectedAt: null,
        isDataReady: false,
        nativeUpdateStatus: null,
        // B-312: seeded from MMKV so a refresh does not erase pending red dots
        unreadSessionIds: new Set<string>(loadUnreadSessionIds()),
        currentViewingSessionId: null,
        getActiveSessions: () => {
            const state = get();
            return Object.values(state.sessions).filter(s => s.active);
        },
        applySessions: (incomingSessions: (Omit<Session, 'presence'> & { presence?: "online" | number })[]) => {
            // B-262 A3: enforcement decisions are COLLECTED inside the updater and
            // executed after set() returns (microtask) — never a side effect or a
            // throw inside a zustand updater (a throw would drop the whole batch).
            const enforcement: YoloEnforcementDecision[] = [];
            set((state) => {
            // Drop sessions that were already deleted — a raced update/fetch
            // must not resurrect them (see deletedSessionTombstones above).
            // B-512: a stale snapshot never rolls back versioned metadata /
            // agentState (see keepNewerSessionVersions).
            const sessions = incomingSessions
                .filter(session => !deletedSessionTombstones.has(session.id))
                .map(session => keepNewerSessionVersions(session, state.sessions[session.id]))
                .map(session => applySessionInactiveHold(session));

            // Load drafts and permission modes if sessions are empty (initial load)
            const isInitialLoad = Object.keys(state.sessions).length === 0;
            const savedDrafts = sessionDrafts; // Branch drafts may precede their first server snapshot.
            // Permission preferences may be recorded immediately after spawn,
            // before the new session snapshot reaches this store. Consult the
            // in-memory persisted map for every newly arriving session, not
            // only during the first bulk load.
            const savedPermissionModes = sessionPermissionModes;
            const savedModelModes = isInitialLoad ? sessionModelModes : {};
            const savedEffortLevels = isInitialLoad ? sessionEffortLevels : {};
            // B-977: the Codex 「上下文」 this device picked, kept like the effort level.
            const savedContextModes = isInitialLoad ? sessionContextModes : {};

            // Merge new sessions with existing ones
            const mergedSessions: Record<string, Session> = { ...state.sessions };

            // Update sessions with calculated presence using centralized resolver
            sessions.forEach(session => {
                // Use centralized resolver for consistent state management
                const presence = resolveSessionOnlineState(session);

                // Preserve explicit local overrides if they exist, or load from
                // saved data. Missing/null means "no user override"; the UI and
                // CLI resolve code defaults later.
                const existingDraft = state.sessions[session.id]?.draft;
                const savedDraft = savedDrafts[session.id];
                const savedPermissionMode = savedPermissionModes[session.id] ?? null;
                const existingPermissionModeRaw = state.sessions[session.id]?.permissionMode ?? null;
                const existingPermissionMode = existingPermissionModeRaw === 'default' && savedPermissionMode !== 'default'
                    ? null
                    : existingPermissionModeRaw;
                const locallyResolvedPermissionMode = existingPermissionMode ?? savedPermissionMode ?? session.permissionMode ?? null;
                const publishedResolvedMode = resolveSessionPermissionMode({
                    publishedMode: session.metadata?.permissionMode,
                    previousPublishedMode: state.sessions[session.id]?.metadata?.permissionMode,
                    localMode: locallyResolvedPermissionMode,
                });
                // B-604: an approved plan hands the mode back even when the CLI
                // never published the plan detour (see sessionModeSync).
                const previousSession = state.sessions[session.id];
                const resolvedPermissionMode = resolvePlanExitPermissionMode({
                    previous: previousSession ? (previousSession.agentState?.completedRequests ?? {}) : undefined,
                    next: session.agentState?.completedRequests,
                    mode: publishedResolvedMode,
                }) ?? publishedResolvedMode;
                if (resolvedPermissionMode !== locallyResolvedPermissionMode) {
                    sessionPermissionModes = withSessionPermissionMode(sessionPermissionModes, session.id, resolvedPermissionMode);
                    saveSessionPermissionModes(sessionPermissionModes);
                }

                // B-262 A3: web-side yolo enforcement. Triggers: (a) agentStateVersion
                // advanced with a NEW request id; (b) presence offline→online with
                // pending requests (a dead-looking process came back — re-scan).
                // Busy-release re-scan lives in setPermissionModeBusy.
                {
                    const oldSession = state.sessions[session.id];
                    const cameOnline = presence === 'online' && oldSession !== undefined && oldSession.presence !== 'online';
                    const fresh = newPermissionRequests(
                        oldSession ? { agentStateVersion: oldSession.agentStateVersion, requests: oldSession.agentState?.requests } : undefined,
                        { agentStateVersion: session.agentStateVersion, requests: session.agentState?.requests },
                    );
                    const candidates = cameOnline
                        ? Object.entries(session.agentState?.requests ?? {}).map(([id, r]) => ({ id, tool: r.tool, kind: r.kind }))
                        : fresh;
                    // B-619: a grantee's web never auto-approves the OWNER's permission cards.
                    if (!session.share) enforcement.push(...collectYoloDecisions({
                        sessionId: session.id,
                        metadata: session.metadata,
                        controlledByUser: session.agentState?.controlledByUser,
                        presence,
                        localMode: locallyResolvedPermissionMode,
                        resolvedMode: resolvedPermissionMode,
                        overrides: state.settings.agentDefaultOverrides,
                        busy: state.permissionModeBusy[session.id] === true,
                        requests: candidates,
                    }));
                }

                // Restore model mode / effort level from MMKV on first load — server
                // does not sync these, and they used to reset on every app restart (#1028).
                // B-849a2 (QA26 d7): `default` is a real pick (Claude 「本机配置」),
                // kept like any other — clearing it on a later batch (whose
                // saved map is empty) flipped a landed draft to follow-latest.
                const resolvedModelMode = state.sessions[session.id]?.modelMode ?? savedModelModes[session.id] ?? session.modelMode ?? null;
                const existingEffortLevel = state.sessions[session.id]?.effortLevel ?? null;
                const resolvedEffortLevel = existingEffortLevel ?? savedEffortLevels[session.id] ?? session.effortLevel ?? null;
                const resolvedContextMode = state.sessions[session.id]?.contextMode ?? savedContextModes[session.id] ?? session.contextMode ?? null;

                // Track when the agent started thinking so the status bar can show
                // an "elapsed" counter. We stamp it on the false→true edge and keep
                // it stable while thinking stays true; clear it when thinking ends.
                // This lives here (not in sync.ts) so it covers every path that
                // toggles `thinking` — activity flush + task lifecycle events.
                const prevThinking = state.sessions[session.id]?.thinking ?? false;
                const prevThinkingStartedAt = state.sessions[session.id]?.thinkingStartedAt ?? null;
                let thinkingStartedAt: number | null;
                if (session.thinking) {
                    thinkingStartedAt = prevThinking ? (prevThinkingStartedAt ?? Date.now()) : Date.now();
                } else {
                    thinkingStartedAt = null;
                }

                mergedSessions[session.id] = {
                    ...session,
                    presence,
                    draft: existingDraft || savedDraft || session.draft || null,
                    permissionMode: resolvedPermissionMode,
                    modelMode: resolvedModelMode,
                    effortLevel: resolvedEffortLevel,
                    contextMode: resolvedContextMode,
                    thinkingStartedAt,
                };
            });

            // Build active set from all sessions (including existing ones)
            const activeSet = new Set<string>();
            Object.values(mergedSessions).forEach(session => {
                if (isSessionActive(session)) {
                    activeSet.add(session.id);
                }
            });

            // Separate active and inactive sessions
            const activeSessions: Session[] = [];
            const inactiveSessions: Session[] = [];

            // Process all sessions from merged set
            Object.values(mergedSessions).forEach(session => {
                // B-091/B-105: hidden sessions (assistant, terminal mirrors)
                // never join sessionsData — this is the lane useSessions()
                // actually serves (sidebar, command palette). B-053 only
                // filtered the parallel sessionListViewData lane, which
                // nothing renders → the leak.
                if (isHiddenSession(session)) return;
                if (activeSet.has(session.id)) {
                    activeSessions.push(session);
                } else {
                    inactiveSessions.push(session);
                }
            });

            // Sort both arrays by creation date for stable ordering
            activeSessions.sort((a, b) => b.createdAt - a.createdAt);
            inactiveSessions.sort((a, b) => b.createdAt - a.createdAt);

            // Build flat list data for FlashList
            const listData: SessionListItem[] = [];

            if (activeSessions.length > 0) {
                listData.push('online');
                listData.push(...activeSessions);
            }

            // Legacy sessionsData - to be removed
            // Machines are now integrated into sessionListViewData

            if (inactiveSessions.length > 0) {
                listData.push('offline');
                listData.push(...inactiveSessions);
            }

            // console.log(`📊 Storage: applySessions called with ${sessions.length} sessions, active: ${activeSessions.length}, inactive: ${inactiveSessions.length}`);

            // Process AgentState updates for sessions that already have messages loaded
            const updatedSessionMessages = { ...state.sessionMessages };

            sessions.forEach(session => {
                const oldSession = state.sessions[session.id];
                const newSession = mergedSessions[session.id];

                // Check if sessionMessages exists AND agentStateVersion is newer
                const existingSessionMessages = updatedSessionMessages[session.id];
                if (existingSessionMessages && newSession.agentState &&
                    (!oldSession || newSession.agentStateVersion > (oldSession.agentStateVersion || 0))) {

                    // Check for NEW permission requests before processing
                    const currentRealtimeSessionId = getCurrentRealtimeSessionId();
                    const voiceSession = getVoiceSession();

                    // console.log('[REALTIME DEBUG] Permission check:', {
                    //     currentRealtimeSessionId,
                    //     sessionId: session.id,
                    //     match: currentRealtimeSessionId === session.id,
                    //     hasVoiceSession: !!voiceSession,
                    //     oldRequests: Object.keys(oldSession?.agentState?.requests || {}),
                    //     newRequests: Object.keys(newSession.agentState?.requests || {})
                    // });

                    if (currentRealtimeSessionId === session.id && voiceSession) {
                        const oldRequests = oldSession?.agentState?.requests || {};
                        const newRequests = newSession.agentState?.requests || {};

                        // Find NEW permission requests only
                        for (const [requestId, request] of Object.entries(newRequests)) {
                            if (!oldRequests[requestId]) {
                                // This is a NEW permission request
                                const toolName = request.tool;
                                // console.log('[REALTIME DEBUG] Sending permission notification for:', toolName);
                                voiceSession.sendTextMessage(
                                    `Claude is requesting permission to use the ${toolName} tool`
                                );
                            }
                        }
                    }

                    // Process new AgentState through reducer
                    const reducerResult = reducer(existingSessionMessages.reducerState, [], newSession.agentState);
                    const processedMessages = reducerResult.messages;

                    // Always update the session messages, even if no new messages were created
                    // This ensures the reducer state is updated with the new AgentState
                    const mergedMessagesMap = { ...existingSessionMessages.messagesMap };
                    processedMessages.forEach(message => {
                        mergedMessagesMap[message.id] = message;
                    });

                    const messagesArray = visibleMessagesNewestFirst(mergedMessagesMap, existingSessionMessages.reducerState, newSession?.metadata?.flavor);

                    updatedSessionMessages[session.id] = {
                        messages: messagesArray,
                        messagesMap: mergedMessagesMap,
                        reducerState: existingSessionMessages.reducerState, // The reducer modifies state in-place, so this has the updates
                        isLoaded: existingSessionMessages.isLoaded,
                        hasMoreOlder: existingSessionMessages.hasMoreOlder,
                        isLoadingOlder: existingSessionMessages.isLoadingOlder
                    };

                    // IMPORTANT: Copy latestUsage from reducerState to Session for immediate availability
                    if (existingSessionMessages.reducerState.latestUsage) {
                        mergedSessions[session.id] = {
                            ...mergedSessions[session.id],
                            latestUsage: { ...existingSessionMessages.reducerState.latestUsage }
                        };
                    }
                } else if (existingSessionMessages &&
                    interruptsTurn(oldSession?.metadata?.flavor) !== interruptsTurn(newSession.metadata?.flavor)) {
                    // The transcript can arrive before session metadata.
                    updatedSessionMessages[session.id] = {
                        ...existingSessionMessages,
                        messages: visibleMessagesNewestFirst(existingSessionMessages.messagesMap,
                            existingSessionMessages.reducerState, newSession.metadata?.flavor),
                    };
                }
            });

            // Track unread: detect when agent finishes all work for a request —
            // online or not (B-331: a run that ends and exits in one batch is
            // the one most worth a dot). See unreadTransition.ts.
            let unreadSessionIds = state.unreadSessionIds;
            sessions.forEach(session => {
                const oldSession = state.sessions[session.id];
                if (!oldSession) return;
                const newSession = mergedSessions[session.id];
                if (!newSession) return;
                if (finishedWork(oldSession, newSession) && state.currentViewingSessionId !== session.id) {
                    if (!unreadSessionIds.has(session.id)) {
                        unreadSessionIds = new Set(unreadSessionIds);
                        unreadSessionIds.add(session.id);
                    }
                }
            });

            // B-312: mirror to MMKV only when the set actually grew — this runs
            // on every session batch, and an unchanged set must not cost a write.
            if (unreadSessionIds !== state.unreadSessionIds) saveUnreadSessionIds(unreadSessionIds);

            // Build new unified list view data
            const sessionListViewData = buildSessionListViewData(
                mergedSessions,
                unreadSessionIds,
            );

            return {
                ...state,
                sessions: mergedSessions,
                sessionsData: listData,  // Legacy - to be removed
                sessionListViewData,
                sessionMessages: updatedSessionMessages,
                unreadSessionIds,
            };
            });
            if (enforcement.length > 0 && permissionEnforcer) {
                const run = permissionEnforcer;
                const decisions = enforcement;
                queueMicrotask(() => {
                    try { run(decisions); } catch (error) { console.warn('[yolo-enforcement] enforcer failed', error); }
                });
            }
        },
        applyLoaded: () => set((state) => {
            const result = {
                ...state,
                sessionsData: []
            };
            return result;
        }),
        applyReady: () => set((state) => ({
            ...state,
            isDataReady: true
        })),
        applyMessages: (sessionId: string, rawMessages: NormalizedMessage[], options?: { sendingLocalIds?: readonly string[] }) => {
            let changed = new Set<string>();
            let hasReadyEvent = false;
            let appliedPermissionMode: string | undefined;

            // B-261: history backfill pages arrive newest-first; both the
            // plan-mode scan below and the reducer's tracer depend on
            // chronological order. Sorts only fully seq-carrying batches
            // (mixed/optimistic batches keep arrival order — see helper doc).
            const messages = sortIncomingBySeq(rawMessages);

            // B-309: a persisted message supersedes the draft it was streamed
            // from. Claim BEFORE the reducer runs so the draft disappears in
            // the same commit the real message appears in — claiming after
            // would leave one frame showing both.
            claimLiveStreamKeys(sessionId, streamKeysOf(messages));

            // Track plan mode transitions through the batch in order.
            // History replays contain both Enter + Exit, so an ordered batch
            // must not re-trigger plan mode while real-time EnterPlanMode does.
            const shouldEnterPlanMode = resolvePlanModeFromBatch(messages);

            set((state) => {

                // Resolve session messages state
                const existingSession: SessionMessages = state.sessionMessages[sessionId] || {
                    messages: [],
                    messagesMap: {},
                    reducerState: createReducer(),
                    isLoaded: false,
                    hasMoreOlder: false,
                    isLoadingOlder: false
                };

                // Get the session's agentState if available
                const session = state.sessions[sessionId];
                const agentState = session?.agentState;

                // Messages are already normalized, no need to process them again
                const normalizedMessages = messages;
                const incomingPermissionMode = resolveIncomingPermissionMode(existingSession.messages, normalizedMessages);

                // B-513: mark before reducing, so the optimistic row is created sending.
                if (options?.sendingLocalIds && options.sendingLocalIds.length > 0) {
                    applySendStateUpdate(existingSession.reducerState, { sending: options.sendingLocalIds });
                }

                // Run reducer with agentState
                const reducerResult = reducer(existingSession.reducerState, normalizedMessages, agentState);
                const processedMessages = reducerResult.messages;
                for (let message of processedMessages) {
                    changed.add(message.id);
                }
                if (reducerResult.hasReadyEvent) {
                    hasReadyEvent = true;
                }

                // Merge messages
                const mergedMessagesMap = { ...existingSession.messagesMap };
                processedMessages.forEach(message => {
                    mergedMessagesMap[message.id] = message;
                });

                // Convert to array and sort newest-first by seq/createdAt.
                // History backfill pages arrive newest-first and batched
                // writes tie on createdAt, so plain createdAt + insertion
                // order rendered long sessions out of order.
                const messagesArray = visibleMessagesNewestFirst(mergedMessagesMap, existingSession.reducerState, session?.metadata?.flavor);

                // Update session with todos and latestUsage
                // IMPORTANT: We extract latestUsage from the mutable reducerState and copy it to the Session object
                // This ensures latestUsage is available immediately on load, even before messages are fully loaded
                let updatedSessions = state.sessions;
                const needsUpdate = (reducerResult.todos !== undefined || existingSession.reducerState.latestUsage || shouldEnterPlanMode || incomingPermissionMode !== undefined) && session;

                if (needsUpdate) {
                    updatedSessions = {
                        ...state.sessions,
                        [sessionId]: {
                            ...session,
                            ...(reducerResult.todos !== undefined && { todos: reducerResult.todos }),
                            // Copy latestUsage from reducerState to make it immediately available
                            latestUsage: existingSession.reducerState.latestUsage ? {
                                ...existingSession.reducerState.latestUsage
                            } : session.latestUsage,
                            // Auto-switch to plan mode when EnterPlanMode tool call is detected
                            ...(incomingPermissionMode !== undefined && { permissionMode: incomingPermissionMode }),
                            ...(shouldEnterPlanMode && { permissionMode: 'plan' })
                        }
                    };
                    appliedPermissionMode = shouldEnterPlanMode ? 'plan' : incomingPermissionMode;
                }

                return {
                    ...state,
                    sessions: updatedSessions,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            ...existingSession,
                            messages: messagesArray,
                            messagesMap: mergedMessagesMap,
                            reducerState: existingSession.reducerState, // Explicitly include the mutated reducer state
                            // B-513 review: an optimistic send is not a history load —
                            // it must not flip a still-loading session to loaded
                            // (TTS baselines / the chat loader key off this).
                            isLoaded: options?.sendingLocalIds?.length ? existingSession.isLoaded : true
                        }
                    }
                };
            });

            // Persist plan mode change
            if (shouldEnterPlanMode || appliedPermissionMode !== undefined) {
                const allModes: Record<string, string> = {};
                const currentState = get();
                Object.entries(currentState.sessions).forEach(([id, sess]) => {
                    if (sess.permissionMode && sess.permissionMode !== 'default') {
                        allModes[id] = sess.permissionMode;
                    }
                });
                sessionPermissionModes = allModes;
                saveSessionPermissionModes(sessionPermissionModes);
            }

            return { changed: Array.from(changed), hasReadyEvent };
        },
        applyOutboxResult: (sessionId: string, update: SendStateUpdate) => set((state) => {
            const existing = state.sessionMessages[sessionId];
            // No reducer state (never loaded, or deleted): nothing is on screen.
            if (!existing) return state;
            const { messages, removed, rangesChanged } = applySendStateUpdate(existing.reducerState, update);
            if (messages.length === 0 && removed.length === 0 && !rangesChanged) return state;
            const messagesMap = { ...existing.messagesMap };
            for (const id of removed) delete messagesMap[id];
            for (const message of messages) messagesMap[message.id] = message;
            return {
                ...state,
                sessionMessages: {
                    ...state.sessionMessages,
                    [sessionId]: {
                        ...existing,
                        messages: visibleMessagesNewestFirst(messagesMap, existing.reducerState, state.sessions[sessionId]?.metadata?.flavor),
                        messagesMap,
                    },
                },
            };
        }),
        resetSessionMessages: (sessionId: string) => set((state) => {
            if (!state.sessionMessages[sessionId]) return state;
            const { [sessionId]: _dropped, ...sessionMessages } = state.sessionMessages;
            return { ...state, sessionMessages };
        }),
        applyMessagesLoaded: (sessionId: string) => set((state) => {
            const existingSession = state.sessionMessages[sessionId];
            let result: StorageState;

            if (!existingSession) {
                // First time loading - check for AgentState
                const session = state.sessions[sessionId];
                const agentState = session?.agentState;

                // Create new reducer state
                const reducerState = createReducer();

                // Process AgentState if it exists
                let messages: Message[] = [];
                let messagesMap: Record<string, Message> = {};

                if (agentState) {
                    // Process AgentState through reducer to get initial permission messages
                    const reducerResult = reducer(reducerState, [], agentState);
                    const processedMessages = reducerResult.messages;

                    processedMessages.forEach(message => {
                        messagesMap[message.id] = message;
                    });

                    messages = visibleMessagesNewestFirst(messagesMap, reducerState, session?.metadata?.flavor);
                }

                // Extract latestUsage from reducerState if available and update session
                let updatedSessions = state.sessions;
                if (session && reducerState.latestUsage) {
                    updatedSessions = {
                        ...state.sessions,
                        [sessionId]: {
                            ...session,
                            latestUsage: { ...reducerState.latestUsage }
                        }
                    };
                }

                result = {
                    ...state,
                    sessions: updatedSessions,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            reducerState,
                            messages,
                            messagesMap,
                            isLoaded: true,
                            hasMoreOlder: false,
                            isLoadingOlder: false
                        } satisfies SessionMessages
                    }
                };
            } else {
                result = {
                    ...state,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            ...existingSession,
                            isLoaded: true
                        } satisfies SessionMessages
                    }
                };
            }

            return result;
        }),
        applyOlderMessagesPagination: (sessionId: string, info: { hasMore: boolean }) => set((state) => {
            const existing = state.sessionMessages[sessionId];
            if (!existing) {
                // Pagination metadata is only meaningful once the session has
                // a SessionMessages entry. The fetch path always creates one
                // through applyMessages / applyMessagesLoaded before calling
                // this — but if for any reason it hasn't, ignore the update
                // rather than synthesize a partial entry.
                return state;
            }
            return {
                ...state,
                sessionMessages: {
                    ...state.sessionMessages,
                    [sessionId]: {
                        ...existing,
                        hasMoreOlder: info.hasMore
                    } satisfies SessionMessages
                }
            };
        }),
        applyOlderMessagesLoading: (sessionId: string, isLoading: boolean) => set((state) => {
            const existing = state.sessionMessages[sessionId];
            if (!existing) {
                return state;
            }
            if (existing.isLoadingOlder === isLoading) {
                return state;
            }
            return {
                ...state,
                sessionMessages: {
                    ...state.sessionMessages,
                    [sessionId]: {
                        ...existing,
                        isLoadingOlder: isLoading
                    } satisfies SessionMessages
                }
            };
        }),
        applySettingsLocal: (settings: Partial<Settings>) => set((state) => {
            saveSettings(applySettings(state.settings, settings), state.settingsVersion ?? 0);
            return {
                ...state,
                settings: applySettings(state.settings, settings)
            };
        }),
        applySettings: (settings: Settings, version: number) => set((state) => {
            if (state.settingsVersion === null || state.settingsVersion < version) {
                saveSettings(settings, version);
                return {
                    ...state,
                    settings,
                    settingsVersion: version
                };
            } else {
                return state;
            }
        }),
        applyLocalSettings: (delta: Partial<LocalSettings>) => set((state) => {
            const updatedLocalSettings = applyLocalSettings(state.localSettings, delta);
            saveLocalSettings(updatedLocalSettings);
            return {
                ...state,
                localSettings: updatedLocalSettings
            };
        }),
        applyPurchases: (customerInfo: CustomerInfo) => set((state) => {
            // Transform CustomerInfo to our Purchases format
            const purchases = customerInfoToPurchases(customerInfo);

            // Always save and update - no need for version checks
            savePurchases(purchases);
            return {
                ...state,
                purchases
            };
        }),
        applyProfile: (profile: Profile) => set((state) => {
            // Always save and update profile
            saveProfile(profile);
            return {
                ...state,
                profile
            };
        }),
        applyGitStatusFiles: (pathKey: string, files: GitStatusFiles | null) => set((state) => {
            // Short-circuit on no-op writes: a refresh that finds the same file set
            // must not produce a fresh object reference, or the
            // useSessionGitStatusFiles subscription fires and AllFilesDiffView
            // nukes its scroll position and re-runs every git diff.
            // fast-deep-equal handles arrays + nested objects so we don't have to
            // enumerate fields.
            if (equal(state.pathGitStatusFiles[pathKey] ?? null, files)) {
                return state;
            }
            return {
                ...state,
                pathGitStatusFiles: {
                    ...state.pathGitStatusFiles,
                    [pathKey]: files
                }
            };
        }),
        applyProjectFiles: (pathKey: string, files: ProjectFilesList | null) => set((state) => ({
            ...state,
            pathProjectFiles: {
                ...state.pathProjectFiles,
                [pathKey]: files
            }
        })),
        applyFileCache: (sessionId: string, filePath: string, content: string | null, diff: string | null, isBinary: boolean) => set((state) => ({
            ...state,
            sessionFileCache: {
                ...state.sessionFileCache,
                [sessionId]: {
                    ...(state.sessionFileCache[sessionId] || {}),
                    [filePath]: { content, diff, isBinary, cachedAt: Date.now() }
                }
            }
        })),
        applyNativeUpdateStatus: (status: { available: boolean; updateUrl?: string } | null) => set((state) => ({
            ...state,
            nativeUpdateStatus: status
        })),
        setRealtimeStatus: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => set((state) => ({
            ...state,
            realtimeStatus: status
        })),
        setRealtimeMode: (mode: 'idle' | 'agent-speaking' | 'user-speaking', immediate?: boolean) => {
            if (immediate) {
                // Clear any pending debounce and set immediately
                if (realtimeModeDebounceTimer) {
                    clearTimeout(realtimeModeDebounceTimer);
                    realtimeModeDebounceTimer = null;
                }
                set((state) => ({ ...state, realtimeMode: mode }));
            } else {
                // Debounce mode changes to avoid flickering
                if (realtimeModeDebounceTimer) {
                    clearTimeout(realtimeModeDebounceTimer);
                }
                realtimeModeDebounceTimer = setTimeout(() => {
                    realtimeModeDebounceTimer = null;
                    set((state) => ({ ...state, realtimeMode: mode }));
                }, REALTIME_MODE_DEBOUNCE_MS);
            }
        },
        clearRealtimeModeDebounce: () => {
            if (realtimeModeDebounceTimer) {
                clearTimeout(realtimeModeDebounceTimer);
                realtimeModeDebounceTimer = null;
            }
        },
        incrementVoiceSessionGeneration: () => set((state) => ({
            ...state,
            voiceSessionGeneration: state.voiceSessionGeneration + 1
        })),
        setSocketStatus: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => set((state) => {
            const now = Date.now();
            const updates: Partial<StorageState> = {
                socketStatus: status
            };

            // Update timestamp based on status
            if (status === 'connected') {
                updates.socketLastConnectedAt = now;
            } else if (status === 'disconnected' || status === 'error') {
                updates.socketLastDisconnectedAt = now;
            }

            return {
                ...state,
                ...updates
            };
        }),
        updateSessionDraft: (sessionId: string, draft: string | null) => set((state) => {
            if (deletedSessionTombstones.has(sessionId)) return state;
            const session = state.sessions[sessionId];
            const normalizedDraft = draft?.trim() ? draft : null;
            // Keep drafts for branches whose spawn succeeded but whose snapshot
            // has not arrived. Updating a different composer must not erase them.
            const allDrafts: Record<string, string> = { ...sessionDrafts };
            Object.entries(state.sessions).forEach(([id, sess]) => {
                if (sess.draft) allDrafts[id] = sess.draft;
                else delete allDrafts[id];
            });
            if (normalizedDraft) allDrafts[sessionId] = normalizedDraft;
            else delete allDrafts[sessionId];
            sessionDrafts = allDrafts;
            saveSessionDrafts(allDrafts);
            if (!session) return state;

            const updatedSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    draft: normalizedDraft
                }
            };

            return {
                ...state,
                sessions: updatedSessions,
                sessionListViewData: buildSessionListViewData(updatedSessions)
            };
        }),
        permissionModeBusy: {},
        setPermissionModeBusy: (sessionId: string, busy: boolean) => {
            set((state) => {
                if ((state.permissionModeBusy[sessionId] === true) === busy) return state;
                const next = { ...state.permissionModeBusy };
                if (busy) next[sessionId] = true; else delete next[sessionId];
                return { ...state, permissionModeBusy: next };
            });
            // Busy released (the user's own mode RPC settled): re-scan pending
            // requests that were skipped while busy (B-262 T2 edge c).
            if (!busy && permissionEnforcer) {
                const state = get();
                const session = state.sessions[sessionId];
                if (!session) return;
                const decisions = collectYoloDecisions({
                    sessionId,
                    metadata: session.metadata,
                    controlledByUser: session.agentState?.controlledByUser,
                    presence: session.presence,
                    localMode: session.permissionMode,
                    resolvedMode: session.permissionMode,
                    overrides: state.settings.agentDefaultOverrides,
                    busy: false,
                    requests: Object.entries(session.agentState?.requests ?? {}).map(([id, r]) => ({ id, tool: r.tool, kind: r.kind })),
                });
                if (decisions.length > 0) {
                    const run = permissionEnforcer;
                    queueMicrotask(() => { try { run(decisions); } catch (error) { console.warn('[yolo-enforcement] enforcer failed', error); } });
                }
            }
        },
        yoloAutoApproved: {},
        markYoloAutoApproved: (sessionId: string, requestId: string) => set((state) => ({
            ...state,
            yoloAutoApproved: { ...state.yoloAutoApproved, [sessionId]: { ...(state.yoloAutoApproved[sessionId] ?? {}), [requestId]: true } },
        })),
        updateSessionPermissionMode: (sessionId: string, mode: string | null) => set((state) => {
            const session = state.sessions[sessionId];

            // Spawn returns the id before its session snapshot necessarily
            // lands in Zustand. Persist the explicit mode now so applySessions
            // can attach it when that snapshot arrives and the first message
            // cannot fall back to a different code default.
            sessionPermissionModes = withSessionPermissionMode(sessionPermissionModes, sessionId, mode);
            saveSessionPermissionModes(sessionPermissionModes);

            if (!session) return state;

            // Update the session with the new permission mode
            const updatedSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    permissionMode: mode
                }
            };

            // No need to rebuild sessionListViewData since permission mode doesn't affect the list display
            return {
                ...state,
                sessions: updatedSessions
            };
        }),
        updateSessionModelMode: (sessionId: string, mode: string | null) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;

            // Update the session with the new model mode
            const updatedSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    modelMode: mode
                }
            };

            // Persist only explicit overrides; null/missing means code default.
            const allModes: Record<string, string> = {};
            Object.entries(updatedSessions).forEach(([id, sess]) => {
                if (sess.modelMode) {
                    allModes[id] = sess.modelMode;
                }
            });
            saveSessionModelModes(allModes);

            // No need to rebuild sessionListViewData since model mode doesn't affect the list display
            return {
                ...state,
                sessions: updatedSessions
            };
        }),
        updateSessionEffortLevel: (sessionId: string, level: string | null) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;

            const updatedSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    effortLevel: level
                }
            };

            // Persist effort levels so the selection survives app restart (#1028).
            const allLevels: Record<string, string> = {};
            Object.entries(updatedSessions).forEach(([id, sess]) => {
                if (sess.effortLevel) {
                    allLevels[id] = sess.effortLevel;
                }
            });
            saveSessionEffortLevels(allLevels);

            return {
                ...state,
                sessions: updatedSessions
            };
        }),
        updateSessionContextMode: (sessionId: string, mode: string | null) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;
            const updatedSessions = {
                ...state.sessions,
                [sessionId]: { ...session, contextMode: mode },
            };
            const allModes: Record<string, string> = {};
            Object.entries(updatedSessions).forEach(([id, sess]) => {
                if (sess.contextMode) allModes[id] = sess.contextMode;
            });
            saveSessionContextModes(allModes);
            return { ...state, sessions: updatedSessions };
        }),
        resetSessionAgentOverrides: (sessionId: string) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session) return state;

            const updatedSessions = {
                ...state.sessions,
                [sessionId]: {
                    ...session,
                    permissionMode: null,
                    modelMode: null,
                    effortLevel: null,
                }
            };

            const permissionModes: Record<string, string> = {};
            const modelModes: Record<string, string> = {};
            const effortLevels: Record<string, string> = {};
            Object.entries(updatedSessions).forEach(([id, sess]) => {
                if (sess.permissionMode) permissionModes[id] = sess.permissionMode;
                if (sess.modelMode) modelModes[id] = sess.modelMode;
                if (sess.effortLevel) effortLevels[id] = sess.effortLevel;
            });
            sessionPermissionModes = permissionModes;
            saveSessionPermissionModes(sessionPermissionModes);
            saveSessionModelModes(modelModes);
            saveSessionEffortLevels(effortLevels);

            return {
                ...state,
                sessions: updatedSessions
            };
        }),
        // B-265: optimistic archive intent for the tab that performed the
        // transition; the server's update-session confirms (or corrects) it.
        setSessionArchivedAtLocal: (sessionId: string, archivedAt: number | null) => set((state) => {
            const session = state.sessions[sessionId];
            if (!session || session.archivedAt === archivedAt) return state;
            const updatedSessions = { ...state.sessions, [sessionId]: { ...session, archivedAt } };
            return {
                ...state,
                sessions: updatedSessions,
                sessionListViewData: buildSessionListViewData(updatedSessions, state.unreadSessionIds),
            };
        }),
        setSessionActiveLocal: (sessionId: string, active: boolean) => set((state) => {
            if (active) releaseSessionInactive(sessionId);
            else holdSessionInactive(sessionId);
            const session = state.sessions[sessionId];
            if (!session || session.active === active) return state;

            // Keep activeAt / presence consistent with how applySessions derives
            // them so the optimistic row matches a real inactive session: when we
            // deactivate, stamp "last seen" = now and flip presence to a timestamp.
            const now = Date.now();
            const updatedSession: Session = {
                ...session,
                active,
                activeAt: active ? session.activeAt : now,
                presence: active ? 'online' : now,
            };
            const updatedSessions = {
                ...state.sessions,
                [sessionId]: updatedSession,
            };

            // active flag drives the active/inactive grouping, so the list view
            // must be rebuilt for the change to show immediately.
            const sessionListViewData = buildSessionListViewData(
                updatedSessions,
                state.unreadSessionIds,
            );

            return {
                ...state,
                sessions: updatedSessions,
                sessionListViewData,
            };
        }),
        getSessionPathKey: (sessionId: string): string | null => {
            const session = get().sessions[sessionId];
            if (!session?.metadata?.machineId || !session?.metadata?.path) return null;
            return `${session.metadata.machineId}:${session.metadata.path}`;
        },
        applyMachines: (machines: Machine[], replace: boolean = false) => set((state) => {
            // Either replace all machines or merge updates
            let mergedMachines: Record<string, Machine>;

            if (replace) {
                // Replace entire machine state (used by fetchMachines)
                mergedMachines = {};
                machines.forEach(machine => {
                    mergedMachines[machine.id] = machine;
                });
            } else {
                // Merge individual updates (used by update-machine)
                mergedMachines = { ...state.machines };
                machines.forEach(machine => {
                    mergedMachines[machine.id] = machine;
                });
            }

            // Rebuild sessionListViewData to reflect machine changes
            const sessionListViewData = buildSessionListViewData(
                state.sessions
            );

            return {
                ...state,
                machines: mergedMachines,
                sessionListViewData
            };
        }),
        deleteMachine: (machineId: string) => set((state) => {
            if (!state.machines[machineId]) {
                return state;
            }
            const { [machineId]: _removed, ...remaining } = state.machines;
            return {
                ...state,
                machines: remaining,
                sessionListViewData: buildSessionListViewData(state.sessions)
            };
        }),
        // Artifact methods
        applyArtifacts: (artifacts: DecryptedArtifact[]) => set((state) => {
            console.log(`🗂️ Storage.applyArtifacts: Applying ${artifacts.length} artifacts`);
            const mergedArtifacts = { ...state.artifacts };
            artifacts.forEach(artifact => {
                mergedArtifacts[artifact.id] = artifact;
            });
            console.log(`🗂️ Storage.applyArtifacts: Total artifacts after merge: ${Object.keys(mergedArtifacts).length}`);
            
            return {
                ...state,
                artifacts: mergedArtifacts
            };
        }),
        addArtifact: (artifact: DecryptedArtifact) => set((state) => {
            const updatedArtifacts = {
                ...state.artifacts,
                [artifact.id]: artifact
            };
            
            return {
                ...state,
                artifacts: updatedArtifacts
            };
        }),
        updateArtifact: (artifact: DecryptedArtifact) => set((state) => {
            const updatedArtifacts = {
                ...state.artifacts,
                [artifact.id]: artifact
            };
            
            return {
                ...state,
                artifacts: updatedArtifacts
            };
        }),
        deleteArtifact: (artifactId: string) => set((state) => {
            const { [artifactId]: _, ...remainingArtifacts } = state.artifacts;
            
            return {
                ...state,
                artifacts: remainingArtifacts
            };
        }),
        deleteSession: (sessionId: string) => set((state) => {
            // Tombstone first so any concurrently-processing update or fetch
            // can no longer re-insert this session via applySessions.
            deletedSessionTombstones.add(sessionId);

            // B-322: module-level lease state is invisible to this cleanup
            // unless it is named here — same leak shape B-312 fixed for the
            // unread dot. Drops the Map entry and clears the pending timer.
            forgetHeartbeat(sessionId);

            // Remove session from sessions
            const { [sessionId]: deletedSession, ...remainingSessions } = state.sessions;
            
            // Remove session messages if they exist
            const { [sessionId]: deletedMessages, ...remainingSessionMessages } = state.sessionMessages;
            
            const { [sessionId]: _fileCache, ...remainingFileCache } = state.sessionFileCache;

            // Clear drafts, permission modes, model modes, effort levels from persistent storage
            const drafts = loadSessionDrafts();
            delete drafts[sessionId];
            sessionDrafts = drafts;
            saveSessionDrafts(drafts);

            const modes = loadSessionPermissionModes();
            delete modes[sessionId];
            sessionPermissionModes = modes;
            saveSessionPermissionModes(sessionPermissionModes);

            const modelModes = loadSessionModelModes();
            delete modelModes[sessionId];
            saveSessionModelModes(modelModes);

            const effortLevels = loadSessionEffortLevels();
            delete effortLevels[sessionId];
            saveSessionEffortLevels(effortLevels);

            const contextModes = loadSessionContextModes();
            delete contextModes[sessionId];
            saveSessionContextModes(contextModes);

            // B-312: a deleted session must not leave a persisted red dot behind
            let unreadSessionIds = state.unreadSessionIds;
            if (unreadSessionIds.has(sessionId)) {
                unreadSessionIds = new Set(unreadSessionIds);
                unreadSessionIds.delete(sessionId);
                saveUnreadSessionIds(unreadSessionIds);
            }

            // Rebuild sessionListViewData without the deleted session
            const sessionListViewData = buildSessionListViewData(remainingSessions, unreadSessionIds);

            return {
                ...state,
                sessions: remainingSessions,
                // B-619: the sidebar reads THIS lane (useSessions); without this
                // line a deleted / un-shared session kept its row until the next
                // /v1/sessions refetch. Marker strings ('online'/'offline') stay.
                sessionsData: state.sessionsData
                    ? state.sessionsData.filter((item) => typeof item === 'string' || item.id !== sessionId)
                    : state.sessionsData,
                sessionMessages: remainingSessionMessages,
                sessionFileCache: remainingFileCache,
                sessionListViewData,
                unreadSessionIds
            };
        }),
        // Friend management methods
        applyFriends: (friends: UserProfile[]) => set((state) => {
            const mergedFriends = { ...state.friends };
            friends.forEach(friend => {
                mergedFriends[friend.id] = friend;
            });
            return {
                ...state,
                friends: mergedFriends,
                friendsLoaded: true  // Mark as loaded after first fetch
            };
        }),
        applyRelationshipUpdate: (event: RelationshipUpdatedEvent) => set((state) => {
            const { fromUserId, toUserId, status, action, fromUser, toUser } = event;
            const currentUserId = state.profile.id;
            
            // Update friends cache
            const updatedFriends = { ...state.friends };
            
            // Determine which user profile to update based on perspective
            const otherUserId = fromUserId === currentUserId ? toUserId : fromUserId;
            const otherUser = fromUserId === currentUserId ? toUser : fromUser;
            
            if (action === 'deleted' || status === 'none') {
                // Remove from friends if deleted or status is none
                delete updatedFriends[otherUserId];
            } else if (otherUser) {
                // Update or add the user profile with current status
                updatedFriends[otherUserId] = otherUser;
            }
            
            return {
                ...state,
                friends: updatedFriends
            };
        }),
        getFriend: (userId: string) => {
            return get().friends[userId];
        },
        getAcceptedFriends: () => {
            const friends = get().friends;
            return Object.values(friends).filter(friend => friend.status === 'friend');
        },
        // User cache methods
        applyUsers: (users: Record<string, UserProfile | null>) => set((state) => ({
            ...state,
            users: { ...state.users, ...users }
        })),
        getUser: (userId: string) => {
            return get().users[userId];  // Returns UserProfile | null | undefined
        },
        assumeUsers: async (userIds: string[]) => {
            // This will be implemented in sync.ts as it needs access to credentials
            // Just a placeholder here for the interface
            const { sync } = await import('./sync');
            return sync.assumeUsers(userIds);
        },
        // Feed methods
        applyFeedItems: (items: FeedItem[]) => set((state) => {
            // Always mark feed as loaded even if empty
            if (items.length === 0) {
                return {
                    ...state,
                    feedLoaded: true  // Mark as loaded even when empty
                };
            }

            // Create a map of existing items for quick lookup
            const existingMap = new Map<string, FeedItem>();
            state.feedItems.forEach(item => {
                existingMap.set(item.id, item);
            });

            // Process new items
            const updatedItems = [...state.feedItems];
            let head = state.feedHead;
            let tail = state.feedTail;

            items.forEach(newItem => {
                // Remove items with same repeatKey if it exists
                if (newItem.repeatKey) {
                    const indexToRemove = updatedItems.findIndex(item =>
                        item.repeatKey === newItem.repeatKey
                    );
                    if (indexToRemove !== -1) {
                        updatedItems.splice(indexToRemove, 1);
                    }
                }

                // Add new item if it doesn't exist
                if (!existingMap.has(newItem.id)) {
                    updatedItems.push(newItem);
                }

                // Update head/tail cursors
                if (!head || newItem.counter > parseInt(head.substring(2), 10)) {
                    head = newItem.cursor;
                }
                if (!tail || newItem.counter < parseInt(tail.substring(2), 10)) {
                    tail = newItem.cursor;
                }
            });

            // Sort by counter (desc - newest first)
            updatedItems.sort((a, b) => b.counter - a.counter);

            return {
                ...state,
                feedItems: updatedItems,
                feedHead: head,
                feedTail: tail,
                feedLoaded: true  // Mark as loaded after first fetch
            };
        }),
        clearFeed: () => set((state) => ({
            ...state,
            feedItems: [],
            feedHead: null,
            feedTail: null,
            feedHasMore: false,
            feedLoaded: false,  // Reset loading flag
            friendsLoaded: false  // Reset loading flag
        })),
        markSessionRead: (sessionId: string) => set((state) => {
            if (!state.unreadSessionIds.has(sessionId)) return state;
            const next = new Set(state.unreadSessionIds);
            next.delete(sessionId);
            saveUnreadSessionIds(next);
            return {
                ...state,
                unreadSessionIds: next,
                sessionListViewData: buildSessionListViewData(state.sessions, next),
            };
        }),
        markSessionUnread: (sessionId: string) => set((state) => {
            if (state.unreadSessionIds.has(sessionId)) return state;
            const next = new Set(state.unreadSessionIds);
            next.add(sessionId);
            saveUnreadSessionIds(next);
            return {
                ...state,
                unreadSessionIds: next,
                sessionListViewData: buildSessionListViewData(state.sessions, next),
            };
        }),
        setCurrentViewingSession: (sessionId: string | null) => set((state) => {
            if (state.currentViewingSessionId === sessionId) return state;
            // If switching to a new session, mark it as read
            const next = sessionId && state.unreadSessionIds.has(sessionId)
                ? (() => { const s = new Set(state.unreadSessionIds); s.delete(sessionId); return s; })()
                : state.unreadSessionIds;
            // opening the session is the ONLY clear path today (markSessionRead has
            // no callers) — persist it or the dot comes back on the next reload
            if (next !== state.unreadSessionIds) saveUnreadSessionIds(next);
            return {
                ...state,
                currentViewingSessionId: sessionId,
                unreadSessionIds: next,
                ...(next !== state.unreadSessionIds ? {
                    sessionListViewData: buildSessionListViewData(state.sessions, next),
                } : {}),
            };
        }),
    }
});

export function useSessions() {
    return storage(useShallow((state) => state.isDataReady ? state.sessionsData : null));
}

export function useSession(id: string): Session | null {
    return storage(useShallow((state) => state.sessions[id] ?? null));
}

/**
 * B-311: just the "is the agent working" bit.
 *
 * `useSession` shallow-compares the whole Session, and the CLI's 2s keepAlive
 * moves `activeAt` on every beat — so every subscriber re-rendered twice a
 * second whether or not anything it displayed had changed. Components that
 * only need the boolean subscribe here instead.
 */
export function useSessionThinking(id: string): boolean {
    return storage((state) => state.sessions[id]?.thinking === true);
}

/**
 * Sessions that need the user's attention right now: online and blocked on a
 * pending permission request. Drives the "needs attention" queue in the sidebar
 * so the user can jump straight to whatever is waiting on them.
 */
export function useAttentionSessions(): Session[] {
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [] as Session[];
        return Object.values(state.sessions).filter((s) =>
            // B-091/B-105: hidden sessions (assistant, terminal mirrors) are
            // not tasks — they must not inflate the sidebar/board attention
            // badge either (presence is meaningless for a mirror anyway).
            !isHiddenSession(s) &&
            s.presence === 'online' &&
            (
                (!!s.agentState?.requests && Object.keys(s.agentState!.requests!).length > 0) ||
                // Task Board V2: a daemon-side LLM 'review'/'blocked' verdict
                // also demands attention — same online gate, so the sidebar
                // badge and the board's attention column agree.
                s.metadata?.board?.attention === 'review' ||
                s.metadata?.board?.attention === 'blocked'
            )
        );
    }));
}

const emptyArray: unknown[] = [];

export function useSessionMessages(sessionId: string): {
    messages: Message[],
    isLoaded: boolean,
    hasMoreOlder: boolean,
    isLoadingOlder: boolean
} {
    return storage(useShallow((state) => {
        const session = state.sessionMessages[sessionId];
        return {
            messages: session?.messages ?? emptyArray,
            isLoaded: session?.isLoaded ?? false,
            hasMoreOlder: session?.hasMoreOlder ?? false,
            isLoadingOlder: session?.isLoadingOlder ?? false
        };
    }));
}

export function useMessage(sessionId: string, messageId: string): Message | null {
    return storage(useShallow((state) => {
        const session = state.sessionMessages[sessionId];
        return session?.messagesMap[messageId] ?? null;
    }));
}

/**
 * Returns the currently-running tool for a session (name + startedAt) so the
 * status bar can show "Running Bash · 8s". Picks the most recently started
 * running tool. Returns null when nothing is running. Subscribes only to the
 * derived {name, startedAt} so per-second elapsed ticks happen in the UI, not
 * here (avoids re-subscribing on every message change).
 */
/**
 * B-311: memoised on the messages array identity. This selector runs on EVERY
 * store change — including each 2s keepAlive, which touches `sessions` and
 * leaves `sessionMessages` untouched — and a full scan of a long transcript on
 * every beat is pure waste. The array is replaced whenever messages actually
 * change, so identity is an exact cache key.
 */
const runningToolCache = new WeakMap<object, { name: string; startedAt: number } | null>();

export function useSessionRunningTool(sessionId: string): { name: string; startedAt: number } | null {
    return storage(useShallow((state) => {
        const session = state.sessionMessages[sessionId];
        if (!session) return null;
        const cached = runningToolCache.get(session.messages);
        if (cached !== undefined) return cached;
        const best = currentRunningTool(session.messages);
        runningToolCache.set(session.messages, best);
        return best;
    }));
}

export function useSessionUsage(sessionId: string) {
    return storage(useShallow((state) => {
        const session = state.sessionMessages[sessionId];
        return session?.reducerState?.latestUsage ?? null;
    }));
}

export function useSettings(): Settings {
    return storage(useShallow((state) => state.settings));
}

export function useSettingMutable<K extends keyof Settings>(name: K): [Settings[K], (value: Settings[K]) => void] {
    const setValue = React.useCallback((value: Settings[K]) => {
        sync.applySettings({ [name]: value });
    }, [name]);
    const value = useSetting(name);
    return [value, setValue];
}

export function useSetting<K extends keyof Settings>(name: K): Settings[K] {
    return storage(useShallow((state) => state.settings[name]));
}

export function useLocalSettings(): LocalSettings {
    return storage(useShallow((state) => state.localSettings));
}

/**
 * Every machine the account has, newest first.
 *
 * B-361: rows a NEWER row of the same install has replaced are dropped by
 * default — one host can hold several rows once a machine id is lost, and the
 * abandoned one keeps serving its frozen daemonState (ghost terminals, a
 * duplicate entry in every picker). Only OFFLINE rows are ever dropped and the
 * rule needs a full host+platform+happyHomeDir match; see
 * sync/supersededMachines.ts. `includeSuperseded` is for the machine list in
 * Settings, which must still be able to show — and delete — the leftover.
 */
export function useAllMachines(options?: { includeOffline?: boolean; includeSuperseded?: boolean }): Machine[] {
    const includeOffline = options?.includeOffline ?? false;
    const includeSuperseded = options?.includeSuperseded ?? false;
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [];
        const all = Object.values(state.machines).sort((a, b) => b.createdAt - a.createdAt);
        const machines = includeSuperseded ? all : withoutSupersededMachines(all);
        return includeOffline ? [...machines] : machines.filter((v) => v.active);
    }));
}

/** B-361: which of the account's machine rows are superseded leftovers — for
 *  the one screen that shows them anyway and needs to label them. */
export function useSupersededMachineIds(): Set<string> {
    return storage(useShallow((state) => (
        state.isDataReady ? supersededMachineIds(Object.values(state.machines)) : new Set<string>()
    )));
}

export function useMachine(machineId: string): Machine | null {
    return storage(useShallow((state) => state.machines[machineId] ?? null));
}

export function useSessionListViewData(): SessionListViewItem[] | null {
    return storage(useDeepEqual((state) => state.isDataReady ? state.sessionListViewData : null));
}

export function useAllSessions(): Session[] {
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [];
        // B-105: this lane was fully unfiltered — mirror sessions must never
        // ride it into a surface. Deliberately NOT isHiddenSession here: the
        // ASSISTANT must keep passing through — AssistantScreen resolves its
        // singleton via useAllSessions + pickAssistantSession, and filtering
        // it out would make /assistant spawn a duplicate meta-session on
        // every visit. Assistant-hiding stays at each consumer (they all
        // filter isHiddenSession / isAssistantSession themselves).
        return Object.values(state.sessions)
            .filter((s) => !isMirrorSession(s))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }));
}

export function useLocalSettingMutable<K extends keyof LocalSettings>(name: K): [LocalSettings[K], (value: LocalSettings[K]) => void] {
    const setValue = React.useCallback((value: LocalSettings[K]) => {
        storage.getState().applyLocalSettings({ [name]: value });
    }, [name]);
    const value = useLocalSetting(name);
    return [value, setValue];
}

export function useLocalSetting<K extends keyof LocalSettings>(name: K): LocalSettings[K] {
    return storage(useShallow((state) => state.localSettings[name]));
}

export function useIsSessionUnread(sessionId: string): boolean {
    return storage((state) => state.unreadSessionIds.has(sessionId));
}

// Artifact hooks
export function useArtifacts(): DecryptedArtifact[] {
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [];
        // Filter out draft artifacts from the main list
        return Object.values(state.artifacts)
            .filter(artifact => !artifact.draft)
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }));
}

export function useAllArtifacts(): DecryptedArtifact[] {
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [];
        // Return all artifacts including drafts
        return Object.values(state.artifacts).sort((a, b) => b.updatedAt - a.updatedAt);
    }));
}

export function useDraftArtifacts(): DecryptedArtifact[] {
    return storage(useShallow((state) => {
        if (!state.isDataReady) return [];
        // Return only draft artifacts
        return Object.values(state.artifacts)
            .filter(artifact => artifact.draft === true)
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }));
}

export function useArtifact(artifactId: string): DecryptedArtifact | null {
    return storage(useShallow((state) => state.artifacts[artifactId] ?? null));
}

export function useArtifactsCount(): number {
    return storage(useShallow((state) => {
        // Count only non-draft artifacts
        return Object.values(state.artifacts).filter(a => !a.draft).length;
    }));
}

export function useEntitlement(id: KnownEntitlements): boolean {
    return storage(useShallow((state) => state.purchases.entitlements[id] ?? false));
}

export function useRealtimeStatus(): 'disconnected' | 'connecting' | 'connected' | 'error' {
    return storage(useShallow((state) => state.realtimeStatus));
}

export function useRealtimeMode(): 'idle' | 'agent-speaking' | 'user-speaking' {
    return storage(useShallow((state) => state.realtimeMode));
}

export function useVoiceSessionGeneration(): number {
    return storage(useShallow((state) => state.voiceSessionGeneration));
}

export function useSocketStatus() {
    return storage(useShallow((state) => ({
        status: state.socketStatus,
        lastConnectedAt: state.socketLastConnectedAt,
        lastDisconnectedAt: state.socketLastDisconnectedAt
    })));
}

export function useSessionGitStatusFiles(sessionId: string): GitStatusFiles | null {
    return storage(useShallow((state) => {
        const pathKey = state.getSessionPathKey(sessionId);
        return pathKey ? state.pathGitStatusFiles[pathKey] ?? null : null;
    }));
}

export function useSessionProjectFiles(sessionId: string): ProjectFilesList | null {
    return storage(useShallow((state) => {
        const pathKey = state.getSessionPathKey(sessionId);
        return pathKey ? state.pathProjectFiles[pathKey] ?? null : null;
    }));
}

export function useSessionFileCache(sessionId: string, filePath: string) {
    return storage(useShallow((state) => state.sessionFileCache[sessionId]?.[filePath] ?? null));
}

export function useIsDataReady(): boolean {
    return storage(useShallow((state) => state.isDataReady));
}

export function useProfile() {
    return storage(useShallow((state) => state.profile));
}

export function useFriends() {
    return storage(useShallow((state) => state.friends));
}

export function useFriendRequests() {
    return storage(useShallow((state) => {
        // Filter friends to get pending requests (where status is 'pending')
        return Object.values(state.friends).filter(friend => friend.status === 'pending');
    }));
}

export function useAcceptedFriends() {
    return storage(useShallow((state) => {
        return Object.values(state.friends).filter(friend => friend.status === 'friend');
    }));
}

export function useFeedItems() {
    return storage(useShallow((state) => state.feedItems));
}
export function useFeedLoaded() {
    return storage((state) => state.feedLoaded);
}
export function useFriendsLoaded() {
    return storage((state) => state.friendsLoaded);
}

export function useFriend(userId: string | undefined) {
    return storage(useShallow((state) => userId ? state.friends[userId] : undefined));
}

export function useUser(userId: string | undefined) {
    return storage(useShallow((state) => userId ? state.users[userId] : undefined));
}

export function useRequestedFriends() {
    return storage(useShallow((state) => {
        // Filter friends to get sent requests (where status is 'requested')
        return Object.values(state.friends).filter(friend => friend.status === 'requested');
    }));
}
