import type { Message, ToolCall, ToolCallMessage } from './typesMessage';
import { stringifyToolCommand } from '@/utils/toolCommand';

export interface RunningToolInfo {
    name: string;
    startedAt: number;
    /** Short single-line summary of the running command/tool, when available. */
    detail: string | null;
    /**
     * B-1091: true when this tool is still running in the background after the
     * agent moved on in the same turn (a later tool step or a non-thinking
     * assistant reply landed after it), or when the tool itself is an explicit
     * background/timer task (`Monitor` / `schedule` / `isDaemon`).
     */
    background: boolean;
    /** True when a non-thinking assistant reply already landed after this tool. */
    repliedAfter: boolean;
    /** Total still-running tool calls in the current turn. */
    count: number;
}

const BACKGROUND_STEP_GAP_MS = 2_000;
const DETAIL_MAX_CHARS = 72;

function isTaskNotificationText(text: string): boolean {
    return /^\s*<task-notification>/i.test(text);
}

function asObj(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isExplicitBackgroundTool(tool: ToolCall): boolean {
    if (tool.name === 'Monitor' || tool.name === 'schedule') return true;
    const input = asObj(tool.input);
    if (!input) return false;
    if (input.agyTool === 'schedule') return true;
    if (input.isDaemon === true || input.IsDaemon === true) return true;
    const raw = asObj(input.rawInput);
    if (raw && (raw.IsDaemon === true || raw.isDaemon === true)) return true;
    return false;
}

/** Pure, DOM/i18n-free single-line summary of what a running tool is doing. */
function compactDetail(tool: ToolCall): string | null {
    const input = asObj(tool.input);
    const raw = asObj(input?.rawInput);
    const candidate =
        stringifyToolCommand(input?.command)
        ?? stringifyToolCommand(raw?.command)
        ?? stringifyToolCommand(raw?.CommandLine)
        ?? nonEmptyString(raw?.toolSummary)
        ?? nonEmptyString(raw?.Prompt)
        ?? nonEmptyString(input?.acpTitle)
        ?? nonEmptyString(asObj(input?.toolCall)?.title)
        ?? nonEmptyString(input?.file_path)
        ?? nonEmptyString(input?.path)
        ?? nonEmptyString(input?.url)
        ?? nonEmptyString(input?.query)
        ?? nonEmptyString(input?.pattern)
        ?? nonEmptyString(input?.description)
        ?? nonEmptyString(tool.description);
    if (!candidate) return null;
    const flat = candidate.replace(/\s+/g, ' ').trim();
    if (!flat || flat === tool.name || flat === `Running ${tool.name}`) return null;
    return flat.length > DETAIL_MAX_CHARS ? `${flat.slice(0, DETAIL_MAX_CHARS - 1)}…` : flat;
}

function isSubstantiveAgentReply(message: Message): boolean {
    return message.kind === 'agent-text' && !message.isThinking && message.text.trim().length > 0;
}

interface AnalyzedRunningTool {
    id: string;
    name: string;
    startedAt: number;
    detail: string | null;
    background: boolean;
    repliedAfter: boolean;
}

/**
 * Analyze running tools in the current turn (input newest-first).
 * Distinguishes blocking foreground tools from backgrounded tools that stay
 * `running` while the agent continues with subsequent steps or replies.
 */
function analyzeRunningToolsNewestFirst(newestFirst: readonly Message[]): AnalyzedRunningTool[] {
    const running: AnalyzedRunningTool[] = [];
    let sawLaterReply = false;
    let sawLaterCompletedTool = false;
    let sawLaterMultiStep = false;
    let latestLaterToolStart = -Infinity;
    let earliestLaterCompletedAt = Infinity;

    for (const message of newestFirst) {
        if (message.kind === 'user-text' && message.inputState === undefined && !isTaskNotificationText(message.displayText ?? message.text)) {
            break;
        }
        if (isSubstantiveAgentReply(message)) {
            sawLaterReply = true;
            continue;
        }
        if (message.kind !== 'tool-call') continue;

        const tool = message.tool;
        const startedAt = tool.startedAt ?? tool.createdAt;
        if (tool.state === 'running') {
            const laterStepStartedAfterGap = sawLaterCompletedTool && (latestLaterToolStart - startedAt >= BACKGROUND_STEP_GAP_MS);
            const background = isExplicitBackgroundTool(tool)
                || sawLaterReply
                || sawLaterMultiStep
                || laterStepStartedAfterGap;
            running.push({
                id: message.id,
                name: tool.name,
                startedAt,
                detail: compactDetail(tool),
                background,
                repliedAfter: sawLaterReply,
            });
        } else {
            sawLaterCompletedTool = true;
            const completedAt = tool.completedAt ?? tool.createdAt;
            if (latestLaterToolStart > completedAt) {
                // Another tool started AFTER this one finished → multiple sequential model steps occurred later.
                sawLaterMultiStep = true;
            }
            if (completedAt < earliestLaterCompletedAt) earliestLaterCompletedAt = completedAt;
        }
        if (startedAt > latestLaterToolStart) latestLaterToolStart = startedAt;
    }

    return running;
}

/**
 * The newest still-running tool call of the CURRENT turn (input newest-first).
 * Prefers a foreground blocking tool when one is active; otherwise surfaces the
 * newest background running tool with `background: true` and its detail so the
 * status bar distinguishes background waits from frozen commands (B-1091).
 */
export function currentRunningTool(newestFirst: readonly Message[]): RunningToolInfo | null {
    const running = analyzeRunningToolsNewestFirst(newestFirst);
    if (running.length === 0) return null;

    let bestForeground: AnalyzedRunningTool | null = null;
    let bestBackground: AnalyzedRunningTool | null = null;
    for (const item of running) {
        if (item.background) {
            if (!bestBackground || item.startedAt > bestBackground.startedAt) bestBackground = item;
        } else if (!bestForeground || item.startedAt > bestForeground.startedAt) {
            bestForeground = item;
        }
    }
    const chosen = bestForeground ?? bestBackground!;
    return {
        name: chosen.name,
        startedAt: chosen.startedAt,
        detail: chosen.detail,
        background: chosen.background,
        repliedAfter: chosen.repliedAfter,
        count: running.length,
    };
}

/**
 * B-1091: ids of still-running tools in a chronological turn slice that have
 * been backgrounded (the agent continued past them or they are explicit timers).
 * Shared by `ActivityMessages` / `ToolGroupView` so tool rows and the live
 * status bar agree on what is running in the background.
 */
export function backgroundRunningToolIds(chronological: readonly Message[]): ReadonlySet<string> {
    if (chronological.length === 0) return EMPTY_SET;
    let hasRunning = false;
    for (let i = 0; i < chronological.length; i++) {
        const m = chronological[i];
        if (m.kind === 'tool-call' && (m as ToolCallMessage).tool.state === 'running') {
            hasRunning = true;
            break;
        }
    }
    if (!hasRunning) return EMPTY_SET;
    const newestFirst = [...chronological].reverse();
    const running = analyzeRunningToolsNewestFirst(newestFirst);
    const ids = new Set<string>();
    for (const item of running) {
        if (item.background) ids.add(item.id);
    }
    return ids.size > 0 ? ids : EMPTY_SET;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
