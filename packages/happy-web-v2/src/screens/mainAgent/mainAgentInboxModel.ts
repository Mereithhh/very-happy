import { isAttentionActive, type AttentionItem } from '@slopus/happy-wire';
import { isItemWaitingOnOwner } from '@/sync/needsYou';

const REPORT_LIMIT = 20;

export function buildMainAgentInbox(
    itemsBySession: Readonly<Record<string, readonly AttentionItem[]>> | null,
    mainAgentSessionId: string | null,
) {
    const waiting = Object.values(itemsBySession ?? {}).flat()
        .filter(isItemWaitingOnOwner)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const recent = (mainAgentSessionId ? (itemsBySession?.[mainAgentSessionId] ?? []) : [])
        .filter((item) => item.source === 'agent' && (item.kind === 'report' || item.kind === 'decision') && !isItemWaitingOnOwner(item))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, REPORT_LIMIT);
    return {
        waiting,
        reports: recent.filter((item) => isAttentionActive(item.state)),
        closedReports: recent.filter((item) => !isAttentionActive(item.state)),
    };
}
