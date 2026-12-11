import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    AlertTriangle,
    ArrowRightLeft,
    Check,
    CheckCircle2,
    Columns2,
    ExternalLink,
    FolderGit2,
    Layers,
    MessageSquare,
    Plus,
    Send,
    Settings2,
    ShieldAlert,
    Sparkles,
    X,
} from 'lucide-react';
import type {
    OrgAgentHandoffMode,
    OrgAgentHandoffView,
    OrgAgentView,
    OrgAuditEventView,
    OrgDiscoverableAgentView,
    OrgProjectView,
    OrgSecuritySettings,
    OrgTeamIssueCommentView,
    OrgTeamIssuePriority,
    OrgTeamIssueView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { apiOrgs } from '@/sync/apiOrgs';
import { useProjects } from '@/sync/projects';
import { useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { Button, Checkbox, EmptyState, Input, SelectMenu, Spinner, toast } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';

interface TeamWorkspacePanelProps {
    orgId: string;
    orgSlug: string;
    mode: 'teams' | 'handoffs' | 'projects' | 'security';
    zh: boolean;
    isAdmin: boolean;
    myAccountId: string | null;
    agents: readonly OrgAgentView[];
    myMachines: ReadonlyArray<{ id: string; active?: boolean; metadata?: { displayName?: string; host?: string } | null }>;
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

/**
 * B-1041: Unified Org Team Governance, Team Issues Closed Loop, Cross-Session Handoffs,
 * Team Projects + Per-Machine Local Mappings, and Security Kill Switch / Audit Panel.
 */
export function TeamWorkspacePanel({
    orgId,
    orgSlug,
    mode,
    zh,
    isAdmin,
    myAccountId,
    agents,
    myMachines,
    onRefreshOrg,
}: TeamWorkspacePanelProps) {
    const navigate = useNavigate();
    const openSplitPeek = useWorkbenchTabsStore((s) => s.openSplitPeek);
    const personalProjects = useProjects().projects.filter((p) => !p.archivedAt);

    const [loading, setLoading] = useState(true);
    const [teams, setTeams] = useState<OrgTeamSummaryView[]>([]);
    const [selectedTeamId, setSelectedTeamId] = useState<string>('');
    const [issues, setIssues] = useState<OrgTeamIssueView[]>([]);
    const [handoffs, setHandoffs] = useState<OrgAgentHandoffView[]>([]);
    const [discoverable, setDiscoverable] = useState<OrgDiscoverableAgentView[]>([]);
    const [orgProjects, setOrgProjects] = useState<OrgProjectView[]>([]);
    const [security, setSecurity] = useState<OrgSecuritySettings | null>(null);
    const [auditEvents, setAuditEvents] = useState<OrgAuditEventView[]>([]);

    // Create Team form
    const [showCreateTeam, setShowCreateTeam] = useState(false);
    const [newTeamName, setNewTeamName] = useState('');
    const [newTeamSlug, setNewTeamSlug] = useState('');
    const [newTeamPrefix, setNewTeamPrefix] = useState('');
    const [newTeamAutoClaim, setNewTeamAutoClaim] = useState(false);

    // Create Team Issue form
    const [showCreateIssue, setShowCreateIssue] = useState(false);
    const [issueTitle, setIssueTitle] = useState('');
    const [issueDesc, setIssueDesc] = useState('');
    const [issuePriority, setIssuePriority] = useState<OrgTeamIssuePriority>('medium');
    const [issueAgentId, setIssueAgentId] = useState('');
    const [issueProjectId, setIssueProjectId] = useState('');
    const [activeIssueDetail, setActiveIssueDetail] = useState<{ issue: OrgTeamIssueView; comments: OrgTeamIssueCommentView[] } | null>(null);
    const [issueCommentBody, setIssueCommentBody] = useState('');

    // Team settings drawer
    const [showTeamSettings, setShowTeamSettings] = useState(false);
    const [teamCtxContent, setTeamCtxContent] = useState('');

    // New Direct Handoff form
    const [showNewHandoff, setShowNewHandoff] = useState(false);
    const [hoHandle, setHoHandle] = useState('');
    const [hoMode, setHoMode] = useState<OrgAgentHandoffMode>('ask');
    const [hoIntent, setHoIntent] = useState('');
    const [hoFacts, setHoFacts] = useState('');
    const [hoExpected, setHoExpected] = useState('');
    const [hoBoundaries, setHoBoundaries] = useState('');

    // Create Org Project + Local Path Mapping
    const [showCreateProj, setShowCreateProj] = useState(false);
    const [projName, setProjName] = useState('');
    const [projGoal, setProjGoal] = useState('');
    const [projTeamId, setProjTeamId] = useState('');
    const [mappingProjId, setMappingProjId] = useState<string | null>(null);
    const [mappingMachineId, setMappingMachineId] = useState(myMachines[0]?.id ?? '');
    const [mappingPath, setMappingPath] = useState('');

    const loadAll = useCallback(async () => {
        setLoading(true);
        try {
            const [tRes, iRes, hRes, dRes, pRes, sRes, aRes] = await Promise.all([
                apiOrgs.listTeams(orgId).catch(() => ({ teams: [] })),
                apiOrgs.listTeamIssues(orgId).catch(() => ({ issues: [] })),
                apiOrgs.listHandoffs(orgId).catch(() => ({ handoffs: [] })),
                apiOrgs.discoverAgents({ orgId }).catch(() => ({ agents: [] })),
                apiOrgs.listOrgProjectsDetailed(orgId).catch(() => ({ projects: [] })),
                apiOrgs.getSecuritySettings(orgId).catch(() => ({ security: null })),
                apiOrgs.listAuditEvents(orgId, { limit: 60 }).catch(() => ({ events: [] })),
            ]);
            setTeams(tRes.teams);
            setIssues(iRes.issues);
            setHandoffs(hRes.handoffs);
            setDiscoverable(dRes.agents);
            setOrgProjects(pRes.projects);
            if (sRes.security) setSecurity(sRes.security);
            setAuditEvents(aRes.events);
            setSelectedTeamId((cur) => {
                if (cur && tRes.teams.some((t) => t.id === cur)) return cur;
                return tRes.teams[0]?.id ?? '';
            });
        } finally {
            setLoading(false);
        }
    }, [orgId]);

    useEffect(() => {
        void loadAll();
    }, [loadAll]);

    const selectedTeam = useMemo(() => teams.find((t) => t.id === selectedTeamId) ?? null, [teams, selectedTeamId]);

    useEffect(() => {
        if (!selectedTeamId || !showTeamSettings) return;
        apiOrgs.getContextDoc('team', selectedTeamId, 'index')
            .then((r) => setTeamCtxContent(r.doc.content))
            .catch(() => setTeamCtxContent(''));
    }, [selectedTeamId, showTeamSettings]);

    const visibleIssues = useMemo(
        () => (selectedTeamId ? issues.filter((i) => i.teamId === selectedTeamId) : issues),
        [issues, selectedTeamId],
    );

    const attentionIssues = useMemo(
        () => visibleIssues.filter((i) => i.claimStatus === 'pending_approval' || i.status === 'awaiting_input' || i.status === 'in_review'),
        [visibleIssues],
    );

    const incomingPendingHandoffs = useMemo(
        () => handoffs.filter((h) => h.status === 'pending_approval' && h.toOwnerAccountId === myAccountId),
        [handoffs, myAccountId],
    );

    const handleCreateTeam = async () => {
        const name = newTeamName.trim();
        const slug = (newTeamSlug.trim() || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 32);
        const keyPrefix = (newTeamPrefix.trim() || slug.replace(/[^a-z0-9]/g, '').slice(0, 3) || 'TM').toUpperCase();
        if (!name || slug.length < 3) {
            toast.error(zh ? '请填写团队名称（slug 至少 3 位小写字母/数字）' : 'Enter team name (slug ≥3 chars)');
            return;
        }
        try {
            const { team } = await apiOrgs.createTeam(orgId, {
                name,
                slug,
                keyPrefix,
                settings: { autoClaimIssues: newTeamAutoClaim, autoCreateIssueRoom: true, requireIssueReview: true },
            });
            toast.success(zh ? `已创建团队「${team.name}」` : `Created team "${team.name}"`);
            setShowCreateTeam(false);
            setNewTeamName('');
            setNewTeamSlug('');
            setNewTeamPrefix('');
            setSelectedTeamId(team.id);
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create team');
        }
    };

    const handleToggleTeamSetting = async (key: keyof OrgTeamSummaryView['settings'], val: boolean) => {
        if (!selectedTeam) return;
        const tid = selectedTeam.id;
        setTeams((prev) => prev.map((t) => (t.id === tid ? { ...t, settings: { ...t.settings, [key]: val } } : t)));
        try {
            await apiOrgs.updateTeam(orgId, tid, { settings: { [key]: val } });
            toast.success(zh ? '团队策略已更新' : 'Team setting updated');
            await loadAll();
        } catch (err: any) {
            setTeams((prev) => prev.map((t) => (t.id === tid ? { ...t, settings: { ...t.settings, [key]: !val } } : t)));
            toast.error(err?.message || 'Failed to update team setting');
        }
    };

    const handleSaveTeamContext = async () => {
        if (!selectedTeam) return;
        try {
            await apiOrgs.putContextDoc('team', selectedTeam.id, 'index', {
                title: `${selectedTeam.name} Team Context`,
                content: teamCtxContent,
            });
            toast.success(zh ? '已保存团队上下文' : 'Saved team context');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save team context');
        }
    };

    const handleCreateIssue = async () => {
        if (!selectedTeam || !issueTitle.trim()) return;
        try {
            const { issue } = await apiOrgs.createTeamIssue(orgId, selectedTeam.id, {
                title: issueTitle.trim(),
                description: issueDesc.trim(),
                priority: issuePriority,
                assigneeAgentId: issueAgentId || null,
                projectId: issueProjectId || null,
            });
            toast.success(
                issue.linkedRoomId
                    ? (zh ? `已创建 ${issue.issueKey} 并自动拉起作战群` : `Created ${issue.issueKey} & War Room`)
                    : (zh ? `已创建 ${issue.issueKey}` : `Created ${issue.issueKey}`),
            );
            setShowCreateIssue(false);
            setIssueTitle('');
            setIssueDesc('');
            setIssueAgentId('');
            await loadAll();
            await onRefreshOrg();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create issue');
        }
    };

    const handleClaimIssue = async (issueId: string, agentId: string) => {
        try {
            const res = await apiOrgs.claimTeamIssue(orgId, issueId, { agentId });
            toast.success(
                res.mode === 'auto_claimed'
                    ? (zh ? `Bot 已自动抢单并拉起作战群！` : `Bot auto-claimed & opened War Room!`)
                    : (zh ? `Bot 已发起认领申请，等待人类批准` : `Bot proposed claim — awaiting human approval`),
            );
            await loadAll();
            await onRefreshOrg();
        } catch (err: any) {
            toast.error(err?.message || 'Claim failed');
        }
    };

    const handleDecideClaim = async (issueId: string, decision: 'approve' | 'reject') => {
        try {
            await apiOrgs.decideTeamIssueClaim(orgId, issueId, decision);
            toast.success(
                decision === 'approve'
                    ? (zh ? '已批准认领，自动拉起作战群并派单' : 'Approved claim — War Room started')
                    : (zh ? '已拒绝本次认领申请' : 'Rejected claim proposal'),
            );
            await loadAll();
            await onRefreshOrg();
        } catch (err: any) {
            toast.error(err?.message || 'Decision failed');
        }
    };

    const handleReviewIssue = async (issueId: string, decision: 'approve' | 'request_changes', archiveRoom = false) => {
        try {
            await apiOrgs.reviewTeamIssue(orgId, issueId, { decision, archiveRoom });
            toast.success(
                decision === 'approve'
                    ? (zh ? '验收通过，Issue 已完成并沉淀摘要' : 'Review approved — Issue completed')
                    : (zh ? '已退回修改，继续跟进' : 'Requested changes'),
            );
            setActiveIssueDetail(null);
            await loadAll();
            await onRefreshOrg();
        } catch (err: any) {
            toast.error(err?.message || 'Review failed');
        }
    };

    const openIssueDetail = async (issueId: string) => {
        try {
            const detail = await apiOrgs.getTeamIssueDetail(orgId, issueId);
            setActiveIssueDetail(detail);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load issue');
        }
    };

    const handleAddIssueComment = async () => {
        if (!activeIssueDetail || !issueCommentBody.trim()) return;
        try {
            await apiOrgs.addTeamIssueComment(orgId, activeIssueDetail.issue.id, { body: issueCommentBody.trim() });
            setIssueCommentBody('');
            await openIssueDetail(activeIssueDetail.issue.id);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to comment');
        }
    };

    const handleCreateHandoff = async () => {
        if (!hoHandle.trim() || !hoIntent.trim()) {
            toast.error(zh ? '请选择目标 @Bot 并填写任务目标' : 'Select a target @bot and enter intent');
            return;
        }
        try {
            const { handoff } = await apiOrgs.createHandoff(orgId, {
                toHandle: hoHandle.trim(),
                teamId: selectedTeamId || undefined,
                mode: hoMode,
                intent: hoIntent.trim(),
                verifiedFacts: hoFacts.trim() || undefined,
                expectedOutput: hoExpected.trim() || undefined,
                boundaries: hoBoundaries.trim() || undefined,
            });
            toast.success(
                handoff.status === 'pending_approval'
                    ? (zh ? `已发送交接请求给 @${handoff.toAgentHandle}（等待主人批准）` : `Handoff sent to @${handoff.toAgentHandle} (awaiting owner approval)`)
                    : (zh ? `已直接派发给 @${handoff.toAgentHandle}` : `Dispatched handoff to @${handoff.toAgentHandle}`),
            );
            setShowNewHandoff(false);
            setHoIntent('');
            setHoFacts('');
            setHoExpected('');
            setHoBoundaries('');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Handoff failed');
        }
    };

    const handleDecideHandoff = async (handoffId: string, decision: 'approve_once' | 'trust_team' | 'reject') => {
        try {
            await apiOrgs.decideHandoffApproval(orgId, handoffId, { decision });
            toast.success(
                decision === 'trust_team'
                    ? (zh ? '已批准并信任该 Team（后续免审直通）' : 'Approved & trusted Team')
                    : decision === 'approve_once'
                        ? (zh ? '已批准本次交接并开始执行' : 'Approved once — dispatched')
                        : (zh ? '已拒绝该交接请求' : 'Rejected handoff'),
            );
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to decide handoff');
        }
    };

    const handleEscalateHandoff = async (handoffId: string) => {
        try {
            const { roomId } = await apiOrgs.escalateHandoffToRoom(orgId, handoffId);
            toast.success(zh ? '已一键升级为协作群' : 'Escalated to collaboration room');
            await onRefreshOrg();
            navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(roomId)}`);
        } catch (err: any) {
            toast.error(err?.message || 'Escalation failed');
        }
    };

    const handleCreateOrgProject = async () => {
        if (!projName.trim()) return;
        try {
            await apiOrgs.createOrgProject(orgId, {
                name: projName.trim(),
                goal: projGoal.trim() || undefined,
                teamId: projTeamId || null,
                visibility: projTeamId ? 'team' : 'org',
            });
            toast.success(zh ? '已创建组织项目' : 'Created org project');
            setShowCreateProj(false);
            setProjName('');
            setProjGoal('');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create project');
        }
    };

    const handleSaveLocalMapping = async () => {
        if (!mappingProjId || !mappingMachineId || !mappingPath.trim()) return;
        try {
            await apiOrgs.upsertProjectLocalMapping(orgId, mappingProjId, {
                machineId: mappingMachineId,
                localPath: mappingPath.trim(),
            });
            toast.success(zh ? '已绑定本机仓库目录' : 'Saved local directory mapping');
            setMappingProjId(null);
            setMappingPath('');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save mapping');
        }
    };

    const handlePromotePersonalProject = async (projectId: string) => {
        try {
            await apiOrgs.promoteProjectToOrg(orgId, projectId, {
                teamId: selectedTeamId || null,
                visibility: selectedTeamId ? 'team' : 'org',
            });
            toast.success(zh ? '已升级为团队项目（原有私密会话保持私有）' : 'Promoted to Team Project (private sessions stayed private)');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Promote failed');
        }
    };

    const handleToggleSecurity = async (key: keyof OrgSecuritySettings, val: boolean) => {
        setSecurity((prev) => (prev ? { ...prev, [key]: val } : prev));
        try {
            const { security: next } = await apiOrgs.updateSecuritySettings(orgId, { [key]: val });
            setSecurity(next);
            toast.success(zh ? '组织安全护栏已更新' : 'Org security guardrails updated');
            await loadAll();
        } catch (err: any) {
            setSecurity((prev) => (prev ? { ...prev, [key]: !val } : prev));
            toast.error(err?.message || 'Failed to update security settings');
        }
    };

    if (loading) {
        return <div className="org-panel-loading"><Spinner size={18} /></div>;
    }

    // ---- MODE 1: TEAMS & TEAM ISSUES CLOSED LOOP ----
    if (mode === 'teams') {
        const myOwnedAgents = agents.filter((a) => a.enabled && !a.paused);
        return (
            <div className="org-b1041-panel" data-team-workspace-panel>
                <div className="org-b1041-bar">
                    <div className="org-team-pills" role="tablist">
                        {teams.map((t) => (
                            <button
                                key={t.id}
                                type="button"
                                role="tab"
                                aria-selected={selectedTeamId === t.id}
                                className={`org-team-pill${selectedTeamId === t.id ? ' is-active' : ''}`}
                                data-team-pill={t.slug}
                                onClick={() => setSelectedTeamId(t.id)}
                            >
                                <Layers size={12} />
                                <span>{t.name}</span>
                                <span className="org-team-key mono">{t.keyPrefix}</span>
                                {t.attentionCount > 0 && <span className="org-attn-badge mono">{t.attentionCount}</span>}
                            </button>
                        ))}
                    </div>
                    <div className="org-b1041-bar-actions">
                        {selectedTeam && (
                            <Button size="sm" onClick={() => setShowTeamSettings((v) => !v)} data-team-settings-btn>
                                <Settings2 size={13} /> {zh ? '团队策略 & 上下文' : 'Team Settings'}
                            </Button>
                        )}
                        <Button size="sm" onClick={() => setShowCreateTeam((v) => !v)} data-new-team-btn>
                            <Plus size={13} /> {zh ? '新建 Team' : 'New Team'}
                        </Button>
                        {selectedTeam && (
                            <Button size="sm" variant="primary" onClick={() => setShowCreateIssue((v) => !v)} data-new-issue-btn>
                                <Plus size={13} /> {zh ? '新建需求 Issue' : 'New Issue'}
                            </Button>
                        )}
                    </div>
                </div>

                {showCreateTeam && (
                    <div className="org-b1041-card" data-create-team-form>
                        <h4>{zh ? '创建二级 Team' : 'Create Team'}</h4>
                        <div className="org-form-grid">
                            <Input value={newTeamName} onChange={(e) => setNewTeamName(e.target.value)} placeholder={zh ? '团队名，如 Infra / Product' : 'Team name'} />
                            <Input value={newTeamSlug} onChange={(e) => setNewTeamSlug(e.target.value)} placeholder="slug (infra)" />
                            <Input value={newTeamPrefix} onChange={(e) => setNewTeamPrefix(e.target.value)} placeholder={zh ? '编号前缀 (INF)' : 'Prefix (INF)'} />
                        </div>
                        <Checkbox
                            className="org-check-row"
                            checked={newTeamAutoClaim}
                            onCheckedChange={(checked) => setNewTeamAutoClaim(checked)}
                        >
                            {zh ? '允许 Bot 自动抢单直接开跑（关闭则默认「Bot 申请认领 → 人类点批准」）' : 'Allow bots to auto-claim open issues (off = propose & wait for approval)'}
                        </Checkbox>
                        <div className="org-card-actions">
                            <Button size="sm" onClick={() => setShowCreateTeam(false)}>{zh ? '取消' : 'Cancel'}</Button>
                            <Button size="sm" variant="primary" onClick={() => void handleCreateTeam()}>{zh ? '创建团队' : 'Create Team'}</Button>
                        </div>
                    </div>
                )}

                {selectedTeam && showTeamSettings && (
                    <div className="org-b1041-card" data-team-settings-panel>
                        <div className="org-card-head">
                            <strong>{zh ? `「${selectedTeam.name}」治理开关与团队上下文` : `${selectedTeam.name} Governance & Team Context`}</strong>
                            <button type="button" className="org-icon-btn" onClick={() => setShowTeamSettings(false)}><X size={14} /></button>
                        </div>
                        <div className="org-toggle-grid">
                            <Checkbox
                                className="org-check-row"
                                data-toggle-auto-claim=""
                                checked={selectedTeam.settings.autoClaimIssues}
                                onCheckedChange={(checked) => void handleToggleTeamSetting('autoClaimIssues', checked)}
                            >
                                {zh ? 'Bot 自动认领 Issue（原子锁防抢单，开启即抢单直跑）' : 'Auto-claim Issues (atomic CAS lock)'}
                            </Checkbox>
                            <Checkbox
                                className="org-check-row"
                                checked={selectedTeam.settings.autoCreateIssueRoom}
                                onCheckedChange={(checked) => void handleToggleTeamSetting('autoCreateIssueRoom', checked)}
                            >
                                {zh ? '认领/开工自动拉起 Issue 作战群' : 'Auto-create Issue War Room on start'}
                            </Checkbox>
                            <Checkbox
                                className="org-check-row"
                                checked={selectedTeam.settings.requireIssueReview}
                                onCheckedChange={(checked) => void handleToggleTeamSetting('requireIssueReview', checked)}
                            >
                                {zh ? '强制人类 Review 验收后才可完结（禁止 Bot 自判 Done）' : 'Require human review before Done'}
                            </Checkbox>
                            <Checkbox
                                className="org-check-row"
                                checked={selectedTeam.settings.requireBotApproval}
                                onCheckedChange={(checked) => void handleToggleTeamSetting('requireBotApproval', checked)}
                            >
                                {zh ? 'Autonomous 级 Bot 加入团队需 Lead 审批' : 'Require Lead approval for autonomous bots'}
                            </Checkbox>
                        </div>
                        <label className="org-field">
                            <span>{zh ? 'Team Context（自动注入本团队所有成员与 Bot 的第 2 层上下文）' : 'Team Context Markdown (Layer 2)'}</span>
                            <textarea
                                className="org-textarea"
                                rows={3}
                                value={teamCtxContent}
                                onChange={(e) => setTeamCtxContent(e.target.value)}
                                placeholder={zh ? '写本团队仓库、发版流程、值班规则…' : 'Team architecture, repos, release rules...'}
                            />
                        </label>
                        <div className="org-card-actions">
                            <Button size="sm" variant="primary" onClick={() => void handleSaveTeamContext()}>{zh ? '保存团队上下文' : 'Save Team Context'}</Button>
                        </div>
                    </div>
                )}

                {selectedTeam && showCreateIssue && (
                    <div className="org-b1041-card" data-create-issue-form>
                        <h4>{zh ? `在「${selectedTeam.name}」新建需求 Issue` : `New Issue in ${selectedTeam.name}`}</h4>
                        <div className="org-form-grid">
                            <Input value={issueTitle} onChange={(e) => setIssueTitle(e.target.value)} placeholder={zh ? '需求标题，如：修复集群 OOM 告警' : 'Issue title'} />
                            <SelectMenu<OrgTeamIssuePriority>
                                label={zh ? '优先级' : 'Priority'}
                                value={issuePriority}
                                onChange={(v) => setIssuePriority(v)}
                                options={[
                                    { value: 'urgent', label: zh ? '紧急 Urgent' : 'Urgent' },
                                    { value: 'high', label: zh ? '高 High' : 'High' },
                                    { value: 'medium', label: zh ? '中 Medium' : 'Medium' },
                                    { value: 'low', label: zh ? '低 Low' : 'Low' },
                                ]}
                            />
                            <SelectMenu
                                label={zh ? '指派 Bot' : 'Assign Bot'}
                                value={issueAgentId}
                                onChange={(v) => setIssueAgentId(v)}
                                options={[
                                    { value: '', label: zh ? '不指派（放入开放池等 Bot 认领）' : 'Open Pool (for Bot claim)' },
                                    ...myOwnedAgents.map((a) => ({ value: a.id, label: `@${a.handle} (${a.displayName})` })),
                                ]}
                            />
                            <SelectMenu
                                label={zh ? '关联项目' : 'Link Project'}
                                value={issueProjectId}
                                onChange={(v) => setIssueProjectId(v)}
                                options={[
                                    { value: '', label: zh ? '关联项目（可选）' : 'Link Project (optional)' },
                                    ...orgProjects.map((p) => ({ value: p.id, label: p.name })),
                                ]}
                            />
                        </div>
                        <textarea
                            className="org-textarea"
                            rows={3}
                            value={issueDesc}
                            onChange={(e) => setIssueDesc(e.target.value)}
                            placeholder={zh ? '补充背景、验收标准与约束边界…' : 'Context, acceptance criteria, boundaries...'}
                        />
                        <div className="org-card-actions">
                            <Button size="sm" onClick={() => setShowCreateIssue(false)}>{zh ? '取消' : 'Cancel'}</Button>
                            <Button size="sm" variant="primary" onClick={() => void handleCreateIssue()}>{zh ? '提交 Issue' : 'Create Issue'}</Button>
                        </div>
                    </div>
                )}

                {teams.length === 0 ? (
                    <EmptyState
                        title={zh ? '还没有二级 Team' : 'No teams yet'}
                        description={zh ? '创建公司下的第一个 Team（如 Infra / Product / AI Lab），即可开启团队级 Issue 池、Bot 认领闭环与 Team Context。' : 'Create your first team to unlock scoped Team Issues, Bot claim workflows, and Team Context.'}
                        actions={<Button variant="primary" onClick={() => setShowCreateTeam(true)}><Plus size={14} /> {zh ? '创建第一个 Team' : 'Create first team'}</Button>}
                    />
                ) : (
                    <>
                        {/* Mira-style Attention Needed Banner */}
                        {attentionIssues.length > 0 && (
                            <div className="org-attention-banner" data-team-attention-queue>
                                <div className="org-attention-head">
                                    <AlertTriangle size={14} />
                                    <strong>{zh ? `待你拍板 / 验收 (${attentionIssues.length})` : `Needs Attention / Review (${attentionIssues.length})`}</strong>
                                </div>
                                <div className="org-attention-list">
                                    {attentionIssues.map((i) => (
                                        <div key={i.id} className="org-attention-row">
                                            <span className="org-issue-key mono">{i.issueKey}</span>
                                            <span className="org-attention-title">{i.title}</span>
                                            {i.claimStatus === 'pending_approval' && (
                                                <div className="org-inline-btns">
                                                    <span className="org-chip is-warn">@{i.pendingClaimAgentHandle} {zh ? '申请认领' : 'proposes claim'}</span>
                                                    <Button size="sm" variant="primary" data-approve-claim={i.id} onClick={() => void handleDecideClaim(i.id, 'approve')}>
                                                        <Check size={12} /> {zh ? '批准并拉群' : 'Approve & Start'}
                                                    </Button>
                                                    <Button size="sm" onClick={() => void handleDecideClaim(i.id, 'reject')}>{zh ? '拒绝' : 'Reject'}</Button>
                                                </div>
                                            )}
                                            {i.status === 'in_review' && (
                                                <div className="org-inline-btns">
                                                    <Button size="sm" variant="primary" data-approve-review={i.id} onClick={() => void handleReviewIssue(i.id, 'approve', true)}>
                                                        <CheckCircle2 size={12} /> {zh ? '验收通过并归档群' : 'Approve & Archive'}
                                                    </Button>
                                                    <Button size="sm" onClick={() => void handleReviewIssue(i.id, 'request_changes')}>{zh ? '退回修改' : 'Request Changes'}</Button>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Team Issues List */}
                        <div className="org-issue-list" data-team-issues-list>
                            {visibleIssues.length === 0 ? (
                                <EmptyState
                                    title={zh ? '暂无团队需求' : 'No team issues yet'}
                                    description={zh ? '提一个 Issue 放进池子，让团队里的 Bot 认领、自动拉作战群并持续跟进。' : 'Create an issue and let a team bot claim it, open a War Room, and drive it to review.'}
                                />
                            ) : visibleIssues.map((issue) => (
                                <div key={issue.id} className="org-issue-row" data-team-issue-key={issue.issueKey}>
                                    <div className="org-issue-main" onClick={() => void openIssueDetail(issue.id)}>
                                        <span className="org-issue-key mono">{issue.issueKey}</span>
                                        <span className={`org-status-pill is-${issue.status}`}>
                                            {zh ? ISSUE_STATUS_LABELS[issue.status]?.zh ?? issue.status : ISSUE_STATUS_LABELS[issue.status]?.en ?? issue.status}
                                        </span>
                                        <strong className="org-issue-title">{issue.title}</strong>
                                        {issue.projectName && <span className="org-chip">{issue.projectName}</span>}
                                        {issue.assigneeAgentHandle && (
                                            <span className="org-chip is-agent">
                                                <ProviderLogo harness={issue.assigneeAgentHarness ?? undefined} size={12} />
                                                @{issue.assigneeAgentHandle}
                                            </span>
                                        )}
                                    </div>
                                    <div className="org-issue-actions">
                                        {!issue.assigneeAgentId && issue.claimStatus !== 'pending_approval' && myOwnedAgents.length > 0 && (
                                            <div data-claim-select={issue.issueKey}>
                                                <SelectMenu
                                                    size="sm"
                                                    label={zh ? 'Bot 认领' : 'Bot Claim'}
                                                    value=""
                                                    placeholder={selectedTeam?.settings.autoClaimIssues ? (zh ? '派 Bot 立即抢单…' : 'Auto-claim with Bot…') : (zh ? '让 Bot 申请认领…' : 'Propose Bot claim…')}
                                                    onChange={(agentId) => {
                                                        if (agentId) void handleClaimIssue(issue.id, agentId);
                                                    }}
                                                    options={myOwnedAgents.map((a) => ({ value: a.id, label: `@${a.handle}` }))}
                                                />
                                            </div>
                                        )}
                                        {issue.linkedRoomId && (
                                            <Button
                                                size="sm"
                                                data-open-war-room={issue.issueKey}
                                                onClick={() => navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(issue.linkedRoomId!)}`)}
                                            >
                                                <MessageSquare size={12} /> {zh ? '进入作战群' : 'War Room'}
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </>
                )}

                {activeIssueDetail && (
                    <div className="org-modal-backdrop" onClick={() => setActiveIssueDetail(null)}>
                        <div className="org-modal org-issue-drawer" onClick={(e) => e.stopPropagation()}>
                            <div className="org-modal-head">
                                <div className="org-wizard-title-row">
                                    <span className="org-issue-key mono">{activeIssueDetail.issue.issueKey}</span>
                                    <strong>{activeIssueDetail.issue.title}</strong>
                                </div>
                                <button type="button" className="org-icon-btn" onClick={() => setActiveIssueDetail(null)}><X size={16} /></button>
                            </div>
                            <div className="org-wizard-body">
                                <p className="org-issue-desc">{activeIssueDetail.issue.description || (zh ? '暂无描述' : 'No description')}</p>
                                <div className="org-inline-btns">
                                    {activeIssueDetail.issue.status === 'in_progress' && (
                                        <Button size="sm" variant="primary" onClick={async () => {
                                            await apiOrgs.updateTeamIssue(orgId, activeIssueDetail.issue.id, { status: 'in_review' });
                                            await openIssueDetail(activeIssueDetail.issue.id);
                                            await loadAll();
                                        }}>
                                            {zh ? '提交人类验收 (In Review)' : 'Submit for Review'}
                                        </Button>
                                    )}
                                    {activeIssueDetail.issue.status === 'in_review' && (
                                        <Button size="sm" variant="primary" onClick={() => void handleReviewIssue(activeIssueDetail.issue.id, 'approve', true)}>
                                            <CheckCircle2 size={13} /> {zh ? '验收通过 & 完成' : 'Approve & Complete'}
                                        </Button>
                                    )}
                                </div>
                                <div className="org-timeline">
                                    {activeIssueDetail.comments.map((cm) => (
                                        <div key={cm.id} className="org-timeline-item">
                                            <div className="org-timeline-meta">
                                                <strong>{cm.authorHandle ? `@${cm.authorHandle}` : cm.authorName}</strong>
                                                <span className="org-faint mono">{new Date(cm.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                            </div>
                                            <div>{cm.body}</div>
                                        </div>
                                    ))}
                                </div>
                                <div className="org-comment-composer">
                                    <Input
                                        value={issueCommentBody}
                                        onChange={(e) => setIssueCommentBody(e.target.value)}
                                        placeholder={zh ? '补充进度或评审意见…' : 'Add comment or milestone...'}
                                        onKeyDown={(e) => { if (e.key === 'Enter') void handleAddIssueComment(); }}
                                    />
                                    <Button size="sm" variant="primary" onClick={() => void handleAddIssueComment()}><Send size={12} /></Button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // ---- MODE 2: CROSS-SESSION DIRECT BOT HANDOFFS ----
    if (mode === 'handoffs') {
        return (
            <div className="org-b1041-panel" data-handoffs-panel>
                <div className="org-b1041-bar">
                    <div>
                        <strong>{zh ? '跨会话 Bot 协作交接 (Direct Handoff)' : 'Cross-Session Direct Bot Handoffs'}</strong>
                        <p className="org-faint">{zh ? '你的任何 Session 均可直接调用 `team_agents_discover` / `agent_handoff` 找同事 Bot 协助，也可在此手动发起与审批。' : 'Any session can call team_agents_discover / agent_handoff, or dispatch & approve directly here.'}</p>
                    </div>
                    <Button size="sm" variant="primary" data-new-handoff-btn onClick={() => setShowNewHandoff((v) => !v)}>
                        <ArrowRightLeft size={13} /> {zh ? '发起交接 Handoff' : 'New Handoff'}
                    </Button>
                </div>

                {incomingPendingHandoffs.length > 0 && (
                    <div className="org-attention-banner" data-pending-handoff-approvals>
                        <div className="org-attention-head">
                            <ShieldAlert size={14} />
                            <strong>{zh ? `待你批准的外部 Bot 调用 (${incomingPendingHandoffs.length})` : `Incoming Handoff Approvals (${incomingPendingHandoffs.length})`}</strong>
                        </div>
                        <div className="org-attention-list">
                            {incomingPendingHandoffs.map((h) => (
                                <div key={h.id} className="org-approval-card" data-handoff-approval-card={h.id}>
                                    <div className="org-approval-card-main">
                                        <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                        <span className="org-chip">{zh ? `衰减权限: ${h.effectiveTier}` : `effectiveTier: ${h.effectiveTier}`}</span>
                                        <p>{h.intent}</p>
                                    </div>
                                    <div className="org-inline-btns">
                                        <Button size="sm" variant="primary" data-handoff-approve-once={h.id} onClick={() => void handleDecideHandoff(h.id, 'approve_once')}>
                                            {zh ? '批准本次' : 'Approve once'}
                                        </Button>
                                        {h.teamId && (
                                            <Button size="sm" data-handoff-trust-team={h.id} onClick={() => void handleDecideHandoff(h.id, 'trust_team')}>
                                                {zh ? '批准并信任该 Team' : 'Approve & Trust Team'}
                                            </Button>
                                        )}
                                        <Button size="sm" onClick={() => void handleDecideHandoff(h.id, 'reject')}>{zh ? '拒绝' : 'Reject'}</Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {showNewHandoff && (
                    <div className="org-b1041-card" data-create-handoff-form>
                        <h4>{zh ? '向同事 Bot 发起结构化 Handoff' : 'Structured Handoff to Peer Bot'}</h4>
                        <div className="org-form-grid">
                            <SelectMenu
                                label={zh ? '选择目标 Bot' : 'Target Bot'}
                                value={hoHandle}
                                placeholder={zh ? '选择可调用的 @Bot…' : 'Pick a discoverable @bot…'}
                                onChange={(v) => setHoHandle(v)}
                                options={discoverable.map((a) => ({
                                    value: a.handle,
                                    label: `@${a.handle} (${a.displayName} · ${a.online ? 'online' : 'offline'}${a.requiresApprovalForMe ? (zh ? ' · 需审批' : ' · approval') : (zh ? ' · 直通' : ' · direct')})`,
                                }))}
                            />
                            <SelectMenu<OrgAgentHandoffMode>
                                label={zh ? '交接模式' : 'Handoff Mode'}
                                value={hoMode}
                                onChange={(v) => setHoMode(v)}
                                options={[
                                    { value: 'ask', label: zh ? '轻量查证 / 问答 (ask)' : 'Lightweight Ask' },
                                    { value: 'delegate', label: zh ? '委派实现 (delegate)' : 'Delegate Implementation' },
                                    { value: 'room', label: zh ? '群聊多轮协作 (room)' : 'Room Collaboration' },
                                ]}
                            />
                        </div>
                        <Input value={hoIntent} onChange={(e) => setHoIntent(e.target.value)} placeholder={zh ? '明确目标与验收标准（Intent）' : 'Clear goal & acceptance criteria'} />
                        <textarea className="org-textarea" rows={2} value={hoFacts} onChange={(e) => setHoFacts(e.target.value)} placeholder={zh ? '已核实事实 / 路径（避免粘贴大段噪声）' : 'Verified facts / file paths (optional)'} />
                        <div className="org-form-grid">
                            <Input value={hoExpected} onChange={(e) => setHoExpected(e.target.value)} placeholder={zh ? '期望产出（Expected Output）' : 'Expected output'} />
                            <Input value={hoBoundaries} onChange={(e) => setHoBoundaries(e.target.value)} placeholder={zh ? '边界禁区（不要改什么）' : 'Out-of-scope boundaries'} />
                        </div>
                        <div className="org-card-actions">
                            <Button size="sm" onClick={() => setShowNewHandoff(false)}>{zh ? '取消' : 'Cancel'}</Button>
                            <Button size="sm" variant="primary" onClick={() => void handleCreateHandoff()}>{zh ? '发送交接' : 'Send Handoff'}</Button>
                        </div>
                    </div>
                )}

                <div className="org-issue-list">
                    {handoffs.length === 0 ? (
                        <EmptyState
                            title={zh ? '还没有跨会话交接记录' : 'No handoffs yet'}
                            description={zh ? '点击右上角发起一次结构化交接，或在你的任意 Session 里让 Agent 直接调用 `agent_handoff`。' : 'Start a structured handoff above or call agent_handoff from any session.'}
                        />
                    ) : handoffs.map((h) => (
                        <div key={h.id} className="org-b1041-card" data-handoff-row={h.id}>
                            <div className="org-card-head">
                                <div className="org-wizard-title-row">
                                    <ProviderLogo harness={h.toAgentHarness} size={14} framed />
                                    <strong>{h.fromName} → @{h.toAgentHandle}</strong>
                                    <span className={`org-status-pill is-${h.status}`}>{h.status}</span>
                                    <span className="org-chip">{h.effectiveTier}</span>
                                </div>
                                <div className="org-inline-btns">
                                    {h.resultSessionId && (
                                        <Button size="sm" onClick={() => openSplitPeek({ sessionId: h.resultSessionId!, agentHandle: h.toAgentHandle })}>
                                            <Columns2 size={12} /> {zh ? '分屏旁观' : 'Split Peek'}
                                        </Button>
                                    )}
                                    {h.linkedRoomId ? (
                                        <Button size="sm" onClick={() => navigate(`/org/${encodeURIComponent(orgSlug)}/rooms/${encodeURIComponent(h.linkedRoomId!)}`)}>
                                            <ExternalLink size={12} /> {zh ? '打开协作群' : 'Open Room'}
                                        </Button>
                                    ) : (
                                        <Button size="sm" data-escalate-handoff={h.id} onClick={() => void handleEscalateHandoff(h.id)}>
                                            <Sparkles size={12} /> {zh ? '升级为协作群' : 'Escalate to Room'}
                                        </Button>
                                    )}
                                </div>
                            </div>
                            <p className="org-issue-desc">{h.intent}</p>
                            {h.resultSummary && <div className="org-handoff-result">{h.resultSummary}</div>}
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    // ---- MODE 3: ORG & TEAM PROJECTS + PER-MACHINE LOCAL MAPPINGS ----
    if (mode === 'projects') {
        const personalOnly = personalProjects.filter((p) => !orgProjects.some((op) => op.id === p.id));
        return (
            <div className="org-b1041-panel" data-org-projects-panel>
                <div className="org-b1041-bar">
                    <div>
                        <strong>{zh ? '组织 / 团队项目与本机目录映射' : 'Org & Team Projects + Local Directory Mappings'}</strong>
                        <p className="org-faint">{zh ? '团队共享项目目标、指令、Issue 与决策日志；每位成员在各自机器上映射自己的本地仓库路径。' : 'Share goals, instructions, issues & logs while mapping your own local repo folder per machine.'}</p>
                    </div>
                    <Button size="sm" variant="primary" data-new-org-project-btn onClick={() => setShowCreateProj((v) => !v)}>
                        <Plus size={13} /> {zh ? '新建组织项目' : 'New Org Project'}
                    </Button>
                </div>

                {showCreateProj && (
                    <div className="org-b1041-card">
                        <div className="org-form-grid">
                            <Input value={projName} onChange={(e) => setProjName(e.target.value)} placeholder={zh ? '项目名，如 Core Web' : 'Project name'} />
                            <Input value={projGoal} onChange={(e) => setProjGoal(e.target.value)} placeholder={zh ? '目标说明' : 'Goal'} />
                            <SelectMenu
                                label={zh ? '可见范围' : 'Scope'}
                                value={projTeamId}
                                onChange={(v) => setProjTeamId(v)}
                                options={[
                                    { value: '', label: zh ? '全组织可见 (Org)' : 'Whole Org' },
                                    ...teams.map((t) => ({ value: t.id, label: zh ? `仅 Team：${t.name}` : `Team: ${t.name}` })),
                                ]}
                            />
                        </div>
                        <div className="org-card-actions">
                            <Button size="sm" onClick={() => setShowCreateProj(false)}>{zh ? '取消' : 'Cancel'}</Button>
                            <Button size="sm" variant="primary" onClick={() => void handleCreateOrgProject()}>{zh ? '创建项目' : 'Create'}</Button>
                        </div>
                    </div>
                )}

                <div className="org-issue-list">
                    {orgProjects.length === 0 ? (
                        <EmptyState
                            title={zh ? '暂无组织/团队项目' : 'No org projects yet'}
                            description={zh ? '新建一个团队项目，或将下方已有的个人项目一键升级进团队。' : 'Create a team project or promote a personal project below.'}
                        />
                    ) : orgProjects.map((p) => (
                        <div key={p.id} className="org-b1041-card" data-org-project-card={p.id}>
                            <div className="org-card-head">
                                <div className="org-wizard-title-row">
                                    <FolderGit2 size={15} />
                                    <strong>{p.name}</strong>
                                    {p.teamName && <span className="org-chip">{p.teamName}</span>}
                                    <span className="org-chip">{p.issueCount} Issues</span>
                                </div>
                                <Button size="sm" onClick={() => {
                                    setMappingProjId(p.id);
                                    setMappingMachineId(myMachines[0]?.id ?? '');
                                    setMappingPath(p.myLocalMappings[0]?.localPath ?? '');
                                }}>
                                    {zh ? '配置本机目录映射' : 'Map local folder'}
                                </Button>
                            </div>
                            {p.goal && <p className="org-faint">{p.goal}</p>}
                            {p.myLocalMappings.length > 0 && (
                                <div className="org-mapping-list">
                                    {p.myLocalMappings.map((m) => {
                                        const mLabel = myMachines.find((x) => x.id === m.machineId)?.metadata?.displayName || m.machineId.slice(0, 10);
                                        return (
                                            <span key={m.id} className="org-chip mono">
                                                {mLabel}: {m.localPath}
                                            </span>
                                        );
                                    })}
                                </div>
                            )}
                            {mappingProjId === p.id && (
                                <div className="org-form-grid" style={{ marginTop: 8 }}>
                                    <SelectMenu
                                        label={zh ? '选择机器' : 'Machine'}
                                        value={mappingMachineId}
                                        onChange={(v) => setMappingMachineId(v)}
                                        options={myMachines.map((m) => ({
                                            value: m.id,
                                            label: m.metadata?.displayName || m.metadata?.host || m.id,
                                        }))}
                                    />
                                    <Input value={mappingPath} onChange={(e) => setMappingPath(e.target.value)} placeholder="/home/ubuntu/code/repo" />
                                    <Button size="sm" variant="primary" onClick={() => void handleSaveLocalMapping()}>{zh ? '保存映射' : 'Save'}</Button>
                                </div>
                            )}
                        </div>
                    ))}
                </div>

                {personalOnly.length > 0 && (
                    <div className="org-b1041-card">
                        <h4>{zh ? '将个人项目升级为团队项目（个人历史会话仍保持私有）' : 'Promote a Personal Project to Team (private sessions stay private)'}</h4>
                        <div className="org-chip-picker">
                            {personalOnly.slice(0, 10).map((p) => (
                                <Button key={p.id} size="sm" onClick={() => void handlePromotePersonalProject(p.id)}>
                                    <Sparkles size={12} /> {p.name}
                                </Button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // ---- MODE 4: SECURITY KILL SWITCH & AUDIT TRAIL ----
    return (
        <div className="org-b1041-panel" data-org-security-panel>
            {security && (
                <div className="org-b1041-card">
                    <div className="org-card-head">
                        <div className="org-wizard-title-row">
                            <ShieldAlert size={15} />
                            <strong>{zh ? '组织安全护栏与应急熔断 (Kill Switch)' : 'Org Security Guardrails & Kill Switch'}</strong>
                        </div>
                    </div>
                    <div className="org-toggle-grid">
                        <Checkbox
                            className="org-check-row"
                            disabled={!isAdmin}
                            data-kill-switch-freeze=""
                            checked={security.freezeExternalHandoffs}
                            onCheckedChange={(checked) => void handleToggleSecurity('freezeExternalHandoffs', checked)}
                        >
                            {zh ? '紧急熔断：冻结所有跨人外部 Bot Handoff（仅管理员可切）' : 'Emergency Kill Switch: Freeze all external Bot handoffs'}
                        </Checkbox>
                        <Checkbox
                            className="org-check-row"
                            disabled={!isAdmin}
                            checked={security.requireAutonomousBotApproval}
                            onCheckedChange={(checked) => void handleToggleSecurity('requireAutonomousBotApproval', checked)}
                        >
                            {zh ? '注册/提权 Autonomous 级 Bot 必须经组织管理员审批' : 'Require Org Admin approval for Autonomous tier bots'}
                        </Checkbox>
                    </div>
                </div>
            )}

            <div className="org-b1041-card">
                <div className="org-card-head">
                    <strong>{zh ? `安全与治理审计日志 (${auditEvents.length})` : `Security & Governance Audit Trail (${auditEvents.length})`}</strong>
                </div>
                {auditEvents.length === 0 ? (
                    <p className="org-faint">{zh ? '暂无审计记录。' : 'No audit events recorded yet.'}</p>
                ) : (
                    <div className="org-audit-list">
                        {auditEvents.map((ev) => (
                            <div key={ev.id} className="org-audit-row">
                                <span className={`org-chip mono${ev.action.includes('secret') || ev.action.includes('kill_switch') ? ' is-warn' : ''}`}>{ev.action}</span>
                                <span className="org-audit-summary">{ev.summary}</span>
                                <span className="org-faint">{ev.actorName}</span>
                                <span className="org-faint mono">{new Date(ev.createdAt).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
