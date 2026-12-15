import { HandoffFollowUp } from './HandoffFollowUp';
import { codeQuery } from '@/screens/codeLookup/reference';
import { useCodeLookup } from '@/screens/codeLookup/CodeLookup';
import { Modal } from '@/modal';
import { Checkbox } from '@/ui/Checkbox';
import { Combobox } from '@/ui/Combobox';
import { BotRequestOptions, readOnlyWarning, peersFirst, requestModeLabel } from './BotRequestOptions';
import { CollaborationControls, IssueExecution, SharedResult, reviewNote } from './CollaborationControls';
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
    askRequest?: number;
    handoffId?: string | null;
    onOpenRequest?: (id?: string) => void;
    onOpenPeople?: () => void;
    onOpenShared?: () => void;
    onGuide?: () => void;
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
    queued: { zh: '等待接单', en: 'Queued' },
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
    askRequest,
    handoffId = null,
    onOpenRequest,
    onOpenPeople,
    onOpenShared,
    onGuide,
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
    const focused = handoffId !== null;
    const [chosenView, setView] = useState<'action' | 'waiting' | 'active' | 'done'>();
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
    const [showNewHandoff, setShowNewHandoff] = useState(false);
    const [hoTarget, setHoTarget] = useState('');
    const [hoMode, setHoMode] = useState<OrgAgentHandoffMode>('ask');
    const [hoIntent, setHoIntent] = useState('');
    const [includeResult, setIncludeResult] = useState<string | null>(null);
    const [hoFacts, setHoFacts] = useState('');
    const lookup = useCodeLookup(showNewHandoff ? hoIntent + '\n' + hoFacts : '', zh, myAccountId,
        JSON.stringify([orgId, hoTarget]), () => {
            if (codeQuery(hoIntent)) setHoIntent('');
            if (codeQuery(hoFacts)) setHoFacts('');
        });
    const [sendingHo, setSendingHo] = useState(false);

    useEffect(() => {
        if (!eligibleTeams.some((t) => t.id === issueTeamId)) setIssueTeamId(defaultIssueTeam(eligibleTeams));
    }, [eligibleTeams, issueTeamId]);

    // The guide may be used again after Cancel. Reopen in place without losing a draft or reloading the list.
    useEffect(() => {
        if (askRequest && !focused) {
            setShowNewIssue(false);
            setShowNewHandoff(true);
        }
    }, [askRequest, focused]);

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
            focused ? Promise.resolve({ issues: [] }) : apiOrgs.listTeamIssues(orgId),
            handoffId === '' ? Promise.resolve({ handoffs: [] })
                : apiOrgs.listHandoffs(orgId, { role: 'all', handoffId: handoffId ?? undefined }),
            focused ? Promise.resolve({ agents: [] }) : apiOrgs.discoverAgents({ orgId }),
        ]);
        if (current !== sequence.current) return;
        if (iss.status === 'fulfilled') setIssues(iss.value.issues);
        // Older servers may ignore handoffId. Never substitute another request.
        if (ho.status === 'fulfilled') setHandoffs(focused ? ho.value.handoffs.filter(h => h.id === handoffId) : ho.value.handoffs);
        if (disc.status === 'fulfilled') {
            const choices = peersFirst(disc.value.agents, myAccountId);
            setDiscoverable(choices);
            const initial = firstDiscovery.current;
            firstDiscovery.current = false;
            setHoTarget(target => choices.some(a => a.handle === target) ? target
                : initial ? choices[0]?.handle ?? '' : '');
        }
        setStale({ issues: iss.status === 'rejected', handoffs: ho.status === 'rejected', bots: disc.status === 'rejected' });
        setLoading(false);
        setRefreshing(false);
    }, [orgId, myAccountId, focused, handoffId]);

    useEffect(() => {
        void loadAll();
        return () => { sequence.current++; };
    }, [loadAll]);

    useEffect(() => {
        return subscribeOrgHandoffEvents((evt) => {
            if (evt.orgId === orgId && (!focused || evt.handoffId === handoffId)) void loadAll();
        });
    }, [orgId, loadAll, focused, handoffId]);

    useEffect(() => {
        if (focused) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = subscribeOrgRoomEvents(evt => {
            if (evt.orgId !== orgId || timer || (evt.kind !== 'dispatch' && evt.kind !== 'message')) return;
            timer = setTimeout(() => { timer = undefined; void loadAll(); }, 500);
        });
        return () => { stop(); clearTimeout(timer); };
    }, [orgId, loadAll, focused]);

    // Socket events are transient. Catch up when the user returns or reconnects.
    useEffect(() => {
        const catchUp = () => { if (!document.hidden) void loadAll(); };
        document.addEventListener('visibilitychange', catchUp);
        window.addEventListener('online', catchUp);
        return () => {
            document.removeEventListener('visibilitychange', catchUp);
            window.removeEventListener('online', catchUp);
        };
    }, [loadAll]);

    const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);

    const pendingHandoffs = useMemo(
        () => handoffs.filter((h) => h.status === 'pending_approval' && myAccountId && h.toOwnerAccountId === myAccountId),
        [handoffs, myAccountId],
    );
    const waitingHandoffs = handoffs.filter((h) => (h.status === 'pending_approval' || h.status === 'awaiting_input') && (!myAccountId || h.toOwnerAccountId !== myAccountId));
    const blockedHandoffs = handoffs.filter(h => h.status === 'awaiting_input' && h.toOwnerAccountId === myAccountId);
    const runningHandoffs = handoffs.filter((h) => h.status === 'queued' || h.status === 'running');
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
    const doneIssues = useMemo(
        () => issues.filter((i) => i.status === 'done' || i.status === 'cancelled'),
        [issues],
    );
    const pendingBots = useMemo(
        () => (!focused && isAdmin ? agents.filter((a) => a.approvalStatus === 'pending' && !decidedBots.includes(a.id)) : []),
        [focused, agents, isAdmin, decidedBots],
    );

    const actionCount = pendingHandoffs.length + blockedHandoffs.length + attentionIssues.length + pendingBots.length;
    useEffect(() => {
        if (focused || loading || refreshing || stale.issues || stale.handoffs) return;
        useWorkspaceStore.setState(state => ({
            pendingAttentionByOrgId: { ...state.pendingAttentionByOrgId, [orgId]: actionCount },
        }));
    }, [focused, orgId, actionCount, loading, refreshing, stale.issues, stale.handoffs]);
    const activeCount = runningIssues.length + runningHandoffs.length;
    const waitingCount = waitingIssues.length + waitingHandoffs.length;
    const doneCount = doneIssues.length + doneHandoffs.length;

    const hasItems = actionCount + waitingCount + activeCount + doneCount > 0;
    const view = (focused ? undefined : chosenView)
        ?? (actionCount ? 'action' : waitingCount ? 'waiting' : activeCount ? 'active' : doneCount ? 'done' : 'action');
    const activeHandoffs = view === 'waiting' ? waitingHandoffs : runningHandoffs;
    const activeIssues = view === 'waiting' ? waitingIssues : runningIssues;

    const decideHandoff = async (h: OrgAgentHandoffView, decision: 'approve_once' | 'trust_team' | 'reject') => {
        if (h.status !== 'pending_approval' || (decision === 'trust_team' && !h.teamId)) return;
        if (deciding || stale.handoffs || !myAccountId || h.toOwnerAccountId !== myAccountId) return;
        setDeciding(h.id);
        try {
            const { handoff } = await apiOrgs.decideHandoffApproval(orgId, h.id, { decision });
            setHandoffs(prev => prev.map(entry => entry.id === h.id ? handoff : entry));
            toast.success(decision === 'reject' ? (zh ? '已拒绝请求' : 'Rejected') : (zh ? '已批准请求' : 'Approved'));
            // A single request cannot supply an organization-wide count. Re-read it even if the socket echo is lost.
            await Promise.all([
                loadAll(),
                focused ? useWorkspaceStore.getState().loadOrgSidebar(orgId) : onRefreshOrg(),
            ]);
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

    const closeRequest = () => {
        setShowNewHandoff(false);
        setHoMode('ask');
        setHoFacts('');
        setHoIntent('');
    };

    const selectedBot = discoverable.find(a => a.handle === hoTarget);
    const warning = readOnlyWarning(selectedBot, hoMode, zh);
    const handleCreateHandoff = async () => {
        if (stale.bots || warning !== null || !selectedBot) return;
        if (lookup.intercept || !hoTarget || !hoIntent.trim() || sendingHo) return;
        setSendingHo(true);
        try {
            const { handoff } = await apiOrgs.createHandoff(orgId, {
                toHandle: hoTarget,
                mode: hoMode,
                intent: hoIntent.trim(),
                verifiedFacts: hoFacts.trim() || undefined,
            });
            setView(handoff.status === 'pending_approval' ? 'waiting' : 'active');
            closeRequest();
            toast.success(zh ? `已发送给 @${hoTarget}` : `Sent to @${hoTarget}`);
            if (onOpenRequest) return onOpenRequest(handoff.id);
            await loadAll();
            await onRefreshOrg();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : (zh ? '发送失败' : 'Could not send request'));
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
        <div className="org-b1041-panel" data-org-todos-panel data-request-id={handoffId ?? undefined}
            aria-live={focused ? 'polite' : undefined}>
            {focused ? (
                <div className="org-b1041-bar">
                    <Button size="sm" variant="ghost" onClick={() => onOpenRequest?.()}>{zh ? '返回待办' : 'Back to Todos'}</Button>
                    <strong>{zh ? '请求进度' : 'Request status'}</strong>
                    <Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void loadAll()}>{zh ? '刷新' : 'Refresh'}</Button>
                </div>
            ) : (
                <CollaborationControls accountId={myAccountId} orgId={orgId} zh={zh} guide={onGuide}>
                    <div className="org-b1041-bar-actions">
                        <Button size="sm" variant="primary" data-todo-new-handoff-btn aria-expanded={showNewHandoff}
                            onClick={() => { if (showNewHandoff) closeRequest(); else setShowNewHandoff(true); setShowNewIssue(false); }}>
                            <Send size={13} /> {zh ? '请同事的 Bot 帮忙' : "Ask a teammate’s bot"}
                        </Button>
                        {isDesktop && onOpenShared && <Button size="sm" variant="secondary" onClick={onOpenShared}>
                            {zh ? '共享会话与项目' : 'Shared sessions & projects'}
                        </Button>}
                        {isDesktop && onOpenPeople && <Button size="sm" variant="secondary" onClick={onOpenPeople}>
                            {zh ? '成员与 Bot' : 'People & bots'}
                        </Button>}
                        {teamEnabled && eligibleTeams.length > 0 && (
                            <Button size="sm" variant="secondary" data-todo-new-issue-btn onClick={() => { setShowNewIssue(v => !v); closeRequest(); }}>
                                <Plus size={13} /> {zh ? '新建团队 Issue' : 'New Issue'}
                            </Button>
                        )}
                    </div>
                </CollaborationControls>
            )}
            {focused && !incomplete && !handoffs.length && (
                <div className="org-result" role="status">{zh ? '找不到这次请求，可能已失效或你无权查看。' : 'This request is missing or you do not have access.'}</div>
            )}
            {(incomplete || stale.bots) && (
                <div className="org-attention-banner" role="status">
                    {zh ? '以下内容未能刷新，已有结果可能过期' : 'Could not refresh. Results may be out of date.'}
                    {' · '}{[stale.issues && 'Issues', stale.handoffs && (zh ? 'Bot 请求' : 'Bot requests'), stale.bots && 'Bots'].filter(Boolean).join(' / ')}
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
                <div className="org-b1041-card" data-todo-create-handoff-form
                    data-vh-transient-draft={hoIntent || hoFacts || sendingHo ? '' : undefined}>
                    {discoverable.length === 0 ? <div className="org-actions">
                        {!stale.bots && <span className="org-faint">{zh ? '还没有向你开放的 Bot。可以请同事在调用范围中添加你，或先试问自己的 Bot。' : 'No bots are available to you yet. Ask an owner for access or try your own bot.'}</span>}
                        {onOpenPeople && <Button size="sm" onClick={onOpenPeople}>{zh ? '设置我的 Bot' : 'Set up my bot'}</Button>}
                        {!stale.bots && <Button variant="ghost" size="sm" disabled={refreshing} onClick={() => void loadAll()}>{zh ? '刷新' : 'Refresh'}</Button>}
                    </div> : <>
                        <Combobox searchable
                            label={zh ? '找谁帮忙' : 'Choose a bot'}
                            value={hoTarget}
                            onChange={(v) => setHoTarget(v)}
                            placeholder={zh ? '按能力、名称或主人搜索' : 'Search by skill, name or owner'}
                            options={discoverable.map((a) => ({
                                description: [a.ownerDisplayName, a.description, ...(a.capabilities ?? [])].filter(Boolean).join(' · '),
                                value: a.handle,
                                label: `@${a.handle} (${a.displayName}${a.upgradeRequired ? (zh ? ' · 需升级执行端' : ' · update CLI') : a.online ? '' : (zh ? ' · 离线' : ' · offline')})`,
                            }))}
                        />
                        {selectedBot && <div className="org-result">
                            {[selectedBot.ownerAccountId === myAccountId ? (zh ? '我的 Bot' : 'My bot') : selectedBot.ownerDisplayName,
                                selectedBot.upgradeRequired && (zh ? '机器在线，主人升级 CLI 后才能接单' : 'Machine online. The owner needs to update the CLI before pickup.'),
                                warning ?? (selectedBot.requiresApprovalForMe ? (zh ? '需主人审批' : 'Owner consent required') : (zh ? '可直接排队' : 'Can queue directly')),
                                selectedBot.description, ...(selectedBot.capabilities ?? [])].filter(Boolean).join(' · ')}
                        </div>}
                        <Input value={hoIntent} maxLength={2000} onChange={e => setHoIntent(e.target.value)}
                            label={hoMode === 'ask' ? (zh ? '想问什么？' : 'Your question') : (zh ? '需要完成什么？' : 'Task')}
                            placeholder={hoMode === 'ask' ? (zh ? '例如，项目现在进展如何？' : 'How is the project going?')
                                : (zh ? '写明目标和允许的改动范围' : 'Describe the goal and permitted changes')} />
                        {lookup.panel}
                        <BotRequestOptions zh={zh} mode={hoMode} onMode={setHoMode} facts={hoFacts} onFacts={setHoFacts} />
                    </>}
                    <div className="org-actions" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" onClick={closeRequest}>{zh ? '取消' : 'Cancel'}</Button>
                        <Button size="sm" variant="primary" disabled={lookup.intercept || stale.bots || warning !== null || !selectedBot || !hoIntent.trim() || sendingHo} onClick={() => void handleCreateHandoff()}>
                            <Send size={12} /> {hoMode === 'ask' ? (zh ? '发送问题' : 'Send question') : (zh ? '委派任务' : 'Delegate task')}
                        </Button>
                    </div>
                </div>
            )}

            {!focused && hasItems && <div className="org-b1041-bar">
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
            </div>}

            {/* VIEW 1: NEEDS ACTION (Unified Approvals + Decisions + Reviews) */}
            {view === 'action' && (
                actionCount === 0 ? (focused || showNewIssue || showNewHandoff || incomplete) ? null : (
                    <EmptyState
                        icon={<CheckCircle2 size={24} />}
                        title={zh ? '暂无待处理事项' : 'All caught up'}
                        description={zh ? '可以直接请同事的 Bot 帮忙，收到回复后这里会显示结果。'
                            : 'Ask a teammate’s bot a question. Replies will appear here.'}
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
                                        <strong>{zh ? `Bot 请求待审批 (${pendingHandoffs.length})` : `Bot requests awaiting approval (${pendingHandoffs.length})`}</strong>
                                    </span>
                                </div>
                                <div className="org-issue-list">
                                    {pendingHandoffs.map((h) => (
                                        <div key={h.id} className="org-attention-banner" data-todo-handoff={h.id}>
                                            <div className="org-card-head">
                                                <div className="org-wizard-title-row">
                                                    <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                                    <span className="org-chip">{requestModeLabel(h.mode, zh)}</span>
                                                    <span className="org-status-pill is-warn">{zh ? '待审批' : 'Pending'}</span>
                                                </div>
                                            </div>
                                            <div className="org-desc">{h.intent}</div>
                                            {h.mode === 'room' && h.linkedRoomId && <span className="org-faint">
                                                {zh ? '回答将发回原群，群成员均可查看。' : 'Everyone in the room can read this answer.'}
                                            </span>}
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
                        description={zh ? '发出的请求会在这里更新进度。' : 'Follow progress on your requests here.'}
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
                                    <strong>{zh ? `Bot 请求 (${activeHandoffs.length})` : `Bot requests (${activeHandoffs.length})`}</strong>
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
                                                {!focused && onOpenRequest && <Button size="sm" variant="ghost" onClick={() => onOpenRequest(h.id)}>
                                                    {zh ? '查看进度' : 'View progress'}
                                                </Button>}
                                                {h.toOwnerAccountId === myAccountId && h.resultSessionId && (
                                                    <Button size="sm" variant="secondary" onClick={() => openWatch(h.resultSessionId!, h.toAgentHandle)}>
                                                        <Columns2 size={12} /> {zh ? '旁观' : 'Watch'}
                                                    </Button>
                                                )}
                                                {roomsEnabled && !h.linkedRoomId && h.resultSummary && <Checkbox
                                                    checked={includeResult === h.id} onCheckedChange={checked => setIncludeResult(checked ? h.id : null)}>
                                                    {zh ? '带上结果摘要' : 'Include summary'}
                                                </Checkbox>}
                                                {roomsEnabled && !h.linkedRoomId && (
                                                    <Button size="sm" variant="ghost" onClick={async () => {
                                                        const include = includeResult === h.id && !!h.resultSummary;
                                                        const audience = [h.fromName, h.toOwnerName, '@' + h.toAgentHandle].join(' · ');
                                                        if (!await Modal.confirm(zh ? '创建私密群聊？' : 'Create a private room?',
                                                            audience + '\n' + (include ? h.resultSummary : zh ? '不带入提问、背景或执行会话。' : 'No question, context or session will be copied.'))) return;
                                                        const res = await apiOrgs.escalateHandoffToRoom(orgId, h.id, include);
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
                        description={zh ? '处理完的事项和 Bot 回复都会保存在这里。' : 'Finished work and bot replies appear here.'}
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
                                <div className="org-issue-main org-request-result">
                                    <div className="org-wizard-title-row">
                                        <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                        <span className={`org-status-pill is-${h.status}`}>
                                            {zh ? (HANDOFF_STATUS_LABELS[h.status]?.zh ?? h.status) : (HANDOFF_STATUS_LABELS[h.status]?.en ?? h.status)}
                                        </span>
                                    </div>
                                    <div className="org-faint">{h.intent}</div>
                                    {h.resultSummary?.trim() && <SharedResult text={h.resultSummary} />}
                                    {h.error && <div role="status" className="org-result">{h.error === 'empty_result'
                                        ? (zh ? '未收到文字结果，可重新提问' : 'No text returned. Try asking again.') : h.error}</div>}
                                    <HandoffFollowUp request={h} accountId={myAccountId} orgId={orgId} zh={zh} stale={stale.handoffs}
                                        onSent={id => {
                                            if (onOpenRequest) onOpenRequest(id);
                                            else { setView(undefined); void loadAll(); }
                                        }} />
                                </div>
                                {!focused && onOpenRequest && <Button size="sm" variant="ghost" onClick={() => onOpenRequest(h.id)}>
                                    {zh ? '查看结果' : 'View result'}
                                </Button>}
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
