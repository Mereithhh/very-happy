import { isTerminalToolName, getTerminalToolCommand } from '@/utils/toolDisplay';
/**
 * ToolGroupView — a run of consecutive tool calls rendered as a single
 * collapsible block. Labels share conversation typography; only commands and
 * paths use mono. A single state icon describes live sub-agent tasks.
 */
import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronRight, AlertTriangle, Bot, Check, Square } from 'lucide-react';
import type { ToolCallMessage } from '@/sync/typesMessage';
import { sameItems } from './rowMemo';
import { useTranslation } from '@/i18n/useTranslation';
import { previewToolCall } from './previewTools';
import { PreviewToolRow } from './PreviewToolRow';
import { ArtifactToolRow } from '../artifacts/ArtifactToolRow';
import { artifactCardReceipt } from '../artifacts/artifactReceipt';
import { useAgentArtifactsStore } from '@/sync/agentArtifacts';
import { StatusDot, Spinner } from '@/ui';
import { CollapsePanel } from '@/ui/CollapsePanel';
import { ToolView } from './ToolView';
import { toolLabel, toolDetail, toolDetailIsProse } from './toolInfo';
import { toolFilePathOf } from './toolFilePath';
import { FilePathLink } from './FilePathLink';
import { useElapsedSeconds } from './useElapsed';
import { formatElapsed } from './format';
import { useMediaQuery } from '@/app/useMediaQuery';
import { toolRunSummary } from './toolRunSummary';
import { buildSubagentSummary } from './subagentSummary';
import { presentedSubagentStatus } from './subagentAbort';
import { openSubagentPanel } from './subagentPanelState';
import { useSubagentNavigation } from './subagentNavigation';
import { AgentGlyph } from './AgentChip';
import { codexChildThreadIds, codexChildTitle, notableSubagentType } from './agentIdentity';
import { normalizePiToolCall } from '@/components/tools/piToolMapping';
import { messageTimestamp, messageTimestampRange } from './messageTimestamp';
import { RecoverableBoundary } from '@/ui/RecoverableBoundary';
import './toolgroup.css';
import './subagent.css';

type GroupState = 'running' | 'stalled' | 'error' | 'mixed' | 'done';

/**
 * B-295: `stalled` = the transcript still says `running`, but the session is
 * demonstrably not working (see sync/agentLiveness.ts). The closing
 * tool_result is exactly what a killed/restarted wrapper never sends, so this
 * state is permanent — it must read as "unfinished", never as a live pulse
 * (phosphor teal is reserved for genuinely live, docs/design-language.md).
 */
function groupState(tools: ToolCallMessage[], stalled = false): GroupState {
    const states = tools.map((m) => m.tool.state);
    if (states.some((s) => s === 'running')) return stalled ? 'stalled' : 'running';
    const errors = states.filter((s) => s === 'error').length;
    if (errors === states.length && errors > 0) return 'error';
    if (errors > 0) return 'mixed';
    return 'done';
}

/** B-260-P2: the only accent on a sub-agent row is a genuinely running lifecycle.
 *  Deliberately NOT gated on B-295's `stalled`: a background sub-agent
 *  (`async_launched`) legitimately keeps running after its launching turn ends,
 *  and its `running` is an explicit CLI lifecycle event — not the absence of a
 *  closing frame that makes a plain tool call stall.
 *  B-317: a user abort DOES gate it — see subagentAbort.ts. `aborted` covers the
 *  no-lifecycle case too, where the row would otherwise pulse off `tool.state`
 *  alone (the closing tool_result is exactly what an aborted turn delays). */
function subagentGlyph(
    status: 'running' | 'completed' | 'failed' | 'stopped' | undefined,
    toolState: string,
    aborted: boolean,
) {
    if (status === 'stopped' || (aborted && status === undefined)) return <Square size={11} className="tg-subagent-glyph" aria-hidden />;
    if (status === 'running' || (status === undefined && toolState === 'running')) return <Spinner size={16} className="tg-subagent-spinner" />;
    if (status === 'failed' || (status === undefined && toolState === 'error')) return <AlertTriangle size={16} className="tg-subagent-error" aria-hidden />;
    if (status === 'completed') return <Check size={13} className="tg-subagent-glyph" aria-hidden />;
    // No lifecycle from the CLI (old wrapper / stub completion): neutral, no claim.
    return <Bot size={13} className="tg-subagent-glyph" aria-hidden />;
}

function ToolRow({
    message: rawMessage,
    defaultOpen,
    collapseOnComplete = false,
    stalled = false,
    abortedAt = null,
    isBackground = false,
}: {
    message: ToolCallMessage;
    defaultOpen: boolean;
    collapseOnComplete?: boolean;
    /** B-295: this `running` row can no longer be live — render it unfinished. */
    stalled?: boolean;
    /** B-317: time of the user abort that ended this turn, if any. */
    abortedAt?: number | null;
    /** B-1091: running in the background while the agent moved on in the same turn. */
    isBackground?: boolean;
}) {
    const { t, lang } = useTranslation();
    const subagentNavigation = useSubagentNavigation();
    // B-353: a pi tool call carrying `piTool` is rewritten to its Claude-shaped twin
    // (bash→Bash, edit→Edit…) once here, so header label/detail and the expanded
    // ToolView all see the same identity. No `piTool` → same object, today's path.
    const message = useMemo(() => {
        const tool = normalizePiToolCall(rawMessage.tool);
        return tool === rawMessage.tool ? rawMessage : { ...rawMessage, tool };
    }, [rawMessage]);
    const tool = message.tool;
    // B-260: sub-agent rows are pointers. Their stub tool_result is not a real
    // completion, so they are exempt from collapse-on-complete, keep a neutral
    // glyph instead of a "done" status dot, and carry an always-visible
    // one-line process summary outside the disclosure panel.
    const isSubagent = tool.name === 'Task' || tool.name === 'Agent';
    const subagentSummary = isSubagent ? buildSubagentSummary(message) : null;
    const subagentStatus = isSubagent ? (presentedSubagentStatus(message, abortedAt) ?? (tool.state === 'error' ? 'failed' : undefined)) : undefined;
    const isAborted = abortedAt !== null && message.createdAt <= abortedAt;
    const [open, setOpen] = useState(defaultOpen);
    const wasRunningRef = useRef(tool.state === 'running');
    const wasBackgroundRef = useRef(isBackground);
    const bodyId = useId();
    // 与 ToolView 同一手法（它也是 useParams），避免为了一个 id 改整条 props 链
    const { id: sessionId } = useParams();
    // B-145: 带文件路径的工具，头部的 detail 变成可点——点开预览而不是折叠这一行
    const filePath = toolFilePathOf(tool);
    // B-994: an artifact publish (MCP receipt or the CLI's last line) is a card — unless this server has no `/v2/artifacts`.
    const artifactsUnsupported = useAgentArtifactsStore((s) => s.support === 'unsupported');
    const artifactReceipt = artifactsUnsupported ? null : artifactCardReceipt(tool);
    const isStalled = stalled && tool.state === 'running';
    const isBackgroundRunning = !isStalled && tool.state === 'running' && isBackground;
    const status = isStalled
        ? 'offline'
        : tool.state === 'running' ? 'thinking' : tool.state === 'error' ? 'permission' : 'connected';
    const label = toolLabel(tool);
    const detail = toolDetail(tool);
    // B-499: built-in tool details are human sentences, so they drop the mono face.
    const detailClass = `tg-tool-detail${toolDetailIsProse(tool) ? ' tg-tool-detail--prose' : ''}`;
    // A live or failed operation must surface itself even when the mobile
    // overview initially collapsed this row. Turn activity rows fold exactly
    // once on running→completed (or once a running tool moves to background,
    // B-1091); legacy tool groups preserve their old state.
    useEffect(() => {
        if ((tool.state === 'running' && !stalled && !isBackground) || tool.state === 'error') setOpen(true);
        if (collapseOnComplete && !isSubagent && tool.state === 'completed' && wasRunningRef.current) setOpen(false);
        if (collapseOnComplete && !isSubagent && isBackground && !wasBackgroundRef.current && tool.state === 'running') setOpen(false);
        wasRunningRef.current = tool.state === 'running';
        wasBackgroundRef.current = isBackground;
    }, [collapseOnComplete, isBackground, isSubagent, stalled, tool.state]);
    const subagentLine = subagentSummary && (subagentSummary.toolCount > 0 || subagentStatus) ? (
        <div className="tg-subagent-line">
            {subagentStatus
                ? `${t(`session.chat.subagentStatus.${subagentStatus}` as 'session.chat.subagentStatus.running')} · `
                : ''}
            {t('session.chat.usedTools', { count: subagentSummary.toolCount })}
            {(subagentSummary.lifecycle?.latest ?? subagentSummary.recent[subagentSummary.recent.length - 1])
                ? ` · ${t('session.chat.subagentLatest', { line: subagentSummary.lifecycle?.latest ?? subagentSummary.recent[subagentSummary.recent.length - 1] })}`
                : ''}
            {subagentSummary.lifecycle?.durationMs != null
                ? ` · ${formatElapsed(Math.round(subagentSummary.lifecycle.durationMs / 1000))}`
                : ''}
        </div>
    ) : null;

    // B-317: inside a session, a sub-agent row is a POINTER, never a disclosure.
    // Its prompt and process log open in the aside drawer instead of unfolding
    // between two paragraphs of the main conversation. Without a session route
    // (the dev harness) there is no drawer to open, so the old inline
    // disclosure below stays as the fallback.
    if (isSubagent && sessionId && subagentNavigation === 'session') {
        return (
            <div className={`tg-row${tool.state === 'error' ? ' tg-row--error' : ''}`} title={messageTimestamp(message.createdAt, lang)}>
                <button
                    type="button"
                    className={`tg-subagent-open${subagentStatus === 'failed' ? ' tg-subagent-open--failed' : ''}`}
                    onClick={() => openSubagentPanel(sessionId, message.id)}
                >
                    <span className="tg-subagent-status-slot" aria-hidden>{subagentGlyph(subagentStatus, tool.state, isAborted)}</span>
                    <span className="tg-subagent-open-title">{detail || label}</span>
                    <span className="tg-subagent-meta">
                        {/* B-614: the agent's type is part of its identity, everywhere it shows. */}
                        {notableSubagentType(subagentSummary?.subtype) && <span className="tg-subagent-kind"><AgentGlyph kind="subagent" size={13} />{notableSubagentType(subagentSummary?.subtype)}</span>}
                        {subagentStatus && <span className={`vh-pill${subagentStatus === 'running' ? ' vh-pill--live' : subagentStatus === 'failed' ? ' vh-pill--danger' : ''}`}>{t(`session.chat.subagentStatus.${subagentStatus}` as 'session.chat.subagentStatus.running')}</span>}
                        {subagentSummary && subagentSummary.toolCount > 0 && <span>{t('session.chat.usedTools', {count:subagentSummary.toolCount})}</span>}
                    </span>
                    <ChevronRight size={14} className="tg-subagent-open-cue" aria-hidden />
                </button>
            </div>
        );
    }

    // B-614: a Codex collaboration call that spawned child threads is the same
    // kind of thing as a Task sub-agent — a one-line pointer into the drawer,
    // not a generic tool row hiding its only entry inside a disclosure.
    const codexThreads = codexChildThreadIds(tool);
    if (codexThreads.length && sessionId && subagentNavigation === 'session') {
        const brief = typeof tool.input?.prompt === 'string' ? tool.input.prompt.trim().split('\n')[0] : '';
        return (
            <div className={`tg-row${tool.state === 'error' ? ' tg-row--error' : ''}`} title={messageTimestamp(message.createdAt, lang)}>
                <button type="button" className={`tg-subagent-open tg-subagent-open--codex${tool.state === 'error' ? ' tg-subagent-open--failed' : ''}`}
                    onClick={() => openSubagentPanel(sessionId, message.id)}>
                    <span className="tg-subagent-status-slot" aria-hidden>{tool.state === 'running' ? <Spinner size={16} className="tg-subagent-spinner" /> : tool.state === 'error' ? <AlertTriangle size={16} className="tg-subagent-error" /> : <AgentGlyph kind="codex" size={14} />}</span>
                    <span className="tg-subagent-open-title">{brief || codexChildTitle(tool)}</span>
                    <span className="tg-subagent-meta">
                        {brief && <span className="tg-subagent-kind"><AgentGlyph kind="codex" size={13} />{codexChildTitle(tool)}</span>}
                        <span>{t('session.chat.subagentCount', { count: codexThreads.length })}</span>
                    </span>
                    <ChevronRight size={14} className="tg-subagent-open-cue" aria-hidden />
                </button>
            </div>
        );
    }

    if (artifactReceipt && sessionId) {
        return <ArtifactToolRow receipt={artifactReceipt} title={messageTimestamp(message.createdAt, lang)} />;
    }

    const previewCall = previewToolCall(tool);
    if (previewCall && sessionId && tool.state === 'completed') {
        return <PreviewToolRow call={previewCall} sessionId={sessionId} title={messageTimestamp(message.createdAt, lang)} />;
    }

    return (
        <div className={`tg-row${tool.state === 'error' ? ' tg-row--error' : ''}`} title={messageTimestamp(message.createdAt, lang)}>
            <div className="tg-row-head-wrap">
                <button type="button" className="tg-row-head vh-disclosure-trigger" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={bodyId}>
                    <ChevronRight size={13} className={`tg-chevron${open ? ' is-open' : ''}`} />
                    {isSubagent
                        ? subagentGlyph(subagentStatus, tool.state, isAborted)
                        : <StatusDot status={status as any} size={7} pulse={tool.state === 'running' && !isStalled} />}
                    <span className="tg-tool-label">{label}</span>
                    {detail && detail !== label && !filePath && <span className={detailClass}>{detail}</span>}
                </button>
                {detail && detail !== label && filePath && sessionId && (
                    <FilePathLink path={filePath} sessionId={sessionId} label={detail} className="tg-tool-detail" />
                )}
                {detail && detail !== label && filePath && !sessionId && (
                    <span className="tg-tool-detail">{detail}</span>
                )}
                {isBackgroundRunning && <span className="tg-tool-background">{t('session.chat.toolBackground')}</span>}
                {isStalled && <span className="tg-tool-stalled">{t('session.chat.toolInterrupted')}</span>}
            </div>
            {subagentLine}
            <CollapsePanel id={bodyId} className="tg-flow-inner" open={open}>
                <ToolView message={message} abortedAt={abortedAt} />
            </CollapsePanel>
        </div>
    );
}

function ToolGroupViewImpl({
    tools,
    collapseCompleted = false,
    stalled = false,
    abortedAt = null,
    backgroundToolIds,
}: {
    tools: ToolCallMessage[];
    collapseCompleted?: boolean;
    /** B-295: the session is not working, so `running` rows here are orphans. */
    stalled?: boolean;
    /** B-317: time of the user abort that ended this turn, if any. */
    abortedAt?: number | null;
    /** B-1091: running tool ids currently executing in the background. */
    backgroundToolIds?: ReadonlySet<string>;
}) {
    const { t, lang } = useTranslation();
    const state = groupState(tools, stalled);
    const running = state === 'running';
    const compact = useMediaQuery('(max-width: 860px)');
    // collapsed by default once done; open while running.
    const [expanded, setExpanded] = useState(running || tools.length === 1);
    const rowsId = useId();

    useEffect(() => {
        if (running) setExpanded(true);
    }, [running]);

    const runningStarted = running
        ? Math.min(...tools.filter((m) => m.tool.state === 'running').map((m) => m.tool.startedAt ?? m.tool.createdAt))
        : null;
    const elapsed = useElapsedSeconds(running ? runningStarted : null);

    // B-994: a published artifact is a deliverable — its card stays visible under a collapsed group.
    const artifactsUnsupported = useAgentArtifactsStore((s) => s.support === 'unsupported');
    const pinnedArtifacts = artifactsUnsupported ? [] : tools.flatMap((m) => {
        const receipt = artifactCardReceipt(m.tool);
        return receipt ? [{ id: m.id, receipt, createdAt: m.createdAt }] : [];
    });
    const commandRun = tools.every(m => isTerminalToolName(normalizePiToolCall(m.tool).name));
    const summary = commandRun
        ? getTerminalToolCommand(normalizePiToolCall(tools[tools.length - 1].tool)) ?? ''
        : toolRunSummary(tools.map(m => m.tool));
    const single = tools.length === 1;
    if (single) {
        const isBackground = !stalled && backgroundToolIds?.has(tools[0].id) === true;
        // Single tool: render directly without a group header.
        return (
            <div className={`tg tg--${state}`}>
                <div className="tg-content">
                    <RecoverableBoundary region="tool-row" resetKey={tools[0]} compact>
                    <ToolRow
                        message={tools[0]}
                        defaultOpen={collapseCompleted ? (running && !isBackground) || state === 'error' : !compact || (running && !isBackground) || state === 'error'}
                        collapseOnComplete={collapseCompleted}
                        stalled={stalled}
                        abortedAt={abortedAt}
                        isBackground={isBackground}
                    />
                    </RecoverableBoundary>
                </div>
            </div>
        );
    }

    return (
        <div className={`tg tg--${state}`}>
            <div className="tg-content">
                <button
                    type="button"
                    className="tg-head vh-disclosure-trigger"
                    title={messageTimestampRange(tools.map(message => message.createdAt), lang)}
                    onClick={() => setExpanded((v) => !v)}
                    aria-expanded={expanded}
                    aria-controls={rowsId}
                >
                    <ChevronRight size={14} className={`tg-chevron${expanded ? ' is-open' : ''}`} />
                    <span className="tg-summary">{t(commandRun ? 'session.chat.commandCount' : 'session.chat.usedTools', { count: tools.length })}</span>
                    <span className="tg-run-summary" title={summary}>
                        {summary}
                    </span>
                    {running ? (
                        <span className="tg-elapsed tg-elapsed--live">
                            <Spinner size={16} className="tg-subagent-spinner" />
                            {formatElapsed(elapsed)}
                        </span>
                    ) : state === 'stalled' ? (
                        <span className="tg-elapsed tg-elapsed--stalled">
                            <Square size={11} />
                            {t('session.chat.toolInterrupted')}
                        </span>
                    ) : state === 'error' || state === 'mixed' ? (
                        <span className="tg-elapsed tg-elapsed--err">
                            <AlertTriangle size={12} />
                            {t('session.chat.toolError')}
                        </span>
                    ) : null}
                </button>
                <CollapsePanel id={rowsId} className="tg-rows tg-flow-inner" open={expanded}>
                    {/* Unmount pinned cards immediately on close to avoid duplicate actions. */}
                    {(expanded || !pinnedArtifacts.length) && <>
                        {tools.map((m) => {
                            const isBackground = !stalled && backgroundToolIds?.has(m.id) === true;
                            return (
                                <RecoverableBoundary key={m.id} region="tool-row" resetKey={m} compact>
                                <ToolRow
                                    message={m}
                                    defaultOpen={(m.tool.state === 'running' && !stalled && !isBackground) || m.tool.state === 'error'}
                                    collapseOnComplete={collapseCompleted}
                                    stalled={stalled}
                                    abortedAt={abortedAt}
                                    isBackground={isBackground}
                                />
                                </RecoverableBoundary>
                            );
                        })}
                    </>}
                </CollapsePanel>
                {!expanded && pinnedArtifacts.map((a) => (
                    <ArtifactToolRow key={a.id} receipt={a.receipt} title={messageTimestamp(a.createdAt, lang)} />
                ))}
            </div>
        </div>
    );
}

/** B-311: see rowMemo — the tools array is rebuilt every render, its elements
 *  are not. Without this, one running tool's per-second timer re-rendered
 *  every other tool group in the transcript. */
export const ToolGroupView = memo(function ToolGroupView(props: Parameters<typeof ToolGroupViewImpl>[0]) {
    // B-565: the group header (summary/elapsed) is its own boundary; the memo
    // below only re-renders when a tool changed, so `tools` is a content key.
    return (
        <RecoverableBoundary region="tool-group" resetKey={props.tools} compact>
            <ToolGroupViewImpl {...props} />
        </RecoverableBoundary>
    );
}, (prev, next) => (
    sameItems(prev.tools, next.tools)
    && prev.collapseCompleted === next.collapseCompleted
    && prev.stalled === next.stalled
    && prev.abortedAt === next.abortedAt
    && sameBackgroundTools(prev.tools, prev.backgroundToolIds, next.backgroundToolIds)
));

function sameBackgroundTools(
    tools: readonly ToolCallMessage[],
    prev?: ReadonlySet<string>,
    next?: ReadonlySet<string>,
): boolean {
    if (prev === next) return true;
    for (let i = 0; i < tools.length; i++) {
        const id = tools[i].id;
        if ((prev?.has(id) === true) !== (next?.has(id) === true)) return false;
    }
    return true;
}
