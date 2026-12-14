/**
 * B-516: the app's pending-session store instance, wired to the real stores,
 * plus the React bindings. The state machine itself lives in
 * ./pendingSessions.ts (dependency-injected, unit-tested without React).
 */
import { dispatchEntryOf, reportProjectUx } from './projectUx';
import { applyLocalMembership, projectsApi, projectsSnapshot, refreshProjects } from './projects';
import { markQuickSession } from '@/screens/projects/newSessionProject';
import { useEffect, useSyncExternalStore } from 'react';
import { randomUUID } from 'expo-crypto';
import { storage } from './storage';
import { sync } from './sync';
import { machineSpawnNewSession, sessionArchive, sessionKill } from './ops';
import { isTabAlive, thisTabId, withTabLock } from './tabLiveness';
import { useWorkbenchTabsStore } from './workbenchTabsStore';
import { takeNewChatDraft, loadPendingSessions, loadQueuedMessages, loadSessionDrafts, saveNewChatDraft, savePendingSessions, saveQueuedMessages } from './persistence';
import { useBoardTasks } from './boardTasks';
import { launchIssue } from '@/utils/agentAvailability';
import { normalizeAgentKey } from './agentDefaults';
import { MACHINE_CONFIG_AGENTS } from '@slopus/happy-wire';
import { codexEffortDowngrade } from './messageMeta';
import { effortLevelName } from '@/screens/session/runSetupCopy';
import {
    createPendingSessionStore,
    draftScope,
    findAdoptableSession,
    isPendingSessionId,
    migratePendingDraft,
    type PendingSessionRecord,
} from './pendingSessions';
import { hasComposer, mergeRestoredDraft, restoreFilesToComposer, restoreToComposer } from '@/screens/session/composerRestore';
import { parkAttachments, stashedAttachmentKeys, takeStashedAttachments } from '@/screens/session/useAttachments';
import { pendingAttachmentsReady, type AttachmentSendError } from './attachmentCapabilities';
import { holdPendingAttachments, releasePendingAttachments, sendPendingItem, sweepPendingAttachments, takePendingAttachments } from './pendingAttachments';
import { recordRecentMachinePath } from '@/app/recentMachinePath';
import { newSessionTimingCancel, newSessionTimingRpcReturned, newSessionTimingRpcSent } from '@/app/newSessionTiming';
import { toast } from '@/ui/Toast';
import { announceDispatched, isViewingSession } from './dispatchFeedback';
import { t } from '@/text';
import { parseSpawnAccountError, readMachineAgentProfiles, spawnAgentProfileParam } from './agentProfiles';
import { projectAccountsOf } from './accountChoice';

/** Spawn is ~1 s; a real session that has not reached the store after this goes to its draft. */
const SESSION_WAIT_MS = 30_000;
/**
 * B-849a: a Codex wrapper publishes its catalog ~0.65 s after spawn. QA26 P2-2:
 * a slow machine (catalog after ~12 s) must not hold the first message much
 * longer than main did (7.8 s to the session page) — after this it goes with
 * the machine's own default and a toast says so.
 */
const MODEL_FACTS_WAIT_MS = 3_000;
/** How often a tab looks for pending records whose owner tab has gone away. */
const RECLAIM_INTERVAL_MS = 30_000;
const PENDING_STORAGE_SUFFIX = ':pending-sessions-v1';
/** B-929: move what a composer parked under `from` to `to` (in memory, like the stash itself). */
function moveParkedFiles(from: string, to: string): void {
    parkAttachments(to, takeStashedAttachments(from));
}

/** B-929: why a pending message's files could not go out — said once, the text and files are back in the composer. */
function sayFilesReturned(kind: AttachmentSendError['kind']): void {
    if (kind === 'unsupported') toast.show(t('pendingSession.filesUnsupported'), 'error');
    else if (kind === 'upload-failed') toast.show(t('pendingSession.filesUploadFailed'), 'error');
    else if (kind === 'lost') toast.show(t('pendingSession.filesLost'), 'error');
}

function basenameOf(path: string): string {
    return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

/** This page load's identity; records it creates are owned by it. */
const TAB_ID = thisTabId();

let navigator: ((to: string) => void) | null = null;

function readDraft(id: string): string {
    return storage.getState().sessions[id]?.draft ?? loadSessionDrafts()[id] ?? '';
}

/** Delete the per-session keys a pending composer may have written (draft, queue, mode). */
export function clearPendingSessionKeys(pendingId: string): void {
    if (!isPendingSessionId(pendingId)) return;
    const state = storage.getState();
    state.updateSessionDraft(pendingId, null);
    state.updateSessionPermissionMode(pendingId, null);
    const queues = loadQueuedMessages();
    if (pendingId in queues) {
        delete queues[pendingId];
        saveQueuedMessages(queues);
    }
}

export const pendingSessions = createPendingSessionStore({
    tabId: TAB_ID,
    isOwnerAlive: isTabAlive,
    withClaimLock: (fn) => withTabLock('vh-pending-sessions-claim', fn),
    async spawn(options, launch) {
        const machineMeta = storage.getState().machines[options.machineId]?.metadata;
        const issue = machineMeta && options.agent && launchIssue(machineMeta, options.agent, t);
        if (issue) return { type: 'error', errorMessage: issue };
        newSessionTimingRpcSent();
        // B-850e: no account chosen → the project's default for this agent on this machine (explicit > project > machine).
        if (options.agentProfileId === undefined && launch?.projectId) {
            const machine = storage.getState().machines[options.machineId];
            const project = projectAccountsOf(launch.projectId, projectsSnapshot().projects);
            options = { ...options, ...spawnAgentProfileParam(readMachineAgentProfiles(machine), options.agent ?? 'claude', undefined, { project, machineId: options.machineId }) };
        }
        let result: Awaited<ReturnType<typeof machineSpawnNewSession>>;
        try {
            result = await machineSpawnNewSession(options);
        } catch (error) {
            // B-902: a thrown daemon refusal of the account is definite (nothing started), not a lost ack.
            if (parseSpawnAccountError(error instanceof Error ? error.message : String(error))) return { type: 'error', errorMessage: t('accounts.spawnUnavailable') };
            throw error;
        }
        // 铁律 17: an RPC can resolve with `{ error }` — that is a transport
        // failure (the daemon may still have spawned), not a daemon answer.
        const known = result?.type === 'success' || result?.type === 'error' || result?.type === 'requestToApproveDirectoryCreation';
        if (!known) {
            const raw = result as unknown as { error?: unknown };
            result = { type: 'error', errorMessage: typeof raw?.error === 'string' ? raw.error : 'Failed to spawn session', transport: true };
        }
        if (result.type === 'success') newSessionTimingRpcReturned(result.sessionId);
        else newSessionTimingCancel();
        // B-850c (Q3): the daemon's own refusal of an unusable account reads as a sentence.
        // B-902: the daemon throws it (RPC `{ error }`), so it also arrives as a transport error — but it
        // is a definite refusal made before any process existed, never an unknown outcome.
        if (result.type === 'error' && parseSpawnAccountError(result.errorMessage)) result = { type: 'error', errorMessage: t('accounts.spawnUnavailable') };
        return result;
    },
    hasSession: (id) => !!storage.getState().sessions[id],
    subscribeSessions: (listener) => storage.subscribe(listener),
    async sendMessage(id, text, localId, files) {
        // B-929: files are checked against the real session (an old Codex wrapper advertises none) and go all or nothing.
        const receipt = await sendPendingItem({
            metadata: storage.getState().sessions[id]?.metadata,
            send: (attachments) => sync.sendMessage(id, text, attachments ? { source: 'chat', localId, attachments, strictAttachments: true } : { source: 'chat', localId }),
            say: sayFilesReturned,
        }, localId, files);
        // B-814 §5.5.4: the item leaves this record only once the outbox has it on disk.
        await sync.whenOutboxPersisted(id);
        return receipt;
    },
    holdAttachments: holdPendingAttachments,
    releaseAttachments: releasePendingAttachments,
    restoreAttachments(id, itemIds, composerId) {
        void takePendingAttachments(itemIds).then(({ items, lost }) => {
            if (lost > 0) toast.show(t('pendingSession.filesLost'), 'error');
            if (items.length === 0) return;
            if (composerId && restoreFilesToComposer(composerId, items)) return;
            if (restoreFilesToComposer(id, items)) return;
            parkAttachments(id, items);
        });
    },
    writePermissionMode: (id, mode) => storage.getState().updateSessionPermissionMode(id, mode),
    writeModelMode: (id, mode) => storage.getState().updateSessionModelMode(id, mode),
    writeEffortLevel: (id, level) => storage.getState().updateSessionEffortLevel(id, level),
    writeContextMode: (id, mode) => storage.getState().updateSessionContextMode(id, mode),
    restoreText(id, text, composerId) {
        if (composerId && restoreToComposer(composerId, text)) return;
        if (restoreToComposer(id, text)) return;
        storage.getState().updateSessionDraft(id, mergeRestoredDraft(text, readDraft(id)));
    },
    migrateDraft(pendingId, realId) {
        // B-929: files a left pending composer parked follow its text to the real id.
        if (!hasComposer(pendingId)) moveParkedFiles(pendingId, realId);
        migratePendingDraft(pendingId, realId, {
            hasComposer,
            readDraft,
            restoreToComposer,
            writeDraft: (id, text) => storage.getState().updateSessionDraft(id, text),
            clearKeys: clearPendingSessionKeys,
        });
    },
    clearKeys: clearPendingSessionKeys,
    readDraft,
    hasParkedFiles: (id) => stashedAttachmentKeys().includes(id),
    stashNewChatDraft: (text, record) => saveNewChatDraft(draftScope(record), record.pendingId, text),
    takeNewChatDraft: (record) => takeNewChatDraft(draftScope(record), { id: record.pendingId })?.text ?? '',
    writeDraft: (id, text) => storage.getState().updateSessionDraft(id, text),
    killSession(sessionId) {
        void (async () => {
            const killed = await sessionKill(sessionId);
            if (!killed.success) await sessionArchive(sessionId);
        })().catch((error) => console.warn('[pending-session] could not stop a cancelled session', error));
    },
    onSpawned(record, realId) {
        useWorkbenchTabsStore.getState().resolvePending(record.pendingId, realId);
        recordRecentMachinePath(record.machineId, record.path);
        // B-757: 快捷新建 opened no dialog — its page says once which project it landed in.
        if (record.source === 'quick') markQuickSession(realId);
        // B-651 ①: where sessions are dispatched from, and whether they land in a project.
        reportProjectUx({ kind: 'dispatch', entry: dispatchEntryOf(record.source), inProject: !!record.onSpawnedProject });
        if (record.onSpawnedTask) useBoardTasks.getState().attachSession(record.onSpawnedTask.taskId, realId);
        // Left the pending page before the session started: say where it went (dispatchFeedback).
        if (!isViewingSession(record.pendingId) && !isViewingSession(realId)) announceDispatched({ sessionId: realId, name: basenameOf(record.path) });
        // B-648: join the project before the first message goes out (held back by the store).
        if (record.onSpawnedProject) {
            const { projectId } = record.onSpawnedProject;
            applyLocalMembership(projectId, [realId]);
            return projectsApi.addMembers(projectId, [realId]).then(() => { void refreshProjects(); });
        }
    },
    notifyFailure(record) {
        // Not sticky: on a phone a lingering toast covers the header. The
        // sidebar row keeps the failure reachable after it fades.
        toast.show(t('pendingSession.failedToast'), 'error', { onAction: () => navigator?.(`/session/${record.pendingId}`) });
    },
    load: loadPendingSessions,
    save: savePendingSessions,
    now: () => Date.now(),
    newId: () => randomUUID().replace(/-/g, '').slice(0, 16),
    sessionWaitMs: SESSION_WAIT_MS,
    hasModelFacts: (id, agent, hasFiles) => {
        const metadata = storage.getState().sessions[id]?.metadata;
        if (hasFiles && !pendingAttachmentsReady(agent, metadata)) return false;
        return !MACHINE_CONFIG_AGENTS.includes(normalizeAgentKey(agent)) || !!metadata?.models?.length;
    },
    modelFactsWaitMs: MODEL_FACTS_WAIT_MS,
    notifyModelFactsTimeout(record) {
        const meta = storage.getState().machines[record.machineId]?.metadata;
        toast.show(t('pendingSession.modelsTimeout', { machine: meta?.displayName || meta?.host || record.machineId.slice(0, 8) }), 'info');
    },
    holdForEffort(id) {
        const { sessions, settings } = storage.getState();
        const session = sessions[id];
        const downgrade = session ? codexEffortDowngrade(session, settings) : null;
        if (!downgrade) return false;
        toast.show(t('pendingSession.effortHeld', { level: effortLevelName(downgrade.requested, downgrade.requested, t as any) }), 'error');
        return true;
    },
});

export { isPendingSessionId };

// B-929: stored copies whose outbox item is gone (sent / dropped while no tab of ours ran).
void sweepPendingAttachments(new Set(pendingSessions.list().flatMap((record) => record.outbox.map((item) => item.id))));

/** Initial composer text of a pending page (a pending id has no session to carry `draft`). */
export function pendingDraft(pendingId: string): string {
    return readDraft(pendingId);
}

/** The pending record a `/session/:id` route belongs to (pending id or its real id). */
export function usePendingRecord(routeId: string | undefined): PendingSessionRecord | undefined {
    return useSyncExternalStore(pendingSessions.subscribe, () => pendingSessions.forRoute(routeId), () => undefined);
}

let listCache: { version: number; list: PendingSessionRecord[] } | null = null;
function listSnapshot(): PendingSessionRecord[] {
    const version = pendingSessions.version();
    if (!listCache || listCache.version !== version) listCache = { version, list: pendingSessions.list() };
    return listCache.list;
}
export function usePendingList(): PendingSessionRecord[] {
    return useSyncExternalStore(pendingSessions.subscribe, listSnapshot, listSnapshot);
}

/** Lost-ack candidate for a failed record (null when nothing matches). */
export function useAdoptableSession(record: PendingSessionRecord | undefined): string | null {
    return storage((state) => {
        if (!record || record.state !== 'failed') return null;
        const claimed = new Set(pendingSessions.list().flatMap((r) => (r.realId ? [r.realId] : [])));
        return findAdoptableSession(record, Object.values(state.sessions), normalizeAgentKey, claimed);
    });
}

/** Mounted once in AppLayout: gives failure toasts a navigator and resumes records after a reload. */
export function usePendingSessionBridge(navigate: (to: string) => void): void {
    useEffect(() => {
        navigator = navigate;
        return () => { if (navigator === navigate) navigator = null; };
    }, [navigate]);
    useEffect(() => {
        void pendingSessions.resume();
        // Other tabs' writes (create / land / discard) — refresh memory, then
        // pick up anything a closed tab left behind.
        const onStorage = (event: StorageEvent) => {
            if (event.key === null || event.key.endsWith(PENDING_STORAGE_SUFFIX)) pendingSessions.refresh();
        };
        window.addEventListener('storage', onStorage);
        const timer = setInterval(() => { void pendingSessions.resume(); }, RECLAIM_INTERVAL_MS);
        return () => {
            window.removeEventListener('storage', onStorage);
            clearInterval(timer);
        };
    }, []);
}
