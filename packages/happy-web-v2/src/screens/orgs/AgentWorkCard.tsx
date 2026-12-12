import { orgSessionPath } from '@/sync/workbenchTabsStore';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
    AlertCircle,
    ArrowRight,
    ChevronDown,
    ChevronRight,
    Columns2,
    Copy,
    ExternalLink,
    HelpCircle,
    RotateCw,
    Square,
} from 'lucide-react';
import type { OrgAgentHarness, OrgRoomDispatchPhase, OrgRoomDispatchView } from '@slopus/happy-wire';
import { ActionContextMenu, type MenuItemDef } from '@/ui/Menu';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { toast } from '@/ui';

interface AgentWorkCardProps {
    orgSlug: string;
    dispatch: OrgRoomDispatchView;
    agentHarness?: OrgAgentHarness;
    agentModel?: string | null;
    resolvedSessionId: string | null;
    hostName: string | null;
    elapsed: string;
    zh: boolean;
    isDesktop: boolean;
    retrying: boolean;
    cancelling: boolean;
    onSplitPeek: (sessionId: string, agentHandle: string) => void;
    onCancel: (dispatchId: string, agentHandle: string) => void;
    onRetry: (dispatchId: string, agentHandle: string) => void;
}

function phaseLabelOf(d: OrgRoomDispatchView, zh: boolean): string {
    const phase: OrgRoomDispatchPhase = d.phase ?? (d.status === 'running' ? 'thinking' : d.status);
    switch (phase) {
        case 'queued': return zh ? '已派单 · 等待接单' : 'Dispatched · waiting for agent';
        case 'offline_queued': return zh ? '机器离线 · 已入队等待' : 'Machine offline · queued';
        case 'claimed': return zh ? '已接单 · 接入会话中' : 'Accepted · connecting session';
        case 'spawning': return zh ? '已接单 · 正在启动会话' : 'Accepted · starting session';
        case 'thinking': return zh ? '处理中 · 思考分析' : 'Working · thinking';
        case 'tool': return zh ? '处理中 · 调用工具' : 'Working · running tool';
        case 'writing': return zh ? '撰写回复中…' : 'Drafting reply…';
        case 'awaiting_input': return zh ? '等待你确认或输入' : 'Needs your confirmation';
        case 'failed': return zh ? '执行失败' : 'Failed';
        case 'timed_out': return zh ? '执行超时' : 'Timed out';
        case 'cancelled': return zh ? '已停止' : 'Stopped';
        case 'completed': return zh ? '已完成' : 'Completed';
    }
}

function formatStepClock(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

/**
 * B-1040: Inline Live Agent Work Card (Linear + Slack Thinking Steps + Feishu CardKit style).
 * Surfaces accepted/thinking/tool/awaiting_input states, collapsible step trail,
 * handoff provenance, one-click Split Peek / Tab Watch, and Stop/Retry controls.
 */
export function AgentWorkCard({
    orgSlug,
    dispatch: d,
    agentHarness,
    agentModel,
    resolvedSessionId,
    hostName,
    elapsed,
    zh,
    isDesktop,
    retrying,
    cancelling,
    onSplitPeek,
    onCancel,
    onRetry,
}: AgentWorkCardProps) {
    const [stepsOpen, setStepsOpen] = useState(false);
    const navigate = useNavigate();

    const isFailed = d.status === 'failed' || d.status === 'timed_out';
    const isCancelled = d.status === 'cancelled';
    const isAwaiting = d.status === 'awaiting_input' || d.phase === 'awaiting_input';
    const isLive =
        d.status === 'queued' ||
        d.status === 'offline_queued' ||
        d.status === 'claimed' ||
        d.status === 'running' ||
        d.status === 'awaiting_input';

    const stateClass = isAwaiting
        ? 'is-awaiting'
        : isFailed
            ? 'is-failed'
            : isCancelled
                ? 'is-cancelled'
                : 'is-live';

    const steps = d.steps ?? [];
    const showHandoff = d.chainDepth > 1 || d.triggeredByKind === 'agent';
    const fromLabel = d.triggeredByHandle
        ? `@${d.triggeredByHandle}`
        : (d.triggeredByName || (zh ? '上游 Agent' : 'peer agent'));

    const workCardMenu: MenuItemDef[] = [
        ...(resolvedSessionId && isDesktop ? [{
            key: 'split-watch',
            label: zh ? '在右侧分屏旁观' : 'Watch in Split Peek',
            icon: Columns2,
            onSelect: () => onSplitPeek(resolvedSessionId, d.agentHandle),
        }] : []),
        ...(resolvedSessionId ? [{
            key: 'open-tab',
            label: zh ? '在新标签页打开会话' : 'Open session in tab',
            icon: ExternalLink,
            onSelect: () => navigate(orgSessionPath(orgSlug, resolvedSessionId)),
        }, {
            key: 'copy-sid',
            label: zh ? '复制 Session ID' : 'Copy Session ID',
            icon: Copy,
            onSelect: () => {
                navigator.clipboard?.writeText(resolvedSessionId).catch(() => {});
                toast.success(zh ? '已复制 Session ID' : 'Session ID copied');
            },
        }] : []),
        ...(isLive ? [{
            key: 'stop',
            label: zh ? '停止执行' : 'Stop dispatch',
            icon: Square,
            danger: true,
            separatorBefore: true,
            onSelect: () => onCancel(d.id, d.agentHandle),
        }] : []),
        ...((isFailed || isCancelled) ? [{
            key: 'retry',
            label: zh ? '重新派发' : 'Retry dispatch',
            icon: RotateCw,
            separatorBefore: true,
            onSelect: () => onRetry(d.id, d.agentHandle),
        }] : []),
    ];

    return (
        /* touch-parity-allow: all work card actions are visibly rendered as inline buttons on the card */
        <ActionContextMenu items={workCardMenu} sheetTitle={`@${d.agentHandle}`}>
        <div
            className={`org-work-card ${stateClass}`}
            data-agent-work-card={d.id}
            data-dispatch-status={d.status}
            data-dispatch-phase={d.phase ?? d.status}
        >
            <div className="org-work-card-top">
                <div className="org-work-card-ident">
                    {isAwaiting ? (
                        <span className="org-work-state-icon is-awaiting" aria-hidden><HelpCircle size={14} /></span>
                    ) : isFailed ? (
                        <span className="org-work-state-icon is-failed" aria-hidden><AlertCircle size={14} /></span>
                    ) : isLive ? (
                        <span className="org-pulse" aria-hidden />
                    ) : (
                        <ProviderLogo harness={agentHarness} model={agentModel} size={14} />
                    )}
                    {isLive && <ProviderLogo harness={agentHarness} model={agentModel} size={13} />}
                    <strong className="org-work-card-handle">@{d.agentHandle}</strong>
                    <span className={`org-work-phase-pill ${stateClass}`}>{phaseLabelOf(d, zh)}</span>
                    {showHandoff && (
                        <span className="org-work-handoff-chip" data-dispatch-handoff={d.id}>
                            <ArrowRight size={10} aria-hidden />
                            {zh
                                ? `由 ${fromLabel} 交棒 · 第 ${d.chainDepth} 跳`
                                : `From ${fromLabel} · hop ${d.chainDepth}`}
                        </span>
                    )}
                    {hostName && <span className="org-work-host">{hostName}</span>}
                    {isLive && (
                        <span className="org-dispatch-elapsed mono" data-dispatch-elapsed={d.id}>
                            {elapsed}
                        </span>
                    )}
                </div>

                <div className="org-work-card-actions">
                    {resolvedSessionId && isDesktop && (
                        <button
                            type="button"
                            className="org-work-btn org-work-btn--primary"
                            data-split-watch={d.id}
                            onClick={() => onSplitPeek(resolvedSessionId, d.agentHandle)}
                            title={zh ? '在右侧分屏实时旁观该 Agent 会话' : 'Watch live session side-by-side'}
                        >
                            <Columns2 size={12} aria-hidden />
                            <span>{zh ? '分屏旁观' : 'Split watch'}</span>
                        </button>
                    )}
                    {resolvedSessionId && (
                        <Link
                            className="org-work-btn"
                            data-tab-watch={d.id}
                            to={orgSessionPath(orgSlug, resolvedSessionId)}
                            title={zh ? '在标签页打开完整会话' : 'Open full session in tab'}
                        >
                            <ExternalLink size={12} aria-hidden />
                            <span>{zh ? '旁观' : 'Watch'}</span>
                        </Link>
                    )}
                    {isLive && (
                        <button
                            type="button"
                            className="org-work-btn org-work-btn--danger"
                            data-cancel-dispatch={d.id}
                            disabled={cancelling}
                            onClick={() => onCancel(d.id, d.agentHandle)}
                            title={zh ? '停止本次派单' : 'Stop this dispatch'}
                        >
                            <Square size={11} aria-hidden />
                            <span>{cancelling ? (zh ? '停止中…' : 'Stopping…') : (zh ? '停止' : 'Stop')}</span>
                        </button>
                    )}
                    {(isFailed || isCancelled) && (
                        <button
                            type="button"
                            className="org-work-btn"
                            data-retry-dispatch={d.id}
                            disabled={retrying}
                            onClick={() => onRetry(d.id, d.agentHandle)}
                        >
                            <RotateCw size={12} aria-hidden />
                            <span>{retrying ? (zh ? '重试中…' : 'Retrying…') : (zh ? '重试' : 'Retry')}</span>
                        </button>
                    )}
                </div>
            </div>

            {(d.statusText || d.error) && (
                <div className="org-work-card-status" data-dispatch-status-text={d.id}>
                    {d.error || d.statusText}
                </div>
            )}

            {steps.length > 1 && (
                <div className="org-work-steps">
                    <button
                        type="button"
                        className="org-work-steps-toggle"
                        aria-expanded={stepsOpen}
                        onClick={() => setStepsOpen((v) => !v)}
                    >
                        {stepsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>{zh ? `查看执行步骤（${steps.length}）` : `Thinking steps (${steps.length})`}</span>
                    </button>
                    {stepsOpen && (
                        <ol className="org-work-steps-list">
                            {steps.map((st, idx) => (
                                <li key={`${st.at}-${idx}`} className="org-work-step-item">
                                    <span className="org-work-step-time mono">{formatStepClock(st.at)}</span>
                                    <span className="org-work-step-text">{st.text}</span>
                                </li>
                            ))}
                        </ol>
                    )}
                </div>
            )}
        </div>
        </ActionContextMenu>
    );
}
