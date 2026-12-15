import { isAttentionActive, isStaleWrapperAttentionItem, type AttentionItem } from '@slopus/happy-wire';
import { isItemWaitingOnOwner } from '@/sync/needsYou';
import { daemonQueuesIdleRestart } from '@/screens/session/board/StaleWrapperItem';

const REPORT_LIMIT = 20;

export function buildMainAgentInbox(
    itemsBySession: Readonly<Record<string, readonly AttentionItem[]>> | null,
    mainAgentSessionId: string | null,
) {
    const all = Object.values(itemsBySession ?? {}).flat();
    const waiting = all
        .filter(isItemWaitingOnOwner)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    // B-1079: stale-wrapper CLI upgrade cards stay accessible but folded out of the urgent queue.
    const maintenance = all
        .filter((item) => isAttentionActive(item.state) && isStaleWrapperAttentionItem(item))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const recent = (mainAgentSessionId ? (itemsBySession?.[mainAgentSessionId] ?? []) : [])
        .filter((item) => item.source === 'agent' && (item.kind === 'report' || item.kind === 'decision') && !isItemWaitingOnOwner(item))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, REPORT_LIMIT);
    return {
        waiting,
        maintenance,
        reports: recent.filter((item) => isAttentionActive(item.state)),
        closedReports: recent.filter((item) => !isAttentionActive(item.state)),
    };
}

/** Open stale-wrapper items whose machine is online and supports queued idle restarts. */
export function restartableMaintenanceItems(
    items: readonly AttentionItem[],
    sessions: Readonly<Record<string, { metadata?: { machineId?: string | null } | null } | undefined>>,
    machines: Readonly<Record<string, { active?: boolean; daemonState?: unknown } | undefined>>,
): Array<{ item: AttentionItem; machineId: string }> {
    const out: Array<{ item: AttentionItem; machineId: string }> = [];
    for (const item of items) {
        if (item.state !== 'open') continue;
        const machineId = sessions[item.sessionId]?.metadata?.machineId ?? '';
        if (!machineId) continue;
        const machine = machines[machineId];
        if (!machine || !machine.active || !daemonQueuesIdleRestart(machine.daemonState)) continue;
        out.push({ item, machineId });
    }
    return out;
}
