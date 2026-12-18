import { useMemo } from 'react';
import type { Message } from '@/sync/typesMessage';
import { backgroundRunningToolIds } from '@/sync/runningTool';
import { buildLeafRows, isFinishedThought, type HeldAnswer } from './chatTurns';
import { MessageView } from './MessageView';
import { ToolGroupView } from './ToolGroupView';
import { SubagentNavigationContext, useSubagentNavigation } from './subagentNavigation';

/** Shared process renderer for the main turn and subagents. Input is chronological. */
export function ActivityMessages({ messages, sessionId, stalled = false, abortedAt = null, subagentNavigation, answer }: {
    messages: Message[];
    sessionId: string;
    stalled?: boolean;
    abortedAt?: number | null;
    subagentNavigation?: 'session' | 'inline';
    /** B-615: a finished turn's answer held in here renders as its own row would
     *  (actions, meta, suggestions) — same node, so nothing moves under the reader. */
    answer?: HeldAnswer;
}) {
    const inheritedNavigation = useSubagentNavigation();
    const rows = useMemo(() => buildLeafRows(messages, null, 'completed-terminal', false), [messages]);
    const backgroundToolIds = useMemo(() => (stalled ? undefined : backgroundRunningToolIds(messages)), [messages, stalled]);
    return <SubagentNavigationContext.Provider value={subagentNavigation ?? inheritedNavigation}>{rows.map(row => {
        if (row.type === 'toolgroup') {
            return <ToolGroupView key={row.key} tools={row.tools} collapseCompleted stalled={stalled} abortedAt={abortedAt} backgroundToolIds={backgroundToolIds} />;
        }
        const held = answer?.id === row.message.id ? answer : null;
        // B-1091: a persisted non-thinking reply at the tail of a live turn
        // (e.g. while an `agy` background command keeps the turn open) stays
        // copyable/quotable immediately instead of waiting for the background task.
        const liveTrailingReply = !stalled && row.message.kind === 'agent-text' && !row.message.isThinking && row.showActions !== false;
        return <MessageView key={row.key} message={row.message} sessionId={sessionId}
            thinkingComplete={isFinishedThought(row, rows, !stalled)}
            showMeta={held?.showMeta ?? false} showActions={held?.showActions ?? liveTrailingReply}
            optionsActive={held?.optionsActive ?? false} thinkingDurationMs={row.thinkingDurationMs} />;
    })}</SubagentNavigationContext.Provider>;
}
