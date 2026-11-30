import { summarizeTurnError } from '@slopus/happy-wire';
import type { MainAgentCopy } from '@/assistant/mainAgentCopy';
import type { TranscriptEntry } from '@/assistant/assistantView';
import { parseJsonText } from '@/components/tools/toolKeyValues';
import { toolHeader } from '@/components/tools/toolPresentation';
import type { ToolCall } from '@/sync/typesMessage';
import { explain, type MainAgentToolCopy } from './toolCards/mainAgentToolCopy';
import { bareToolName, mainAgentToolView, toolResultText, type ToolCardView } from './toolCards/mainAgentToolView';

export const MAIN_AGENT_HISTORY_PAGE = 30;

export function processingStep(
    entries: readonly TranscriptEntry[], copy: MainAgentCopy, toolCopy: MainAgentToolCopy,
): string {
    const tool = entries.slice().reverse().find((entry) => entry.tool?.state === 'running' && entry.tool.permission?.status !== 'denied')?.tool;
    if (!tool) return copy.thinkingStep;
    const name = bareToolName(tool.name);
    if (Object.hasOwn(toolCopy.tool, name)) return toolCopy.tool[name];
    const header = toolHeader(tool);
    return header?.verb ? header.label : copy.toolStep;
}

type ToolOutcome = { decision?: ToolCardView; failed?: string };

function toolOutcome(tool: ToolCall, copy: MainAgentCopy, toolCopy: MainAgentToolCopy): ToolOutcome {
    // Running steps have their own live status. Successful receipts never enter the transcript.
    if (tool.state === 'running' && tool.permission?.status !== 'denied') return {};
    const view = mainAgentToolView(tool);
    if (view?.status === 'awaiting') return view.boardItemId ? { decision: view } : {};
    if (view?.status === 'blocked') return { failed: copy.stepBlocked };
    if (tool.permission?.status === 'denied') return { failed: copy.permissionDenied };
    if (view && ['failed', 'not-approved', 'not-available'].includes(view.status)) {
        const reason = explain(view, toolCopy) ?? view.errorText;
        return { failed: reason ? summarizeTurnError(reason) : copy.unknownFailure };
    }
    if (tool.state === 'error') {
        const result = toolResultText(tool.result)?.trim();
        const reason = result && parseJsonText(result) == null ? result : null;
        return { failed: reason ? summarizeTurnError(reason) : copy.unknownFailure };
    }
    return {};
}

export type FocusedEntry =
    | { type: 'message'; entry: TranscriptEntry }
    | { type: 'approval'; entry: TranscriptEntry; card: ToolCardView }
    | { type: 'failure'; id: string; createdAt?: number; reason: string };

/** One failure per finished turn, only when there was no assistant reply. */
export function focusTurn(entries: readonly TranscriptEntry[], {
    live, copy, toolCopy, latestFailure,
}: {
    live: boolean;
    copy: MainAgentCopy;
    toolCopy: MainAgentToolCopy;
    latestFailure?: { at: number; summary: string } | null;
}): FocusedEntry[] {
    const rows: FocusedEntry[] = [];
    const mayFail = !live && !entries.some((entry) => entry.role === 'assistant');
    let failure: FocusedEntry | undefined;
    for (const entry of entries) {
        if (entry.role === 'user' || entry.role === 'assistant') {
            rows.push({ type: 'message', entry });
        } else if (entry.tool) {
            const outcome = toolOutcome(entry.tool, copy, toolCopy);
            if (outcome.decision) rows.push({ type: 'approval', entry, card: outcome.decision });
            if (mayFail && outcome.failed) {
                failure = { type: 'failure', id: entry.id, createdAt: entry.tool.completedAt ?? entry.createdAt, reason: outcome.failed };
            }
        }
    }
    const turnStart = entries[0]?.createdAt;
    if (mayFail && latestFailure && turnStart !== undefined && latestFailure.at >= turnStart) {
        failure = { type: 'failure', id: 'current-failure', createdAt: latestFailure.at, reason: latestFailure.summary };
    }
    if (failure) rows.push(failure);
    return rows;
}
