import { useTranslation } from '@/i18n/useTranslation';
import { supportsAgentRoles } from '@/utils/agentAvailability';
import { launchOnMachine, mainLaunchProblem, type MainAgentLaunch } from './mainAgentLaunch';
/**
 * useMainAgent — resolves THE main agent (B-916a) for every surface: sidebar
 * entry, drawer, /main-agent page, ⌘K, settings, and /assistant.
 *
 * Resolution is pure (`resolveMainAgent`); this hook only wires the synced
 * stores, refreshes the KV pointer, and exposes the spawn action. Spawning is
 * NEVER automatic for a fresh account: the user enables it on a machine
 * (`enable`). Only when the account already points at a machine whose
 * session is gone (`starting`) does the drawer re-spawn there.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { storage, useAllMachines, useAllSessions, useSetting } from '@/sync/storage';
import { machineSpawnNewSession, sessionArchive } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { ASSISTANT_DIRECTORY } from './assistantConstants';
import { useAssistantStore } from './assistantStore';
import { MAIN_AGENT_OTHER_MACHINE_ERROR, resolveMainAgent, shouldWritePointerBeforeSpawn, type MainAgentState } from './mainAgent';
import { refreshMainAgentPointer, useMainAgentStore } from './mainAgentStore';

/** Pointer refresh cadence while some surface is mounted (the daemon rewrites it on rotation). */
const POINTER_REFRESH_MS = 60_000;

/**
 * Keep the KV pointer fresh. Mount ONCE per shell (MainAgentHost in AppLayout;
 * the full-viewport /assistant screen mounts its own): every other surface
 * reads the store through useMainAgentState.
 */
export function useMainAgentPointerSync(): void {
    const { credentials } = useAuth();
    useEffect(() => {
        if (!credentials) return;
        void refreshMainAgentPointer(credentials);
        const id = window.setInterval(() => {
            if (document.visibilityState === 'visible') void refreshMainAgentPointer(credentials);
        }, POINTER_REFRESH_MS);
        return () => window.clearInterval(id);
    }, [credentials]);
}

export function useMainAgentState(): MainAgentState {
    const dataReady = storage((s) => s.isDataReady);
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const legacyMachineId = useSetting('assistantMachineId');
    const pointer = useMainAgentStore((s) => s.pointer);
    const pointerStatus = useMainAgentStore((s) => s.pointerStatus);

    return useMemo(
        () => (pointerStatus === 'idle' || pointerStatus === 'loading')
            ? { kind: 'loading' as const }
            : resolveMainAgent({ dataReady, sessions, machines, pointer, legacyMachineId }),
        [dataReady, sessions, machines, pointer, pointerStatus, legacyMachineId],
    );
}

export interface MainAgentActions {
    spawning: boolean;
    spawnError: string | null;
    /** enable (or move) the main agent on a machine: spawn, then point the account at it */
    enable: (machineId: string, opts?: { forceNew?: boolean; launch?: MainAgentLaunch }) => Promise<string | null>;
    /** new conversation / move: spawn fresh on `machineId`, then archive `previousId` once the new one exists */
    replace: (machineId: string, previousId: string | null, launch?: MainAgentLaunch) => Promise<string | null>;
}

export function useMainAgentActions(): MainAgentActions {
    const { credentials } = useAuth();
    const saved = useSetting('mainAgentLaunch');
    const machines = useAllMachines({ includeOffline: true });
    const { lang } = useTranslation();
    const skipPermissions = useSetting('assistantSkipPermissions');
    const skipRef = useRef(skipPermissions);
    skipRef.current = skipPermissions;
    const busyRef = useRef(false);
    const [spawning, setSpawning] = useState(false);
    const [spawnError, setSpawnError] = useState<string | null>(null);

    const enable = useCallback(async (machineId: string, opts?: { forceNew?: boolean; launch?: MainAgentLaunch }) => {
        if (busyRef.current) return null;
        busyRef.current = true;
        setSpawning(true);
        setSpawnError(null);
        try {
            // A capable target commits the move only after its engine and account are ready.
            const launch = opts?.launch ?? launchOnMachine(machineId, saved);
            const machine = machines.find(m => m.id === machineId);
            const problem = mainLaunchProblem(machine, launch, lang.startsWith('zh'));
            if (problem) { setSpawnError(problem); return null; }
            const skip = skipRef.current && launch.engine === 'claude';
            const { pointer, pointerVersion } = useMainAgentStore.getState();
            const moving = shouldWritePointerBeforeSpawn(pointer, machineId);
            const managed = supportsAgentRoles(machine?.metadata);
            const previous = pointer?.sessionId ? storage.getState().sessions[pointer.sessionId] : undefined;
            if ((moving || opts?.forceNew) && (previous?.thinking || Object.keys(previous?.agentState?.requests ?? {}).length > 0)) {
                setSpawnError(lang.startsWith('zh') ? '请先完成主 Agent 的任务或审批，再切换。' : 'Finish the current task or approval before switching.');
                return null;
            }
            if (moving && !managed) {
                setSpawnError(lang.startsWith('zh') ? '请先升级目标机器的 CLI 再迁移主 Agent。' : 'Update the target CLI before moving your main agent.');
                return null;
            }
            const res = await machineSpawnNewSession({
                source: 'assistant',
                machineId,
                directory: ASSISTANT_DIRECTORY,
                approvedNewDirectoryCreation: true,
                agent: launch.engine,
                mainAgent: managed,
                ...(moving && managed ? { mainAgentMoveVersion: pointerVersion } : {}),
                ...(launch.agentProfileId !== undefined ? { agentProfileId: launch.agentProfileId } : {}),
                variant: 'assistant',
                ...(opts?.forceNew || (managed && moving) ? { forceNew: true } : {}),
                ...(skip ? {} : { permissionMode: 'default' }),
            });
            if (res.type !== 'success') {
                const msg = res.type === 'error' ? res.errorMessage : 'spawn-failed';
                if (msg.includes('main_agent_busy')) {
                    setSpawnError(lang.startsWith('zh') ? '主 Agent 仍在工作，完成后再切换。' : 'The main agent is working. Switch after it finishes.');
                    return null;
                }
                setSpawnError(msg.includes(MAIN_AGENT_OTHER_MACHINE_ERROR) ? MAIN_AGENT_OTHER_MACHINE_ERROR : msg);
                return null;
            }
            storage.getState().updateSessionPermissionMode(res.sessionId, skip ? 'bypassPermissions' : 'default');
            useAssistantStore.getState().setSessionId(res.sessionId);
            // keep the B-051 setting in step so older web builds open the same session
            sync.applySettings({ assistantMachineId: machineId, mainAgentLaunch: { ...launch, machineId } });
            if (credentials) await refreshMainAgentPointer(credentials);
            return res.sessionId;
        } catch {
            if (credentials) await refreshMainAgentPointer(credentials);
            setSpawnError(lang.startsWith('zh') ? '连接失败，请检查机器状态后重试。' : 'Could not connect. Check the machine and try again.');
            return null;
        } finally {
            busyRef.current = false;
            setSpawning(false);
        }
    }, [credentials, saved, machines, lang]);

    const replace = useCallback(async (machineId: string, previousId: string | null, launch?: MainAgentLaunch) => {
        const fresh = await enable(machineId, { forceNew: true, launch });
        // archive AFTER the new one exists; skip when spawn failed or an old daemon reused the id
        if (previousId && fresh && fresh !== previousId) {
            // An archive event terminates the wrapper. Never issue it across
            // machines to a potentially live process based on a cached idle flag.
            const old = storage.getState().sessions[previousId];
            if (old?.metadata?.machineId === machineId && !old.thinking && !Object.keys(old.agentState?.requests ?? {}).length) {
                await sessionArchive(previousId);
            }
        }
        return fresh;
    }, [enable]);

    return { spawning, spawnError, enable, replace };
}
