import { isTerminalToolName } from '@/utils/toolDisplay';
import { normalizePiToolCall } from '@/components/tools/piToolMapping';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { askUserQuestionDisplayAnswer, type AskQuestion } from './askUserQuestion';
import { parseLocalCommandMessage, parseTaskNotification, stripHarnessBlocks } from './harness';
import { GENERIC_TURN_FAILURE, presentServiceEvent } from './serviceEvent';
import { stripThinkingWrapper } from './thinking';
import { summarizeCompactionTurn, type CompactionSummary } from './compaction';
import { turnTests, type TestRun } from './turnTests';
import { turnDiffSummary, type TurnDiff } from './turnDiffs';
import { continueOfferStopId, isUserStopEvent } from './continueOffer';
import { userAbortedAt } from './subagentAbort';
import { isDshCompactNotice, parseDshKeyHint, parseGoalNotice } from './goalNotice';
import { LONG_CONTEXT_FALLBACK_EVENT_KIND, LONG_CONTEXT_INTERRUPTED_EVENT_KIND, LONG_CONTEXT_REFUSED_EVENT_KIND } from '@slopus/happy-wire';

export type LeafRow =
    | {
        type: 'message';
        key: string;
        message: Message;
        showMeta: boolean;
        showActions?: boolean;
        thinkingDurationMs?: number;
        /** B-355: the `file` events the user sent WITH this message. */
        attachments?: ToolCallMessage[];
        /** B-520: this answer's `<options>` are still the live suggestions. */
        optionsActive?: boolean;
        /** B-578: the latest 「已由你停止」 with nothing sent since — carries 「继续」. */
        continueOffer?: boolean;
    }
    | { type: 'toolgroup'; key: string; tools: ToolCallMessage[] };

/** B-615: how a held answer renders inside its activity row — the props its
 *  own answer row would get (see `heldAnswer`). */
export type HeldAnswer = { id: string; showMeta: boolean; showActions: boolean; optionsActive: boolean };

export type ChatRow = LeafRow | ({ type: 'compaction'; key: string } & CompactionSummary) | {
    type: 'activity';
    key: string;
    messages: Message[];
    live: boolean;
    durationSeconds?: number;
    /** B-519: the task notification that started this turn (shown as the header). */
    trigger?: Message;
    /** B-578: the turn's user stop, when its line was lifted out of the fold —
     *  the folded sub-agent cards still need it (B-317, subagentAbort.ts). */
    abortedAt?: number;
    /** B-615: a finished turn held in its live shape (`keepTurnsOpen`) — its
     *  answer is still inside this row, rendered as its own row would render
     *  it; the row must not fold while it holds it. */
    answer?: HeldAnswer;
} | {
    /** B-571: the files a finished turn changed (one neutral line at its end). */
    type: 'turn-diff';
    key: string;
    diff: TurnDiff;
} | {
    type: 'turn-tests';
    key: string;
    runs: TestRun[];
};

// A finished turn's answer can be lifted out of its activity. A missing
// duration alone cannot tell us which thought is still streaming. Use the
// ordered rows, including when pagination starts in the middle of a turn.
export function isFinishedThought(row: ChatRow, rows: readonly ChatRow[], live: boolean): boolean {
    return row.type === 'message' && row.message.kind === 'agent-text' && row.message.isThinking === true
        && (!live || row !== rows[rows.length - 1]);
}

/**
 * 把「紧邻在一条 user-text 之前的一串 `file` 事件」摘出来挂到那条消息上（B-355）。
 *
 * 附件是**用户这一轮输入的一部分**，但 reducer 把 `file` 事件归一化成了名为 `file` 的
 * tool-call（`sync/typesRaw.ts`），于是它在会话里长得像 agent 跑了个工具——一行带
 * chevron 的工具卡，浮在用户气泡上面。
 *
 * **必须在这里、在分流之前做**：`buildChatRows` 下面有三条分支，`file` 事件实测有三种
 * 落点（toolgroup 首段 / toolgroup 尾段 / 上一轮没有 final agent text 时**落进 activity
 * 折叠抽屉**）。只改 toolgroup 那一处的话，第三种落点里的附件会直接从视野里消失。
 *
 * **不许改走 `knownTools` 的 hidden 名单**那条捷径：`ChatList` 的 `isHiddenToolCall`
 * 会把它从 `chronological` 整个滤掉，连带 `agentLiveness.currentTurnMessages` 的切点和
 * 队列里的「已排队文件」标签一起坏。
 */
/**
 * `UserText` 只有普通文本那条分支会渲染附件条：task-notification、`/command` 包装和
 * `<local-command-caveat>` 各自早退或走别的形状。把附件挂到那样一条消息上等于让文件
 * 凭空消失（`file` 行已经被摘走了），所以那几种 owner 一律不摘。
 */
function rendersUserBubble(message: Message): boolean {
    if (message.kind !== 'user-text') return false;
    const raw = message.displayText ?? message.text;
    if (parseTaskNotification(raw)) return false;
    const parsed = parseLocalCommandMessage(raw);
    if (parsed.kind !== 'text') return false;
    return true;
}

export function extractUserAttachments(messages: Message[]): {
    messages: Message[];
    attachments: Map<string, ToolCallMessage[]>;
} {
    const attachments = new Map<string, ToolCallMessage[]>();
    const isFileEvent = (m: Message | undefined) => m?.kind === 'tool-call' && m.tool.name === 'file';
    if (!messages.some(isFileEvent)) return { messages, attachments };

    const kept: Message[] = [];
    let i = 0;
    while (i < messages.length) {
        if (!isFileEvent(messages[i])) {
            kept.push(messages[i]);
            i += 1;
            continue;
        }
        let end = i;
        while (end < messages.length && isFileEvent(messages[end])) end += 1;
        const owner = messages[end];
        if (owner && owner.kind === 'user-text' && rendersUserBubble(owner)) {
            // B-961c: the same ref twice is one file — a turn an older rewind
            // left doubled (its old `file` events stayed visible) shows it once.
            const seenRefs = new Set<string>();
            attachments.set(owner.id, (messages.slice(i, end) as ToolCallMessage[]).filter((file) => {
                const ref = typeof file.tool.input?.ref === 'string' ? file.tool.input.ref : null;
                if (!ref) return true;
                if (seenRefs.has(ref)) return false;
                seenRefs.add(ref);
                return true;
            }));
        } else {
            // orphan run (nothing sent with it) — leave it in the transcript so
            // the file is still visible somewhere
            kept.push(...messages.slice(i, end));
        }
        i = end;
    }
    return { messages: kept, attachments };
}

export function activityDurationSeconds(messages: Message[]): number {
    if (messages.length === 0) return 0;
    for (const m of messages) {
        if ((m.kind === 'tool-call' || (m.kind === 'agent-text' && m.isThinking)) && m.totalDurationMs != null) {
            return Math.max(0, Math.round(m.totalDurationMs / 1000));
        }
    }
    const start = Math.min(...messages.map((message) => message.createdAt));
    const end = Math.max(...messages.map((message) => {
        if (message.kind === 'tool-call') {
            return message.tool.completedAt ?? message.createdAt;
        }
        return message.createdAt;
    }));
    return Math.max(0, Math.round((end - start) / 1000));
}

function askAnswerRows(messages: Message[]): LeafRow[] {
    return messages.flatMap((message): LeafRow[] => {
        if (message.kind !== 'tool-call' || message.tool.name !== 'AskUserQuestion' || message.tool.state !== 'completed') {
            return [];
        }
        const questions = Array.isArray(message.tool.input?.questions)
            ? message.tool.input.questions as AskQuestion[]
            : [];
        const answer = askUserQuestionDisplayAnswer(questions, message.tool.result);
        if (!answer) return [];
        return [{
            type: 'message',
            key: `${message.id}:answer`,
            showMeta: false,
            message: {
                kind: 'user-text',
                id: `${message.id}:answer`,
                localId: null,
                createdAt: message.tool.completedAt ?? message.createdAt,
                text: answer,
            },
        }];
    });
}

function lastFinalAgentId(messages: Message[]): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.kind === 'agent-text' && !message.isThinking && renderableAgentText(message)) return message.id;
    }
    return null;
}

export function renderableAgentText(message: Extract<Message, { kind: 'agent-text' }>): boolean {
    const content = stripHarnessBlocks(message.text);
    return message.isThinking ? stripThinkingWrapper(content).length > 0 : content.trim().length > 0;
}

/** Keep the activity disclosure in lockstep with what its leaf views can render. */
export function isRenderableActivityMessage(message: Message): boolean {
    if (message.kind === 'agent-text') return renderableAgentText(message);
    if (message.kind !== 'agent-event') return true;
    if (message.event.type === 'ready') return false;
    if (message.event.type === 'message') {
        const presentation = presentServiceEvent(message.event.message);
        return presentation.kind !== 'hidden' && (presentation.kind !== 'subtle' || presentation.text.trim().length > 0);
    }
    return true;
}

/**
 * B-850c2: account events that end a turn and need the user (re-login, switch,
 * new session) — kept visible like a failure, never folded into the activity.
 * Same kinds as sessionAccount.ts ACCOUNT_EVENT_KINDS minus the warning.
 */
const ACCOUNT_ACTION_EVENT_KINDS: ReadonlySet<string> = new Set(['agent-profile-unavailable', 'agent-profile-auth-failed', 'agent-profile-history-rejected', LONG_CONTEXT_REFUSED_EVENT_KIND]);

/**
 * B-883b: notices the user must see even when the turn "answered" (the 1M
 * fallback before the real answer; the explicit-1M refusal before Claude
 * Code's API-error reply) — never folded into the activity.
 */
/** B-950: the CLI's 「这条记录没保存」placeholder (B-942) — the only trace of a
 *  record the server refused, so it never folds into the activity either. */
const OUTBOX_REJECTED_EVENT_KIND = 'outbox-rejected';
const PINNED_NOTICE_KINDS: ReadonlySet<string> = new Set([LONG_CONTEXT_FALLBACK_EVENT_KIND, LONG_CONTEXT_INTERRUPTED_EVENT_KIND, LONG_CONTEXT_REFUSED_EVENT_KIND, OUTBOX_REJECTED_EVENT_KIND]);

function isPinnedNotice(message: Message): boolean {
    if (message.kind !== 'agent-event' || message.event.type !== 'message') return false;
    // B-954: a /goal receipt answers what the person just asked (show, budget, Stop's pause).
    // B-970: so does the dsh answer to /compact.
    if (message.event.kind === undefined) return parseGoalNotice(message.event.message) !== null || isDshCompactNotice(message.event.message);
    return PINNED_NOTICE_KINDS.has(message.event.kind);
}

function isTurnFailure(message: Message): boolean {
    if (message.kind !== 'agent-event' || message.event.type !== 'message') return false;
    if (message.event.kind && ACCOUNT_ACTION_EVENT_KINDS.has(message.event.kind)) return true;
    // B-960: the dsh "no key" hint is the failed turn's one line.
    if (message.event.kind === undefined && parseDshKeyHint(message.event.message)) return true;
    const kind = presentServiceEvent(message.event.message).kind;
    // B-901: the crash-loop card carries the only way out — never folded away.
    return kind === 'error' || kind === 'agent-error' || kind === 'claude-auth' || kind === 'codex-crash-loop';
}

/** Failure events of an answerless turn; the reason-less "Turn failed" is
 *  dropped when a specific reason (e.g. `Codex error: …`) is there too. */
function visibleTurnFailures(messages: Message[]): Message[] {
    const failures = messages.filter(isTurnFailure);
    const generic = (candidate: Message) => candidate.kind === 'agent-event' && candidate.event.type === 'message'
        && GENERIC_TURN_FAILURE.test(candidate.event.message.trim());
    return failures.some((candidate) => !generic(candidate)) ? failures.filter((candidate) => !generic(candidate)) : failures;
}

function isCompletedTerminal(message: Message): boolean {
    return message.kind === 'tool-call' && message.tool.state === 'completed'
        && isTerminalToolName(normalizePiToolCall(message.tool).name);
}

/** Render leaf messages, optionally keeping consecutive tools in a compact group. */
export function buildLeafRows(
    messages: Message[],
    finalAgentId: string | null,
    groupConsecutiveTools: boolean | 'completed-terminal' = true,
    projectAskAnswers = true,
    attachments?: Map<string, ToolCallMessage[]>,
): LeafRow[] {
    const rows: LeafRow[] = [];
    const intermediate = new Set<string>();
    let toolFollows = false;
    for (let j = messages.length - 1; j >= 0; j--) {
        const candidate = messages[j];
        if (candidate.kind === 'user-text') toolFollows = false;
        else if (candidate.kind === 'tool-call') toolFollows = true;
        else if (candidate.kind === 'agent-text' && toolFollows) intermediate.add(candidate.id);
    }
    let i = 0;
    while (i < messages.length) {
        const message = messages[i];
        if (message.kind === 'tool-call') {
            const tools: ToolCallMessage[] = [];
            while (
                i < messages.length &&
                messages[i].kind === 'tool-call' &&
                (tools.length === 0 || groupConsecutiveTools === true ||
                    (groupConsecutiveTools === 'completed-terminal' &&
                        isCompletedTerminal(tools[0]) && isCompletedTerminal(messages[i])))
            ) {
                tools.push(messages[i] as ToolCallMessage);
                i++;
            }
            rows.push({ type: 'toolgroup', key: `${groupConsecutiveTools === 'completed-terminal' && tools.length > 1 ? 'commands' : 'tg'}-${tools[0].id}`, tools });
            if (projectAskAnswers) rows.push(...askAnswerRows(tools));
            continue;
        }

        let thinkingDurationMs: number | undefined;
        if (message.kind === 'agent-text' && message.isThinking) {
            const next = messages[i + 1];
            if (next && next.createdAt > message.createdAt) {
                thinkingDurationMs = next.createdAt - message.createdAt;
            }
        }
        rows.push({
            type: 'message',
            key: message.id,
            message,
            showMeta: message.id === finalAgentId,
            ...(intermediate.has(message.id) ? { showActions: false } : {}),
            thinkingDurationMs,
            ...(attachments?.has(message.id) ? { attachments: attachments.get(message.id) } : {}),
        });
        i++;
    }
    return rows;
}

export function isTaskNotification(message: Message): boolean {
    return message.kind === 'user-text' && parseTaskNotification(message.displayText ?? message.text) !== null;
}

/** A mid-turn notification is injected at the next step, right after a tool finished. */
export const MID_TURN_NOTIFICATION_WINDOW_MS = 60_000;

/**
 * B-519: does `messages[index]` start a new turn? Every real user message
 * does. A background task's notification does only when the running turn had
 * already finished. The SDK also delivers notifications MID-turn, at a tool
 * boundary; splitting there cut one piece of work into two half-turns with the
 * notification wedged between them (the first half folded as if it were done,
 * its answer under someone else's header). Such a notification stays inside
 * the turn instead.
 *
 * Mid-turn = the last thing before it is a tool call (or another notification)
 * that settled within MID_TURN_NOTIFICATION_WINDOW_MS of it. An answer before
 * it, or a long silence (a turn that ended on a tool call, e.g. a denied
 * permission), means the turn was over. Turn-end events are not in the
 * message list, so time is the evidence. `sync/agentLiveness.currentTurnMessages`
 * uses this same predicate — the transcript and liveness must cut turns alike.
 */
export function opensTurn(messages: readonly Message[], index: number, turnStart = 0): boolean {
    const message = messages[index];
    if (message.kind !== 'user-text') return false;
    if (!isTaskNotification(message)) return true;
    for (let j = index - 1; j >= turnStart; j--) {
        const previous = messages[j];
        if (!isRenderableActivityMessage(previous)) continue;
        if (previous.kind === 'agent-text') return !previous.isThinking;
        const settledAt = previous.kind === 'tool-call' ? previous.tool.completedAt ?? previous.createdAt : previous.createdAt;
        const recent = message.createdAt - settledAt <= MID_TURN_NOTIFICATION_WINDOW_MS;
        if (previous.kind === 'tool-call' || isTaskNotification(previous)) return !recent;
        return true;
    }
    // Nothing since the turn opened (e.g. two notifications back to back).
    return true;
}

/**
 * Group each user turn's intermediate agent work into one activity row.
 *
 * While the newest turn is live, every emitted block remains inside the open
 * activity row. Once the turn finishes, its final non-thinking agent message
 * moves out as the visible answer and the preceding work becomes collapsible.
 * Messages before the first user prompt stay as ordinary transcript rows.
 */
export function buildChatRows(
    rawMessages: Message[],
    sessionLive: boolean,
    options: {
        turnDiffs?: boolean;
        /**
         * B-615: finished turns (by opener id) built in their live shape — the
         * answer stays inside the (no longer live) activity row instead of
         * moving out into a row of its own. ChatList holds a turn that stopped
         * being the live one while the reader was scrolled up, until they
         * follow the live end again (turnHold.ts): moving the answer removes
         * the row the reader is looking at, and WebKit clamps scrollTop
         * against the layout without it — the reader was thrown 1222–2524px up.
         */
        keepTurnsOpen?: ReadonlySet<string>;
        /**
         * B-615: the live turn has draft text on screen (LiveStreamView). Its
         * activity row exists from then on, even before any message of the
         * turn is persisted: otherwise the row's header is inserted above the
         * answer the moment it lands, and the reader's text moves down by
         * the header's height (45–60px, every engine).
         */
        liveDraft?: boolean;
    } = {},
): ChatRow[] {
    // B-355: attachments belong to the user turn, so they leave the stream here —
    // BEFORE the leaf/activity split below, which has three different landing
    // places for them (see extractUserAttachments).
    const { messages, attachments: userAttachments } = extractUserAttachments(rawMessages);
    const rows: ChatRow[] = [];
    const finalAgentId = lastFinalAgentId(messages);
    let i = 0;

    while (i < messages.length) {
        const message = messages[i];
        if (message.kind !== 'user-text') {
            let end = i + 1;
            while (end < messages.length && messages[end].kind !== 'user-text') end++;
            rows.push(...buildLeafRows(messages.slice(i, end), finalAgentId));
            i = end;
            continue;
        }

        const turnStart = i + 1;
        let turnEnd = turnStart;
        while (turnEnd < messages.length && !opensTurn(messages, turnEnd, turnStart)) turnEnd++;
        const turnMessages = messages.slice(turnStart, turnEnd);
        const live = sessionLive && turnEnd === messages.length;
        // B-519: a turn started by a background task's notification reads as
        // the agent following up on that task — its activity row carries the
        // notification as its header instead of a free-floating line above a
        // bare 「耗时」 row.
        const trigger = isTaskNotification(message) ? message : undefined;
        const turnRowsStart = rows.length;
        if (!trigger) rows.push(...buildLeafRows([message], finalAgentId, true, true, userAttachments));

        // B-540: a `/compact` turn is one boundary line, not a 「耗时」 activity
        // holding two raw service events.
        const compaction = trigger ? null : summarizeCompactionTurn(turnMessages.filter(isRenderableActivityMessage), live);
        if (compaction) {
            rows.push({ type: 'compaction', key: `compaction-${message.id}`, ...compaction });
        } else if (live) {
            const activity = turnMessages.filter(isRenderableActivityMessage);
            if (activity.length > 0 || options.liveDraft) {
                rows.push({
                    type: 'activity',
                    key: `activity-${message.id}`,
                    messages: activity,
                    live: true,
                    ...(trigger ? { trigger } : {}),
                });
                rows.push(...askAnswerRows(turnMessages));
            }
        } else {
            let finalIndex = -1;
            for (let j = turnMessages.length - 1; j >= 0; j--) {
                const candidate = turnMessages[j];
                if (candidate.kind === 'agent-text' && !candidate.isThinking && renderableAgentText(candidate)) {
                    finalIndex = j;
                    break;
                }
            }

            if (finalIndex >= 0 && options.keepTurnsOpen?.has(message.id)) {
                const activity = turnMessages.filter(isRenderableActivityMessage);
                const finalMessage = turnMessages[finalIndex];
                rows.push({
                    type: 'activity',
                    key: `activity-${message.id}`,
                    messages: activity,
                    live: false,
                    durationSeconds: finalMessage.kind === 'agent-text' && finalMessage.totalDurationMs != null
                        ? Math.max(0, Math.round(finalMessage.totalDurationMs / 1000))
                        : activityDurationSeconds(activity),
                    ...(trigger ? { trigger } : {}),
                    answer: heldAnswer(turnMessages.slice(finalIndex), finalAgentId),
                });
                rows.push(...askAnswerRows(turnMessages));
            } else if (finalIndex < 0) {
                // B-487: a turn that ended without an answer ends on its
                // failure — keep that visible instead of folding it into the
                // collapsed activity where nobody opens it.
                // B-578: so does a turn the user stopped — the stop line (and its
                // 「继续」) stays visible instead of folding away.
                const renderable = turnMessages.filter(isRenderableActivityMessage);
                const failures = visibleTurnFailures(renderable);
                const ends = renderable.filter((candidate) => failures.includes(candidate) || isUserStopEvent(candidate) || isPinnedNotice(candidate));
                const activity = renderable.filter((candidate) => !isTurnFailure(candidate) && !isUserStopEvent(candidate) && !isPinnedNotice(candidate));
                const abortedAt = userAbortedAt(renderable);
                if (activity.length > 0) {
                    rows.push({
                        type: 'activity',
                        key: `activity-${message.id}`,
                        messages: activity,
                        live: false,
                        durationSeconds: activityDurationSeconds(renderable),
                        ...(trigger ? { trigger } : {}),
                        ...(abortedAt !== null ? { abortedAt } : {}),
                    });
                    rows.push(...askAnswerRows(turnMessages));
                }
                if (ends.length > 0) rows.push(...buildLeafRows(ends, finalAgentId));
            } else {
                // B-1086: Keep every non-thinking renderable answer emitted after
                // the turn's last work boundary (tool-call or mid-turn notification)
                // visible outside the fold — matching CLI `sessions read --answer`.
                // Antigravity (`agy`) frequently emits multiple trailing text blocks
                // (e.g. a main answer followed by a background-task wakeup reply or
                // text ↔ thinking flushes); folding earlier trailing answers hid
                // substantive replies behind the collapsed activity header.
                let lastWorkIndex = -1;
                for (let j = finalIndex - 1; j >= 0; j--) {
                    const candidate = turnMessages[j];
                    if (candidate.kind === 'tool-call' || candidate.kind === 'user-text') {
                        lastWorkIndex = j;
                        break;
                    }
                }
                const trailingAnswerIds = new Set<string>();
                for (let j = lastWorkIndex + 1; j <= finalIndex; j++) {
                    const candidate = turnMessages[j];
                    if (candidate.kind === 'agent-text' && !candidate.isThinking && renderableAgentText(candidate)) {
                        trailingAnswerIds.add(candidate.id);
                    }
                }
                const beforeFinal = turnMessages.slice(0, finalIndex).filter(isRenderableActivityMessage);
                const pinned = beforeFinal.filter(isPinnedNotice);
                const activity = beforeFinal.filter((candidate) => !isPinnedNotice(candidate) && !trailingAnswerIds.has(candidate.id));
                const answerMessages = [
                    ...beforeFinal.filter((candidate) => trailingAnswerIds.has(candidate.id)),
                    ...turnMessages.slice(finalIndex),
                ];
                if (pinned.length > 0) rows.push(...buildLeafRows(pinned, finalAgentId));
                if (activity.length > 0) {
                    const finalMessage = turnMessages[finalIndex];
                    const durationSeconds = finalMessage.kind === 'agent-text' && finalMessage.totalDurationMs != null
                        ? Math.max(0, Math.round(finalMessage.totalDurationMs / 1000))
                        : activityDurationSeconds([...activity, finalMessage]);
                    rows.push({
                        type: 'activity',
                        key: `activity-${message.id}`,
                        messages: activity,
                        live: false,
                        durationSeconds,
                        ...(trigger ? { trigger } : {}),
                    });
                    rows.push(...askAnswerRows(activity));
                }
                rows.push(...buildLeafRows(answerMessages, finalAgentId));
            }
        }
        // Back-to-back notifications with no work between them: an activity
        // row would fold the later ones away behind a 「0 秒」 header — show
        // them all as lines instead.
        if (trigger) {
            const index = rows.findIndex((row, k) => k >= turnRowsStart && row.type === 'activity' && row.trigger === trigger);
            const row = rows[index];
            if (row?.type === 'activity' && !row.live && row.messages.every(isTaskNotification)) {
                rows.splice(index, 1, ...buildLeafRows(row.messages, finalAgentId));
            }
        }
        // No activity row took the notification as its header (a follow-up
        // with no work): keep it as its own line, where it always was.
        if (trigger && !rows.slice(turnRowsStart).some((row) => row.type === 'activity' && row.trigger === trigger)) {
            rows.splice(turnRowsStart, 0, ...buildLeafRows([message], finalAgentId, true, true, userAttachments));
        }
        // B-571: a finished turn that wrote files ends on one rollup line.
        if (options.turnDiffs && !live && !compaction) {
            const runs = turnTests(turnMessages);
            if (runs.length) rows.push({ type: 'turn-tests', key: `turntests-${message.id}`, runs });
            const diff = turnDiffSummary(turnMessages);
            if (diff) rows.push({ type: 'turn-diff', key: `turndiff-${message.id}`, diff });
        }
        i = turnEnd;
    }

    const stopId = continueOfferStopId(messages);
    if (stopId) {
        const index = rows.findIndex((row) => row.type === 'message' && row.message.id === stopId);
        if (index >= 0) rows[index] = { ...(rows[index] as Extract<LeafRow, { type: 'message' }>), continueOffer: true };
    }
    const optionsId = liveSuggestionsMessageId(messages, finalAgentId);
    if (optionsId) {
        const index = rows.findIndex((row) => row.type === 'message' && row.message.id === optionsId);
        if (index >= 0) rows[index] = { ...(rows[index] as Extract<LeafRow, { type: 'message' }>), optionsActive: true };
        // B-615: a held answer offers its suggestions where it is.
        const held = rows.findIndex((row) => row.type === 'activity' && row.answer?.id === optionsId);
        const row = rows[held];
        if (row?.type === 'activity' && row.answer) rows[held] = { ...row, answer: { ...row.answer, optionsActive: true } };
    }
    return rows;
}

/** B-615: the props the held answer would get as its own row — the leaf row
 *  `buildChatRows` builds for it once the turn is released. */
function heldAnswer(tail: Message[], finalAgentId: string | null): HeldAnswer {
    const answer = tail[0];
    const own = buildLeafRows(tail, finalAgentId).find((leaf) => leaf.type === 'message' && leaf.message.id === answer.id);
    const leaf = own?.type === 'message' ? own : null;
    return {
        id: answer.id,
        showMeta: leaf?.showMeta ?? false,
        showActions: leaf?.showActions ?? true,
        optionsActive: false,
    };
}

/**
 * B-615: the opener id of the turn `buildChatRows` treats as the newest — the
 * live turn while the session is live. Same walk as `buildChatRows`.
 */
export function newestTurnOpenerId(rawMessages: Message[]): string | null {
    const { messages } = extractUserAttachments(rawMessages);
    let opener: string | null = null;
    let i = 0;
    while (i < messages.length) {
        if (messages[i].kind !== 'user-text') {
            i++;
            continue;
        }
        opener = messages[i].id;
        const turnStart = i + 1;
        let turnEnd = turnStart;
        while (turnEnd < messages.length && !opensTurn(messages, turnEnd, turnStart)) turnEnd++;
        i = turnEnd;
    }
    return opener;
}

/**
 * B-520: suggestions (`<options>`) belong to the latest answer only, and only
 * until anything user-side follows it — a picked suggestion, a typed reply or
 * a task notification all supersede them. Older answers' options are dropped,
 * not left as stale clickable buttons in history.
 */
export function liveSuggestionsMessageId(messages: Message[], finalAgentId: string | null): string | null {
    if (!finalAgentId) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.id === finalAgentId) return message.id;
        if (message.kind === 'user-text') return null;
    }
    return null;
}
