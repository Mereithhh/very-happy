import { Combobox } from '@/ui/Combobox';
import { IssueExecution, SharedResult, reviewNote } from './CollaborationControls';
import { ScopedApproval } from './ScopedApproval';
import { claimResult, defaultIssueTeam } from './orgWorkflow';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    AlertTriangle,
    ArrowRightLeft,
    CheckCircle2,
    Columns2,
    ExternalLink,
    Layers,
    MessageSquare,
    Plus,
    Send,
    Shield,
    Sparkles,
} from 'lucide-react';
import type {
    OrgAgentHandoffMode,
    OrgAgentHandoffView,
    OrgAgentView,
    OrgDiscoverableAgentView,
    OrgTeamIssuePriority,
    OrgTeamIssueView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { apiOrgs, subscribeOrgHandoffEvents, subscribeOrgRoomEvents } from '@/sync/apiOrgs';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { useIsDesktop } from '@/app/useMediaQuery';
import { Button, EmptyState, Input, Segmented, SelectMenu, Spinner, toast } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';

interface OrgTodosPanelProps {
    teamEnabled?: boolean;
    roomsEnabled?: boolean;
    initialAction?: 'ask' | 'debug';
    orgId: string;
    orgSlug: string;
    zh: boolean;
    isAdmin: boolean;
    myAccountId: string | null;
    teams: readonly OrgTeamSummaryView[];
    agents: readonly OrgAgentView[];
    onOpenTeam: (teamId: string, issueId: string) => void;
    onRefreshOrg: () => Promise<void>;
}

const ISSUE_STATUS_LABELS: Record<string, { zh: string; en: string }> = {
    triage: { zh: '待分拣', en: 'Triage' },
    open: { zh: '待认领', en: 'Open' },
    claimed: { zh: '已认领', en: 'Claimed' },
    in_progress: { zh: '进行中', en: 'In Progress' },
    awaiting_input: { zh: '待拍板', en: 'Needs Input' },
    in_review: { zh: '待验收', en: 'In Review' },
    done: { zh: '已完成', en: 'Done' },
    cancelled: { zh: '已取消', en: 'Cancelled' },
};

const PRIORITY_LABELS: Record<string, { zh: string; en: string }> = {
    urgent: { zh: 'P0 紧急', en: 'P0' },
    high: { zh: 'P1 高', en: 'P1' },
    medium: { zh: 'P2 中', en: 'P2' },
    low: { zh: 'P3 低', en: 'P3' },
};

const HANDOFF_STATUS_LABELS: Record<string, { zh: string; en: string }> = {
    pending_approval: { zh: '待审批', en: 'Pending' },
    cancelled: { zh: '已取消', en: 'Cancelled' },
    awaiting_input: { zh: '等待主人输入', en: 'Waiting for owner' },
    queued: { zh: '排队派发', en: 'Queued' },
    running: { zh: '执行中', en: 'Running' },
    completed: { zh: '已完成', en: 'Done' },
    rejected: { zh: '已拒绝', en: 'Rejected' },
    failed: { zh: '失败', en: 'Failed' },
};

/**
 * B-1043: Unified Organization Todos & Action Center.
 * Closes the loop across ALL org work in one place:
 *   - Pending approvals & decisions (Bot Handoffs, Issue claim proposals, awaiting_input, in_review, Autonomous Bots)
 *   - Active org Team Issues & Handoffs across all Teams
 *   - Completed history + quick Create Issue / Send Bot Handoff actions
 */
export function OrgTodosPanel({
    orgId,
    teamEnabled = true,
    roomsEnabled = true,
    initialAction,
    orgSlug,
    zh,
    isAdmin,
    myAccountId,
    teams,
    agents,
    onOpenTeam,
    onRefreshOrg,
}: OrgTodosPanelProps) {
    const navigate = useNavigate();
    const isDesktop = useIsDesktop();
    const openSplitPeek = useWorkbenchTabsStore((s) => s.openSplitPeek);

    const [loading, setLoading] = useState(true);
    const [view, setView] = useState<'action' | 'waiting' | 'active' | 'done'>(initialAction === 'debug' ? 'active' : 'action');
    const [issues, setIssues] = useState<OrgTeamIssueView[]>([]);
    const [handoffs, setHandoffs] = useState<OrgAgentHandoffView[]>([]);
    const [discoverable, setDiscoverable] = useState<OrgDiscoverableAgentView[]>([]);

    // Quick Create Issue
    const [showNewIssue, setShowNewIssue] = useState(false);
    const eligibleTeams = useMemo(() => teams.filter((t) => t.myRole != null), [teams]);
    const [issueTeamId, setIssueTeamId] = useState(() => defaultIssueTeam(teams));
    const [deciding, setDeciding] = useState<string | null>(null);
    const [issueTitle, setIssueTitle] = useState('');
    const [issuePriority, setIssuePriority] = useState<OrgTeamIssuePriority>('medium');
    const [creatingIssue, setCreatingIssue] = useState(false);

    // Quick Bot Handoff
    const [showNewHandoff, setShowNewHandoff] = useState(initialAction === 'ask');
    const [hoTarget, setHoTarget] = useState('');
    const [hoMode, setHoMode] = useState<OrgAgentHandoffMode>('ask');
    const [hoIntent, setHoIntent] = useState('');
    const [hoFacts, setHoFacts] = useState('');
    const [sendingHo, setSendingHo] = useState(false);

    useEffect(() => {
        if (!eligibleTeams.some((t) => t.id === issueTeamId)) setIssueTeamId(defaultIssueTeam(eligibleTeams));
    }, [eligibleTeams, issueTeamId]);

    const firstDiscovery = useRef(true);
    const [decidedBots, setDecidedBots] = useState<string[]>([]);
    const sequence = useRef(0);
    const [stale, setStale] = useState({ issues: false, handoffs: false, bots: false });
    const [refreshing, setRefreshing] = useState(false);
    const incomplete = stale.issues || stale.handoffs;
    const loadAll = useCallback(async () => {
        const current = ++sequence.current;
        setRefreshing(true);
        const [iss, ho, disc] = await Promise.allSettled([
            apiOrgs.listTeamIssues(orgId),
            apiOrgs.listHandoffs(orgId, { role: 'all' }),
            apiOrgs.discoverAgents({ orgId }),
        ]);
        if (current !== sequence.current) return;
        if (iss.status === 'fulfilled') setIssues(iss.value.issues);
        if (ho.status === 'fulfilled') setHandoffs(ho.value.handoffs);
        if (disc.status === 'fulfilled') {
            const choices = [...disc.value.agents].sort((a, b) => Number(a.ownerAccountId === myAccountId) - Number(b.ownerAccountId === myAccountId));
            setDiscoverable(choices);
            const initial = firstDiscovery.current;
            firstDiscovery.current = false;
            setHoTarget((target) => choices.some((a) => a.handle === target) ? target : initial ? choices[0]?.handle ?? '' : '');
        }
        setStale({ issues: iss.status === 'rejected', handoffs: ho.status === 'rejected', bots: disc.status === 'rejected' });
        setLoading(false);
        setRefreshing(false);
    }, [orgId, myAccountId]);

    useEffect(() => {
        void loadAll();
        return () => { sequence.current++; };
    }, [loadAll]);

    useEffect(() => {
        return subscribeOrgHandoffEvents((evt) => {
            if (evt.orgId === orgId) void loadAll();
        });
    }, [orgId, loadAll]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = subscribeOrgRoomEvents(evt => {
            if (evt.orgId !== orgId || timer || (evt.kind !== 'dispatch' && evt.kind !== 'message')) return;
            timer = setTimeout(() => { timer = undefined; void loadAll(); }, 500);
        });
        return () => { stop(); clearTimeout(timer); };
    }, [orgId, loadAll]);

    const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

    const pendingHandoffs = useMemo(
        () => handoffs.filter((h) => h.status === 'pending_approval' && myAccountId && h.toOwnerAccountId === myAccountId),
        [handoffs, myAccountId],
    );
    const waitingHandoffs = handoffs.filter((h) => (h.status === 'pending_approval' || h.status === 'awaiting_input') && (!myAccountId || h.toOwnerAccountId !== myAccountId));
    const blockedHandoffs = handoffs.filter(h => h.status === 'awaiting_input' && h.toOwnerAccountId === myAccountId);
    const runningHandoffs = handoffs.filter((h) => h.status === 'queued' || h.status === 'running');
    const activeHandoffs = view === 'waiting' ? waitingHandoffs : runningHandoffs;
    const doneHandoffs = useMemo(
        () => handoffs.filter((h) => h.status === 'completed' || h.status === 'cancelled' || h.status === 'rejected' || h.status === 'failed'),
        [handoffs],
    );

    // Read access alone does not grant permission to make a team decision.
    const openIssues = issues.filter((i) => i.status !== 'done' && i.status !== 'cancelled');
    const decisions = openIssues.filter((i) => i.executionRequestId || i.pendingClaimAgentId || i.status === 'awaiting_input' || i.status === 'in_review');
    const mine = (i: OrgTeamIssueView) => teamMap.get(i.teamId)?.myRole && (
        !(i.executionRequestId || i.executionStatus === 'awaiting_input') || i.executionOwnerId === myAccountId);
    const attentionIssues = decisions.filter(mine);
    const waitingIssues = decisions.filter(i => !mine(i));
    const decisionIds = new Set(decisions.map((i) => i.id));
    const runningIssues = openIssues.filter((i) => !decisionIds.has(i.id));
    const activeIssues = view === 'waiting' ? waitingIssues : runningIssues;
    const doneIssues = useMemo(
        () => issues.filter((i) => i.status === 'done' || i.status === 'cancelled'),
        [issues],
    );
    const pendingBots = useMemo(
        () => (isAdmin ? agents.filter((a) => a.approvalStatus === 'pending' && !decidedBots.includes(a.id)) : []),
        [agents, isAdmin, decidedBots],
    );

    const actionCount = pendingHandoffs.length + blockedHandoffs.length + attentionIssues.length + pendingBots.length;
    useEffect(() => {
        if (loading || refreshing || stale.issues || stale.handoffs) return;
        useWorkspaceStore.setState(state => ({
            pendingAttentionByOrgId: { ...state.pendingAttentionByOrgId, [orgId]: actionCount },
        }));
    }, [orgId, actionCount, loading, refreshing, stale.issues, stale.handoffs]);
    const activeCount = runningIssues.length + runningHandoffs.length;
    const waitingCount = waitingIssues.length + waitingHandoffs.length;
    const doneCount = doneIssues.length + doneHandoffs.length;

    const decideHandoff = async (h: OrgAgentHandoffView, decision: 'approve_once' | 'trust_team' | 'reject') => {
        if (h.status !== 'pending_approval' || (decision === 'trust_team' && !h.teamId)) return;
        if (deciding || stale.handoffs || !myAccountId || h.toOwnerAccountId !== myAccountId) return;
        setDeciding(h.id);
        try {
            await apiOrgs.decideHandoffApproval(orgId, h.id, { decision });
            setHandoffs((prev) => prev.filter((entry) => entry.id !== h.id));
            toast.success(decision === 'reject' ? (zh ? '已拒绝交接' : 'Rejected') : (zh ? '已批准交接' : 'Approved'));
            await loadAll();
            await onRefreshOrg();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : (zh ? '操作失败' : 'Could not update handoff'));
        } finally {
            setDeciding(null);
        }
    };

    const decideBot = async (id: string, decision: 'approve' | 'reject') => {
        if (deciding || !isAdmin || !pendingBots.some((a) => a.id === id)) return;
        setDeciding(id);
        try {
            const request = sequence.current;
            const fresh = (await apiOrgs.listAgents(orgId)).agents.find((a) => a.id === id);
            if (request !== sequence.current || fresh?.approvalStatus !== 'pending') {
                await onRefreshOrg();
                return;
            }
            await apiOrgs.decideAgentPendingConfig(orgId, id, decision);
            setDecidedBots((ids) => [...ids, id]);
            toast.success(zh ? '已处理 Bot 申请' : 'Bot request updated');
            await onRefreshOrg();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : (zh ? '操作失败' : 'Could not update bot'));
        } finally {
            setDeciding(null);
        }
    };

    const reviewIssue = async (id: string, decision: 'approve' | 'request_changes', archiveRoom = false) => {
        if (deciding || stale.issues) return;
        setDeciding(id);
        try {
            const target = attentionIssues.find((item) => item.id === id && item.status === 'in_review');
            if (!target) return;
            const note = decision === 'request_changes' ? await reviewNote(zh) : undefined;
            if (note === null) return;
            const { issue } = await apiOrgs.reviewTeamIssue(orgId, id, {
                ...(note ? { note: note.trim() } : {}),
                decision, archiveRoom, expectedUpdatedAt: target.updatedAt,
                expectedRoomId: archiveRoom ? target.linkedRoomId ?? undefined : undefined,
            });
            setIssues((prev) => prev.map((item) => item.id === id ? issue : item));
            toast.success(zh ? '已提交验收结果' : 'Review submitted');
            await loadAll();
            await onRefreshOrg();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : (zh ? '操作失败' : 'Could not review issue'));
        } finally {
            setDeciding(null);
        }
    };

    const decideClaim = async (id: string, decision: 'approve' | 'reject') => {
        if (deciding || stale.issues) return;
        setDeciding(id);
        try {
            const { issue } = await apiOrgs.decideTeamIssueClaim(orgId, id, decision);
            setIssues((prev) => prev.map((item) => item.id === id ? issue : item));
            toast.success(claimResult(zh, decision, issue.linkedRoomId));
            await loadAll();
            await onRefreshOrg();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : (zh ? '操作失败' : 'Could not update claim'));
        } finally {
            setDeciding(null);
        }
    };

    const handleCreateIssue = async () => {
        if (!eligibleTeams.some((t) => t.id === issueTeamId) || !issueTitle.trim() || creatingIssue) return;
        setCreatingIssue(true);
        try {
            const { issue } = await apiOrgs.createTeamIssue(orgId, issueTeamId, {
                title: issueTitle.trim(),
                priority: issuePriority,
            });
            setIssueTitle('');
            setShowNewIssue(false);
            toast.success(zh ? `已创建 ${issue.issueKey}` : `Created ${issue.issueKey}`);
            await loadAll();
            await onRefreshOrg();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : (zh ? '创建失败' : 'Failed to create issue'));
        } finally {
            setCreatingIssue(false);
        }
    };

    const handleCreateHandoff = async () => {
        if (stale.bots || !discoverable.some((agent) => agent.handle === hoTarget)) return;
        if (!hoTarget || !hoIntent.trim() || sendingHo) return;
        setSendingHo(true);
        try {
            const { handoff } = await apiOrgs.createHandoff(orgId, {
                toHandle: hoTarget,
                mode: hoMode,
                intent: hoIntent.trim(),
                verifiedFacts: hoFacts.trim() || undefined,
            });
            setView(handoff.status === 'pending_approval' ? 'waiting' : 'active');
            setHoIntent('');
            setHoFacts('');
            setShowNewHandoff(false);
            toast.success(zh ? `已发起给 @${hoTarget} 的交接` : `Sent handoff to @${hoTarget}`);
            await loadAll();
            await onRefreshOrg();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : (zh ? '发起交接失败' : 'Failed to create handoff'));
        } finally {
            setSendingHo(false);
        }
    };

    const openWatch = (sessionId: string, handle?: string) => {
        if (isDesktop) {
            openSplitPeek({ sessionId, agentHandle: handle });
        } else {
            navigate(orgSessionPath(orgSlug, sessionId));
        }
    };

    if (loading) {
        return <div className="org-center-spinner"><Spinner /></div>;
    }

    return (
        <div className="org-b1041-panel" data-org-todos-panel>
            {/* Header bar: segmented filter + quick create */}
            <div className="org-b1041-bar">
                <Segmented<'action' | 'waiting' | 'active' | 'done'>
                    label={zh ? '组织待办视图' : 'Org todos view'}
                    value={view}
                    onChange={(v) => setView(v)}
                    options={[
                        { value: 'action', label: zh ? `等我处理 (${actionCount})` : `Needs Action (${actionCount})` },
                        { value: 'waiting', label: zh ? `等对方 (${waitingCount})` : `Waiting (${waitingCount})` },
                        { value: 'active', label: zh ? `进行中 (${activeCount})` : `Active (${activeCount})` },
                        { value: 'done', label: zh ? `已完结 (${doneCount})` : `Done (${doneCount})` },
                    ]}
                />
                <div className="org-b1041-bar-actions">
                    {teamEnabled && eligibleTeams.length > 0 && (
                        <Button size="sm" variant="primary" data-todo-new-issue-btn onClick={() => { setShowNewIssue((v) => !v); setShowNewHandoff(false); }}>
                            <Plus size={13} /> {zh ? '新建团队 Issue' : 'New Issue'}
                        </Button>
                    )}
                    <Button size="sm" variant="secondary" data-todo-new-handoff-btn onClick={() => { setShowNewHandoff((v) => !v); setShowNewIssue(false); }}>
                        <Send size={13} /> {zh ? '发起 Bot 交接' : 'New Handoff'}
                    </Button>
                </div>
            </div>

            {(incomplete || stale.bots) && (
                <div className="org-attention-banner" role="status">
                    {zh ? '以下内容未能刷新，已有结果可能过期' : 'Could not refresh. Results may be out of date.'}
                    {' · '}{[stale.issues && 'Issues', stale.handoffs && (zh ? '交接' : 'Handoffs'), stale.bots && 'Bots'].filter(Boolean).join(' / ')}
                    <Button size="sm" disabled={refreshing} onClick={() => void loadAll()}>{zh ? '重试' : 'Retry'}</Button>
                </div>
            )}

            {/* Inline Quick Create Issue */}
            {teamEnabled && showNewIssue && eligibleTeams.length > 0 && (
                <div className="org-b1041-card" data-todo-create-issue-form>
                    <div className="org-form-grid">
                        <SelectMenu
                            label={zh ? '归属团队' : 'Team'}
                            value={issueTeamId}
                            placeholder={zh ? '选择团队' : 'Choose team'}
                            onChange={(v) => setIssueTeamId(v)}
                            options={eligibleTeams.map((t) => ({ value: t.id, label: `${t.keyPrefix} · ${t.name}` }))}
                        />
                        <SelectMenu<OrgTeamIssuePriority>
                            label={zh ? '优先级' : 'Priority'}
                            value={issuePriority}
                            onChange={(v) => setIssuePriority(v)}
                            options={[
                                { value: 'urgent', label: zh ? 'P0 紧急' : 'P0 Urgent' },
                                { value: 'high', label: zh ? 'P1 高' : 'P1 High' },
                                { value: 'medium', label: zh ? 'P2 中' : 'P2 Medium' },
                                { value: 'low', label: zh ? 'P3 低' : 'P3 Low' },
                            ]}
                        />
                    </div>
                    <Input
                        value={issueTitle}
                        onChange={(e) => setIssueTitle(e.target.value)}
                        placeholder={zh ? '一句话描述待办需求…' : 'Describe the task or issue…'}
                        onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateIssue(); }}
                    />
                    <div className="org-actions" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" onClick={() => setShowNewIssue(false)}>{zh ? '取消' : 'Cancel'}</Button>
                        <Button size="sm" variant="primary" disabled={!issueTeamId || !issueTitle.trim() || creatingIssue} onClick={() => void handleCreateIssue()}>
                            {zh ? '创建' : 'Create'}
                        </Button>
                    </div>
                </div>
            )}

            {/* Inline Quick Bot Handoff */}
            {showNewHandoff && (
                <div className="org-b1041-card" data-todo-create-handoff-form>
                    <div className="org-form-grid">
                        <Combobox searchable
                            label={zh ? '目标 Bot' : 'Target Bot'}
                            value={hoTarget}
                            onChange={(v) => setHoTarget(v)}
                            placeholder={zh ? '按能力、名称或主人搜索' : 'Search by skill, name or owner'}
                            options={discoverable.map((a) => ({
                                description: [a.ownerDisplayName, a.description, ...(a.capabilities ?? [])].filter(Boolean).join(' · '),
                                value: a.handle,
                                label: `@${a.handle} (${a.displayName}${a.online ? '' : (zh ? ' · 离线' : ' · offline')})`,
                            }))}
                        />
                        <SelectMenu<OrgAgentHandoffMode>
                            label={zh ? '交接模式' : 'Mode'}
                            value={hoMode}
                            onChange={(v) => setHoMode(v)}
                            options={[
                                { value: 'ask', label: zh ? '只读问询 (ask)' : 'Read-only Ask (ask)' },
                                { value: 'delegate', label: zh ? '委派执行 (delegate)' : 'Delegate (delegate)' },
                            ]}
                        />
                    </div>
                    {discoverable.length === 0 ? <p className="org-faint">{zh ? '没有可交接的 Bot。由主人在「成员与 Bot」设置调用范围。' : 'No available bots. Owners can configure access under People & Bots.'}</p>
                        : discoverable.filter(a => a.handle === hoTarget).map(a => <div key={a.id} className="org-result">
                            {a.requiresApprovalForMe ? (zh ? '需主人审批' : 'Owner consent required') : (zh ? '可直接排队' : 'Can queue directly')}
                            {' · '}{[a.description, ...(a.capabilities ?? [])].filter(Boolean).join(' · ')}
                        </div>)}
                    <Input
                        value={hoIntent}
                        onChange={(e) => setHoIntent(e.target.value)}
                        placeholder={zh ? '交接目标与预期产出…' : 'Intent and expected outcome…'}
                    />
                    <textarea
                        className="org-textarea"
                        rows={2}
                        value={hoFacts}
                        onChange={(e) => setHoFacts(e.target.value)}
                        placeholder={zh ? '补充已核实上下文（可选；个人全局上下文默认不透传）' : 'Verified facts (optional; personal context is stripped by default)'}
                    />
                    <div className="org-actions" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" onClick={() => setShowNewHandoff(false)}>{zh ? '取消' : 'Cancel'}</Button>
                        <Button size="sm" variant="primary" disabled={stale.bots || !hoTarget || !hoIntent.trim() || sendingHo} onClick={() => void handleCreateHandoff()}>
                            <Send size={12} /> {zh ? '发送交接' : 'Send Handoff'}
                        </Button>
                    </div>
                </div>
            )}

            {/* VIEW 1: NEEDS ACTION (Unified Approvals + Decisions + Reviews) */}
            {view === 'action' && (
                actionCount === 0 ? incomplete ? null : (
                    <EmptyState
                        icon={<CheckCircle2 size={24} />}
                        title={zh ? '当前没有待你审批或拍板的组织事项' : 'All caught up'}
                        description={zh
                            ? '新的 Bot 交接审批、Issue 认领提案、待验收交付和 Bot 准入请求都会汇集在这里。'
                            : 'Bot handoff approvals, Issue claim proposals, review gates, and Bot admission requests appear here.'}
                    />
                ) : (
                    <div className="org-stack">
                        {blockedHandoffs.map(h => <div key={h.id} className="org-attention-banner">
                            <strong>@{h.toAgentHandle} · {zh ? '等待你在执行会话中确认' : 'Your input is needed'}</strong>
                            <div className="org-result">{h.intent}</div>
                            {h.resultSessionId && <Button size="sm" onClick={() => navigate(orgSessionPath(orgSlug, h.resultSessionId!))}>
                                {zh ? '打开执行会话' : 'Open session'}
                            </Button>}
                        </div>)}
                        {/* Pending Bot Handoff Approvals */}
                        {pendingHandoffs.length > 0 && (
                            <div className="org-b1041-card">
                                <div className="org-card-head">
                                    <span className="org-wizard-title-row">
                                        <ArrowRightLeft size={14} />
                                        <strong>{zh ? `Bot 交接待审批 (${pendingHandoffs.length})` : `Handoffs Awaiting Approval (${pendingHandoffs.length})`}</strong>
                                    </span>
                                </div>
                                <div className="org-issue-list">
                                    {pendingHandoffs.map((h) => (
                                        <div key={h.id} className="org-attention-banner" data-todo-handoff={h.id}>
                                            <div className="org-card-head">
                                                <div className="org-wizard-title-row">
                                                    <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                                    <span className="org-chip">{h.mode}</span>
                                                    <span className="org-status-pill is-warn">{zh ? '待审批' : 'Pending'}</span>
                                                </div>
                                            </div>
                                            <div className="org-desc">{h.intent}</div>
                                            {h.verifiedFacts && <div className="org-faint">{h.verifiedFacts}</div>}
                                            <div className="org-inline-btns">
                                                <Button size="sm" disabled={stale.handoffs || !!deciding} onClick={() => void decideHandoff(h, 'approve_once')}>{zh ? '批准本次' : 'Approve once'}</Button>
                                                <Button size="sm" variant="ghost" disabled={stale.handoffs || !!deciding} onClick={() => void decideHandoff(h, 'reject')}>{zh ? '拒绝' : 'Reject'}</Button>
                                                {h.teamId && <ScopedApproval kind="trust" id={h.id} zh={zh} orgId={orgId} orgSlug={orgSlug}
                                                    teamId={h.teamId} team={teamMap.get(h.teamId)?.name ?? h.teamId} bot={h.toAgentHandle}
                                                    disabled={stale.handoffs || !!deciding} onConfirm={() => decideHandoff(h, 'trust_team')} />}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Issues Needing Claim Approval / Input / Review */}
                        {attentionIssues.length > 0 && (
                            <div className="org-b1041-card">
                                <div className="org-card-head">
                                    <span className="org-wizard-title-row">
                                        <AlertTriangle size={14} />
                                        <strong>{zh ? `团队 Issue 待拍板 / 验收 (${attentionIssues.length})` : `Team Issues Needing Decision (${attentionIssues.length})`}</strong>
                                    </span>
                                </div>
                                <div className="org-issue-list">
                                    {attentionIssues.map((i) => {
                                        const tm = teamMap.get(i.teamId);
                                        return (
                                            <div key={i.id} className="org-attention-banner" data-todo-issue={i.issueKey}>
                                                <div className="org-card-head">
                                                    <div className="org-wizard-title-row">
                                                        <span className="org-issue-key">{i.issueKey}</span>
                                                        {tm && <span className="org-chip">{tm.name}</span>}
                                                        <strong>{i.title}</strong>
                                                    </div>
                                                    <span className={`org-status-pill is-${i.status}`}>
                                                        {zh ? (ISSUE_STATUS_LABELS[i.status]?.zh ?? i.status) : (ISSUE_STATUS_LABELS[i.status]?.en ?? i.status)}
                                                    </span>
                                                </div>
                                                <IssueExecution issue={i} accountId={myAccountId} zh={zh} disabled={stale.issues || !!deciding}
                                                    refresh={async () => { await loadAll(); await onRefreshOrg(); }} />
                                                {i.status === 'in_review' && i.deliverySummary && <SharedResult text={i.deliverySummary} />}
                                                {i.status === 'in_review' && i.prUrl && <SharedResult text={i.prUrl} />}
                                                <div className="org-inline-btns">
                                                    {i.pendingClaimAgentId && teamMap.get(i.teamId)?.myRole && (
                                                        <>
                                                            <Button size="sm" disabled={stale.issues || Boolean(deciding)} onClick={() => void decideClaim(i.id, 'approve')}>
                                                                <Sparkles size={12} /> {zh ? `批准 @${i.pendingClaimAgentHandle ?? 'bot'} 认领` : 'Approve claim'}
                                                            </Button>
                                                            <Button size="sm" variant="ghost" disabled={stale.issues || Boolean(deciding)} onClick={() => void decideClaim(i.id, 'reject')}>{zh ? '拒绝认领' : 'Reject'}</Button>
                                                        </>
                                                    )}
                                                    {i.status === 'in_review' && teamMap.get(i.teamId)?.myRole && (
                                                        <>
                                                            <Button size="sm" disabled={stale.issues || !!deciding} onClick={() => void reviewIssue(i.id, 'approve')}>
                                                                <CheckCircle2 size={12} /> {zh ? '验收通过' : 'Approve'}
                                                            </Button>
                                                            <Button size="sm" disabled={stale.issues || !!deciding} onClick={() => void reviewIssue(i.id, 'request_changes')}>{zh ? '退回修改' : 'Request Changes'}</Button>
                                                            {i.linkedRoomId && <ScopedApproval kind="archive" id={i.id} zh={zh} orgId={orgId} orgSlug={orgSlug}
                                                                roomId={i.linkedRoomId} updatedAt={i.updatedAt} issueKey={i.issueKey} disabled={stale.issues || !!deciding}
                                                                onConfirm={() => reviewIssue(i.id, 'approve', true)} />}
                                                        </>
                                                    )}
                                                    {i.linkedRoomId && (
                                                        <Button size="sm" variant="ghost" onClick={() => navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(i.linkedRoomId!)}`)}>
                                                            <MessageSquare size={12} /> {zh ? '进入作战群' : 'War Room'}
                                                        </Button>
                                                    )}
                                                    <Button size="sm" variant="ghost" onClick={() => onOpenTeam(i.teamId, i.id)}>
                                                        <ExternalLink size={12} /> {zh ? '查看 Issue' : 'View issue'}
                                                    </Button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Pending Autonomous Bot Admissions */}
                        {pendingBots.length > 0 && (
                            <div className="org-b1041-card">
                                <div className="org-card-head">
                                    <span className="org-wizard-title-row">
                                        <Shield size={14} />
                                        <strong>{zh ? `Bot 准入待审批 (${pendingBots.length})` : `Bots Pending Approval (${pendingBots.length})`}</strong>
                                    </span>
                                </div>
                                <div className="org-issue-list">
                                    {pendingBots.map((a) => (
                                        <div key={a.id} className="org-issue-row">
                                            <div className="org-wizard-title-row">
                                                <ProviderLogo harness={a.harness} model={a.model} size={15} framed tone="brand" />
                                                <strong>@{a.handle}</strong>
                                                <span className="org-agent-spec-line">{a.displayName} · {a.permissionTier} · {a.ownerDisplayName}</span>
                                            </div>
                                            <div className="org-inline-btns">
                                                <Button size="sm" disabled={!!deciding} onClick={() => void decideBot(a.id, 'approve')}>{zh ? '批准' : 'Approve'}</Button>
                                                <Button size="sm" variant="ghost" disabled={!!deciding} onClick={() => void decideBot(a.id, 'reject')}>{zh ? '驳回' : 'Reject'}</Button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )
            )}

            {/* VIEW 2: ALL ACTIVE ORG WORK (Issues + Active Handoffs) */}
            {(view === 'active' || view === 'waiting') && (
                (view === 'waiting' ? waitingCount : activeCount) === 0 ? incomplete ? null : (
                    <EmptyState
                        icon={<Layers size={24} />}
                        title={view === 'waiting' ? (zh ? '没有等待对方处理的事项' : 'Nothing waiting on others') : zh ? '暂无进行中的组织事项' : 'No active org items'}
                        description={zh ? '点击上方「新建团队 Issue」或「发起 Bot 交接」开始推进团队任务。' : 'Create a Team Issue or send a Bot Handoff to get started.'}
                    />
                ) : (
                    <div className="org-stack">
                        {activeIssues.length > 0 && (
                            <div className="org-b1041-card">
                                <div className="org-card-head">
                                    <strong>{zh ? `团队 Issues (${activeIssues.length})` : `Team Issues (${activeIssues.length})`}</strong>
                                </div>
                                <div className="org-issue-list">
                                    {activeIssues.map((i) => {
                                        const tm = teamMap.get(i.teamId);
                                        return (
                                            <div key={i.id} className="org-issue-row">
                                                <div className="org-issue-main">
                                                    <div className="org-wizard-title-row">
                                                        <span className="org-issue-key">{i.issueKey}</span>
                                                        {tm && <span className="org-chip">{tm.name}</span>}
                                                        <span className="org-chip">{zh ? (PRIORITY_LABELS[i.priority]?.zh ?? i.priority) : (PRIORITY_LABELS[i.priority]?.en ?? i.priority)}</span>
                                                        <span className={`org-status-pill is-${i.status}`}>
                                                            {zh ? (ISSUE_STATUS_LABELS[i.status]?.zh ?? i.status) : (ISSUE_STATUS_LABELS[i.status]?.en ?? i.status)}
                                                        </span>
                                                    </div>
                                                    <div style={{ fontWeight: 500, fontSize: 13 }}>{i.title}</div>
                                                    <IssueExecution issue={i} accountId={myAccountId} zh={zh} />
                                                    {i.assigneeAgentHandle && (
                                                        <div className="org-faint">@{i.assigneeAgentHandle}</div>
                                                    )}
                                                </div>
                                                <div className="org-inline-btns">
                                                    {i.linkedRoomId && (
                                                        <Button size="sm" variant="secondary" onClick={() => navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(i.linkedRoomId!)}`)}>
                                                            <MessageSquare size={12} /> {zh ? '作战群' : 'War Room'}
                                                        </Button>
                                                    )}
                                                    <Button size="sm" variant="ghost" onClick={() => onOpenTeam(i.teamId, i.id)}>
                                                        {zh ? '详情' : 'Open'}
                                                    </Button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {activeHandoffs.length > 0 && (
                            <div className="org-b1041-card">
                                <div className="org-card-head">
                                    <strong>{zh ? `Bot 交接 (${activeHandoffs.length})` : `Bot Handoffs (${activeHandoffs.length})`}</strong>
                                </div>
                                <div className="org-issue-list">
                                    {activeHandoffs.map((h) => (
                                        <div key={h.id} className="org-issue-row">
                                            <div className="org-issue-main">
                                                <div className="org-wizard-title-row">
                                                    <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                                    <span className={`org-status-pill is-${h.status}`}>
                                                        {zh ? (HANDOFF_STATUS_LABELS[h.status]?.zh ?? h.status) : (HANDOFF_STATUS_LABELS[h.status]?.en ?? h.status)}
                                                    </span>
                                                </div>
                                                <div style={{ fontSize: 13 }}>{h.intent}</div>
                                                {h.status === 'pending_approval' && <span className="org-faint">{zh ? '等待对方审批' : 'Awaiting recipient approval'}</span>}
                                            </div>
                                            <div className="org-inline-btns">
                                                {h.toOwnerAccountId === myAccountId && h.resultSessionId && (
                                                    <Button size="sm" variant="secondary" onClick={() => openWatch(h.resultSessionId!, h.toAgentHandle)}>
                                                        <Columns2 size={12} /> {zh ? '旁观' : 'Watch'}
                                                    </Button>
                                                )}
                                                {roomsEnabled && !h.linkedRoomId && (
                                                    <Button size="sm" variant="ghost" onClick={async () => {
                                                        const res = await apiOrgs.escalateHandoffToRoom(orgId, h.id);
                                                        navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(res.roomId)}`);
                                                    }}>
                                                        <MessageSquare size={12} /> {zh ? '升级群聊' : 'Room'}
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )
            )}

            {/* VIEW 3: DONE ARCHIVE */}
            {view === 'done' && (
                doneCount === 0 ? incomplete ? null : (
                    <EmptyState
                        icon={<CheckCircle2 size={24} />}
                        title={zh ? '暂无已完结记录' : 'No completed items yet'}
                        description={zh ? '验收通过的团队 Issue 与已完成的 Bot 交接都会自动归档在此。' : 'Approved Team Issues and completed Bot Handoffs appear here.'}
                    />
                ) : (
                    <div className="org-stack">
                        {doneIssues.map((i) => (
                            <div key={i.id} className="org-issue-row">
                                <div className="org-issue-main">
                                    <div className="org-wizard-title-row">
                                        <span className="org-issue-key">{i.issueKey}</span>
                                        <span className={`org-status-pill is-${i.status}`}>
                                            {zh ? (ISSUE_STATUS_LABELS[i.status]?.zh ?? i.status) : (ISSUE_STATUS_LABELS[i.status]?.en ?? i.status)}
                                        </span>
                                        <span style={{ fontSize: 13 }}>{i.title}</span>
                                    </div>
                                </div>
                                <Button size="sm" variant="ghost" onClick={() => onOpenTeam(i.teamId, i.id)}>{zh ? '查看' : 'View'}</Button>
                            </div>
                        ))}
                        {doneHandoffs.map((h) => (
                            <div key={h.id} className="org-issue-row">
                                <div className="org-issue-main">
                                    <div className="org-wizard-title-row">
                                        <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                        <span className={`org-status-pill is-${h.status}`}>
                                            {zh ? (HANDOFF_STATUS_LABELS[h.status]?.zh ?? h.status) : (HANDOFF_STATUS_LABELS[h.status]?.en ?? h.status)}
                                        </span>
                                    </div>
                                    <div className="org-faint">{h.intent}</div>
                                    {h.resultSummary?.trim() && <SharedResult text={h.resultSummary} />}
                                    {h.error && <div role="status" className="org-result">{h.error === 'empty_result'
                                        ? (zh ? '未收到文字结果，可重新交接' : 'No text returned. Try a new handoff.') : h.error}</div>}
                                </div>
                                {h.toOwnerAccountId === myAccountId && h.resultSessionId && (
                                    <Button size="sm" variant="ghost" onClick={() => openWatch(h.resultSessionId!, h.toAgentHandle)}>
                                        <ExternalLink size={12} /> {zh ? '回看' : 'Inspect'}
                                    </Button>
                                )}
                            </div>
                        ))}
                    </div>
                )
            )}
        </div>
    );
}
