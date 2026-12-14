import { ROLE_WORKER_VERSION, orgReadOnlyMode } from '@slopus/happy-wire';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Lock, Shield, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type {
    ContextDocSummaryView,
    MountedContextRef,
    OrgAgentAcceptMode,
    OrgAgentCallerScope,
    OrgAgentCreate,
    OrgAgentHarness,
    OrgAgentOfflinePolicy,
    OrgAgentPermissionTier,
    OrgAgentUpdate,
    OrgAgentView,
    OrgAgentWorktreePolicy,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { botSaveResult, defaultIssueTeam } from './orgWorkflow';
import { apiOrgs } from '@/sync/apiOrgs';
import { Button, Checkbox, Input, toast } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';

const HARNESS_OPTIONS: ReadonlyArray<{ id: OrgAgentHarness; label: string; descZh: string; descEn: string }> = [
    { id: 'claude', label: 'Claude Code', descZh: '深度推理与代码工程', descEn: 'Deep coding & reasoning' },
    { id: 'codex', label: 'Codex', descZh: 'OpenAI 自动化工程', descEn: 'OpenAI engineering harness' },
    { id: 'gemini', label: 'Gemini CLI', descZh: 'Google 长上下文与检索', descEn: 'Google Gemini CLI' },
    { id: 'dsh', label: 'DeepSeek', descZh: 'DeepSeek 编程助手', descEn: 'DeepSeek Harness' },
    { id: 'agy', label: 'Antigravity', descZh: 'AGY 多工具代理', descEn: 'Antigravity CLI' },
    { id: 'pi', label: 'pi', descZh: '轻量脚本代理', descEn: 'Lightweight agent' },
];

type BotPresetId = 'reviewed_advisor' | 'team_collaborator' | 'readonly_advisor' | 'autonomous_worker' | 'custom';

interface BotPreset {
    id: Exclude<BotPresetId, 'custom'>;
    titleZh: string;
    titleEn: string;
    badgeZh?: string;
    badgeEn?: string;
    descZh: string;
    descEn: string;
    callerScope: OrgAgentCallerScope;
    acceptMode: OrgAgentAcceptMode;
    permissionTier: OrgAgentPermissionTier;
    worktreePolicy: OrgAgentWorktreePolicy;
}

const BOT_PRESETS: readonly BotPreset[] = [
    {
        id: 'reviewed_advisor',
        titleZh: '先批后答',
        titleEn: 'Ask with approval',
        badgeZh: '默认',
        badgeEn: 'Default',
        descZh: '组织成员可提问，默认每次由你批准，只读运行',
        descEn: 'Organization members can ask. You approve each read-only run by default.',
        callerScope: 'org_members',
        acceptMode: 'owner_approve_first',
        permissionTier: 'readonly',
        worktreePolicy: 'auto',
    },
    {
        id: 'team_collaborator',
        titleZh: '团队协作者',
        titleEn: 'Team Collaborator',
        descZh: '同团队可直接发起交接，执行权限由你控制',
        descEn: 'Let teammates request work with your normal permission checks',
        callerScope: 'team_members',
        acceptMode: 'team_auto_cross_approve',
        permissionTier: 'owner_gated',
        worktreePolicy: 'auto',
    },
    {
        id: 'readonly_advisor',
        titleZh: '只读顾问',
        titleEn: 'Read-Only Advisor',
        badgeZh: '免审',
        badgeEn: 'Auto',
        descZh: '全组织可随时提问查日志，只读不改文件，自动接单零打扰',
        descEn: 'Org-wide Q&A and code reading only; never modifies files; auto-accepts',
        callerScope: 'org_members',
        acceptMode: 'auto',
        permissionTier: 'readonly',
        worktreePolicy: 'auto',
    },
    {
        id: 'autonomous_worker',
        titleZh: '全权托管',
        titleEn: 'Autonomous Worker',
        descZh: '同团队任务可自主改代码跑测试，受组织审批策略管控',
        descEn: 'Allow edits and tests without per-tool approval',
        callerScope: 'team_members',
        acceptMode: 'team_auto_cross_approve',
        permissionTier: 'autonomous',
        worktreePolicy: 'auto',
    },
];

function detectPreset(
    callerScope: OrgAgentCallerScope,
    acceptMode: OrgAgentAcceptMode,
    permissionTier: OrgAgentPermissionTier,
    worktreePolicy: OrgAgentWorktreePolicy,
): BotPresetId {
    const matched = BOT_PRESETS.find(
        (p) =>
            p.callerScope === callerScope &&
            p.acceptMode === acceptMode &&
            p.permissionTier === permissionTier &&
            p.worktreePolicy === worktreePolicy,
    );
    return matched ? matched.id : 'custom';
}

interface AgentPolicyWizardModalProps {
    orgId: string;
    zh: boolean;
    editingAgent: OrgAgentView | null;
    teams: readonly OrgTeamSummaryView[];
    myMachines: ReadonlyArray<{ id: string; active?: boolean; metadata?: { displayName?: string; host?: string; cliAvailability?: { dsh?: boolean; roleWorkerVersion?: number } } | null }>;
    onClose: () => void;
    onSaved: () => Promise<void>;
}

/**
 * B-1047: Progressive-disclosure Bot onboarding & policy configurator.
 * Layer 1 (Out-of-the-box): Identity + Harness + Host + 1-click Scenario Preset (ready in 10s).
 * Layer 2 (Collapsible Advanced): Persona/Context mounts, Granular Access/Approval, Guardrails & Kill Switch.
 */
export function AgentPolicyWizardModal({
    orgId,
    zh,
    editingAgent,
    teams,
    myMachines,
    onClose,
    onSaved,
}: AgentPolicyWizardModalProps) {
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [advTab, setAdvTab] = useState<'persona' | 'access' | 'guardrails'>('persona');
    const [saving, setSaving] = useState(false);

    // Core identity
    const [handle, setHandle] = useState(editingAgent?.handle ?? '');
    const [displayName, setDisplayName] = useState(editingAgent?.displayName ?? '');
    const [description, setDescription] = useState(editingAgent?.description ?? '');
    const [harness, setHarness] = useState<OrgAgentHarness>(editingAgent?.harness ?? 'claude');
    const [model, setModel] = useState(editingAgent?.model ?? '');
    const [capabilitiesText, setCapabilitiesText] = useState((editingAgent?.capabilities ?? []).join(', '));
    const [systemInstructions, setSystemInstructions] = useState(editingAgent?.systemInstructions ?? '');
    const [mountedContextSlugs, setMountedContextSlugs] = useState<MountedContextRef[]>(editingAgent?.mountedContextSlugs ?? []);
    const [availableDocs, setAvailableDocs] = useState<ContextDocSummaryView[]>([]);

    // New bots are discoverable without a team. Each outside request needs consent.
    const [callerScope, setCallerScope] = useState<OrgAgentCallerScope>(editingAgent?.callerScope ?? 'org_members');
    const [acceptMode, setAcceptMode] = useState<OrgAgentAcceptMode>(editingAgent?.acceptMode ?? 'owner_approve_first');
    const [permissionTier, setPermissionTier] = useState<OrgAgentPermissionTier>(editingAgent?.permissionTier ?? 'readonly');
    const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>(() => editingAgent?.teamIds ?? [defaultIssueTeam(teams)].filter(Boolean));
    const savedTeams = useRef(new Set(editingAgent?.teamIds ?? []));
    const pendingTeams = useRef(new Set<string>());
    const [teamError, setTeamError] = useState('');
    const teamName = (id: string) => teams.find((team) => team.id === id)?.name ?? id;

    // Host Pool & Guardrails
    const [machineIds, setMachineIds] = useState<string[]>(
        editingAgent?.machineIds ?? (myMachines.find((m) => m.active)?.id ? [myMachines.find((m) => m.active)!.id] : (myMachines[0]?.id ? [myMachines[0].id] : [])),
    );
    const [offlinePolicy, setOfflinePolicy] = useState<OrgAgentOfflinePolicy>(editingAgent?.offlinePolicy ?? 'fallback');
    const [enabled, setEnabled] = useState<boolean>(editingAgent?.enabled ?? true);
    const [directory, setDirectory] = useState(editingAgent?.directory ?? '');
    const [allowedDirsText, setAllowedDirsText] = useState((editingAgent?.allowedDirectories ?? []).join('\n'));
    const [allowedToolsText, setAllowedToolsText] = useState((editingAgent?.allowedTools ?? []).join(', '));
    const [worktreePolicy, setWorktreePolicy] = useState<OrgAgentWorktreePolicy>(editingAgent?.worktreePolicy ?? 'auto');
    const [maxConcurrency, setMaxConcurrency] = useState(editingAgent?.maxConcurrency ?? 2);
    const [paused, setPaused] = useState(Boolean(editingAgent?.paused));

    useEffect(() => {
        let current = true;
        apiOrgs.listContextDocs().then(({ docs }) => {
            if (current) setAvailableDocs(docs.filter(d => d.scope === 'personal'
                || d.scope === 'org' && d.scopeId === orgId || d.scope === 'team' && teams.some(t => t.id === d.scopeId && t.myRole)));
        }).catch(() => { if (current) setAvailableDocs([]); });
        return () => { current = false; };
    }, [orgId, teams]);

    const activePreset = detectPreset(callerScope, acceptMode, permissionTier, worktreePolicy);

    const applyPreset = (p: BotPreset) => {
        setCallerScope(p.callerScope);
        setAcceptMode(p.acceptMode);
        setPermissionTier(p.permissionTier);
        setWorktreePolicy(p.worktreePolicy);
    };

    const isMounted = (d: ContextDocSummaryView) =>
        mountedContextSlugs.some((m) => m.scope === d.scope && m.scopeId === d.scopeId && m.slug === d.slug);

    const toggleMounted = (d: ContextDocSummaryView) => {
        if (d.scope !== 'personal' && d.scope !== 'org' && d.scope !== 'team') return;
        const ref: MountedContextRef = { scope: d.scope, scopeId: d.scopeId, slug: d.slug };
        setMountedContextSlugs((cur) =>
            cur.some((m) => m.scope === ref.scope && m.scopeId === ref.scopeId && m.slug === ref.slug)
                ? cur.filter((m) => !(m.scope === ref.scope && m.scopeId === ref.scopeId && m.slug === ref.slug))
                : [...cur, ref],
        );
    };

    const handleSubmit = async () => {
        if (!orgReadOnlyMode(harness) && permissionTier === 'readonly') {
            toast.error(zh ? '只读提问需要选择 Claude Code 或 Codex。' : 'Choose Claude Code or Codex for read-only questions.');
            return;
        }
        if (!editingAgent && !handle.trim()) {
            toast.error(zh ? '请填写 Agent @handle' : 'Please enter an agent @handle');
            return;
        }
        if (!displayName.trim()) {
            toast.error(zh ? '请填写显示名称' : 'Please enter a display name');
            return;
        }
        if (harness === 'dsh' && !machineIds.every(id => {
            const cli = myMachines.find(machine => machine.id === id)?.metadata?.cliAvailability;
            return cli?.dsh && (cli.roleWorkerVersion ?? 1) >= ROLE_WORKER_VERSION;
        })) {
            toast.error(zh ? '请移除未升级 CLI 或尚未安装 DeepSeek 的机器。' : 'Every selected machine needs an updated CLI and DeepSeek installed.');
            return;
        }
        if (machineIds.length === 0) {
            toast.error(zh ? '请至少选择一台宿主机' : 'Select at least one host machine');
            return;
        }
        setSaving(true);
        setTeamError('');
        try {
            const capabilities = capabilitiesText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
            const allowedDirectories = allowedDirsText.split('\n').map((s) => s.trim()).filter(Boolean);
            const allowedTools = allowedToolsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);

            if (editingAgent) {
                const payload: OrgAgentUpdate = {
                    displayName: displayName.trim(),
                    description: description.trim() || null,
                    harness,
                    model: model.trim() || null,
                    directory: directory.trim() || null,
                    machineIds,
                    offlinePolicy,
                    enabled,
                    permissionTier,
                    systemInstructions,
                    mountedContextSlugs,
                    allowedDirectories,
                    allowedTools,
                    worktreePolicy,
                    callerScope,
                    acceptMode,
                    capabilities,
                    maxConcurrency,
                    paused,
                    policyConfigured: true,
                };
                const { agent } = await apiOrgs.updateAgent(orgId, editingAgent.id, payload);
                const next = new Set(selectedTeamIds);
                const saved = savedTeams.current;
                const changes = [...new Set([...next, ...saved])].filter((id) => next.has(id) !== saved.has(id));
                const results = await Promise.allSettled(changes.map(async (id) => {
                    if (next.has(id)) {
                        const { approvalStatus } = await apiOrgs.addTeamAgent(orgId, id, editingAgent.id);
                        saved.add(id);
                        if (approvalStatus === 'pending') pendingTeams.current.add(id);
                    } else {
                        await apiOrgs.removeTeamAgent(orgId, id, editingAgent.id);
                        saved.delete(id);
                        pendingTeams.current.delete(id);
                    }
                }));
                const failed = changes.filter((_, index) => results[index].status === 'rejected');
                if (failed.length) {
                    const names = failed.map(teamName).join(zh ? '、' : ', ');
                    setTeamError(zh ? `配置已保存，以下团队未更新，请重试：${names}` : `Settings saved. Retry team changes for ${names}.`);
                    await onSaved();
                    return;
                }
                toast.success(botSaveResult(zh, agent, [...pendingTeams.current].map(teamName)));
            } else {
                const payload: OrgAgentCreate = {
                    handle: handle.trim().toLowerCase().replace(/^@+/, ''),
                    displayName: displayName.trim(),
                    description: description.trim() || undefined,
                    harness,
                    model: model.trim() || null,
                    directory: directory.trim() || null,
                    machineIds,
                    offlinePolicy,
                    permissionTier,
                    systemInstructions,
                    mountedContextSlugs,
                    allowedDirectories,
                    allowedTools,
                    worktreePolicy,
                    callerScope,
                    acceptMode,
                    capabilities,
                    maxConcurrency,
                    paused,
                    policyConfigured: true,
                    teamIds: selectedTeamIds,
                };
                const { agent } = await apiOrgs.createAgent(orgId, payload);
                const pending = selectedTeamIds.filter((id) => !agent.teamIds?.includes(id));
                toast.success(botSaveResult(zh, agent, pending.map(teamName)));
            }
            await onSaved();
            onClose();
        } catch (err: any) {
            toast.error(err?.message || (zh ? '保存失败' : 'Failed to save agent'));
        } finally {
            setSaving(false);
        }
    };

    const scopeSummary = callerScope === 'owner_only'
        ? (zh ? '仅自己' : 'Owner only')
        : callerScope === 'team_members'
            ? (zh ? '同团队可调用' : 'Team members')
            : (zh ? '全组织可调用' : 'Whole org');
    const tierSummary = permissionTier === 'readonly'
        ? (zh ? '只读分析' : 'Read-only')
        : permissionTier === 'owner_gated'
            ? (zh ? '敏感操作需审批' : 'Owner-gated')
            : (zh ? '全自动执行' : 'Autonomous');

    return (
        <div className="org-modal-backdrop" role="dialog" aria-modal="true" data-agent-policy-wizard onClick={onClose}>
            <div className="org-modal org-wizard-modal" onClick={(e) => e.stopPropagation()}>
                <div className="org-modal-head">
                    <div className="org-wizard-title-row">
                        <Shield size={16} />
                        <strong>
                            {editingAgent
                                ? (zh ? `配置 @${editingAgent.handle}` : `Configure @${editingAgent.handle}`)
                                : (zh ? '10 秒接入我的组织 Bot' : 'Connect My Org Bot')}
                        </strong>
                    </div>
                    <button type="button" className="org-icon-btn" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><X size={16} /></button>
                </div>

                <div className="org-wizard-body">
                    {/* Layer 1: Out-of-the-box essential setup */}
                    <div className="org-wizard-section">
                        <div className="org-form-grid">
                            {!editingAgent && (
                                <label className="org-field">
                                    <span>@handle</span>
                                    <Input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="infra-bot" autoFocus />
                                </label>
                            )}
                            <label className="org-field">
                                <span>{zh ? '显示名称' : 'Display Name'}</span>
                                <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={zh ? '如：研发助手 Bot' : 'Engineering Bot'} />
                            </label>
                            <label className="org-field">
                                <span>{zh ? '一句话职责（选填）' : 'Role summary (optional)'}</span>
                                <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={zh ? '负责代码评审、排障与问答' : 'Handles code review & troubleshooting'} />
                            </label>
                            <label className="org-field">
                                <span>{zh ? '擅长什么（用逗号分隔，供同事搜索）' : 'Searchable capabilities (comma-separated)'}</span>
                                <Input value={capabilitiesText} onChange={(e) => setCapabilitiesText(e.target.value)} placeholder="k8s, aws, frontend, review" />
                            </label>
                        </div>

                        <div className="org-field">
                            <span>{zh ? '运行引擎（Harness）' : 'Agent Harness'}</span>
                            <div className="org-harness-grid">
                                {HARNESS_OPTIONS.map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        className={`org-harness-card${harness === opt.id ? ' is-selected' : ''}`}
                                        onClick={() => setHarness(opt.id)}
                                    >
                                        <ProviderLogo harness={opt.id} size={18} framed tone="brand" />
                                        <div className="org-harness-card-text">
                                            <strong>{opt.label}</strong>
                                            <span>{zh ? opt.descZh : opt.descEn}</span>
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="org-field">
                            <span>{zh ? '运行宿主机（默认已选在线机器）' : 'Host Machine (online selected by default)'}</span>
                            {myMachines.length === 0 ? (
                                <p className="org-faint">{zh ? '暂无在线机器，请先在目标机器运行 very-happy daemon start。' : 'No machines connected yet.'}</p>
                            ) : (
                                <div className="org-chip-picker">
                                    {myMachines.map((m) => {
                                        const idx = machineIds.indexOf(m.id);
                                        const active = idx >= 0;
                                        const label = m.metadata?.displayName || m.metadata?.host || m.id.slice(0, 10);
                                        return (
                                            <button
                                                key={m.id}
                                                type="button"
                                                className={`org-pick-chip${active ? ' is-selected' : ''}`}
                                                onClick={() => setMachineIds((cur) => cur.includes(m.id) ? cur.filter((x) => x !== m.id) : [...cur, m.id])}
                                            >
                                                <span>{active ? `#${idx + 1} ` : ''}{label}{m.active ? ' ●' : ''}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* One-click Progressive Scenario Presets */}
                        <div className="org-field" data-bot-preset-picker>
                            <span>{zh ? '谁可以调用这个 Bot' : 'Who can call this Bot'}</span>
                            <div className="org-policy-cards">
                                {BOT_PRESETS.map((p) => {
                                    const selected = activePreset === p.id;
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            data-bot-preset={p.id}
                                            aria-pressed={selected}
                                            className={`org-policy-card${selected ? ' is-selected' : ''}`}
                                            onClick={() => applyPreset(p)}
                                        >
                                            <div className="org-preset-card-head">
                                                <strong>{zh ? p.titleZh : p.titleEn}</strong>
                                                {(zh ? p.badgeZh : p.badgeEn) && (
                                                    <span className="org-badge org-badge--subtle">{zh ? p.badgeZh : p.badgeEn}</span>
                                                )}
                                                {selected && <Check size={13} style={{ marginLeft: 'auto' }} />}
                                            </div>
                                            <span>{zh ? p.descZh : p.descEn}</span>
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="org-preset-summary-bar">
                                <Lock size={12} />
                                <span>
                                    {zh
                                        ? `当前配置 · ${scopeSummary} · ${tierSummary} · ${worktreePolicy === 'auto' ? '按已配置目录执行' : '直接工作区'} · ${acceptMode === 'owner_approve_first' ? '需主人批准' : '按策略接单'}`
                                        : `Configured · ${scopeSummary} · ${tierSummary} · ${worktreePolicy === 'auto' ? 'Use configured directory' : 'Direct workspace'} · ${acceptMode === 'owner_approve_first' ? 'Owner approval' : 'Policy-based intake'}`}
                                </span>
                            </div>
                        </div>

                        {teams.length > 0 && (
                            <div className="org-field">
                                <span>{zh ? '加入团队' : 'Join teams'}</span>
                                <div className="org-chip-picker">
                                    {teams.map((t) => {
                                        const active = selectedTeamIds.includes(t.id);
                                        return (
                                            <button
                                                key={t.id}
                                                type="button"
                                                aria-pressed={active}
                                                className={`org-pick-chip${active ? ' is-selected' : ''}`}
                                                onClick={() => setSelectedTeamIds((cur) => cur.includes(t.id) ? cur.filter((x) => x !== t.id) : [...cur, t.id])}
                                            >
                                                <span>{t.name} ({t.keyPrefix})</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Layer 2: Collapsible Progressive Advanced Disclosure */}
                        <div className="org-progressive-block" data-bot-advanced-section>
                            <button
                                type="button"
                                className="org-progressive-toggle"
                                data-bot-advanced-toggle
                                aria-expanded={showAdvanced}
                                onClick={() => setShowAdvanced((v) => !v)}
                            >
                                {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                <SlidersHorizontal size={13} />
                                <span>
                                    {zh
                                        ? '高级配置（人设指令、上下文挂载、细粒度审批、目录/工具白名单、熔断）'
                                        : 'Advanced settings (persona, context mounts, granular access, directory/tool allowlists)'}
                                </span>
                                {activePreset === 'custom' && (
                                    <span className="org-badge org-badge--subtle" style={{ marginLeft: 'auto' }}>
                                        {zh ? '已自定义' : 'Custom'}
                                    </span>
                                )}
                            </button>

                            {showAdvanced && (
                                <div className="org-progressive-body">
                                    <div className="org-wizard-steps" role="tablist">
                                        {([
                                            ['persona', zh ? '人设与上下文' : 'Persona & Context'],
                                            ['access', zh ? '访问与审批' : 'Access & Approval'],
                                            ['guardrails', zh ? '目录与护栏' : 'Guardrails & Host'],
                                        ] as const).map(([id, label]) => (
                                            <button
                                                key={id}
                                                type="button"
                                                role="tab"
                                                aria-selected={advTab === id}
                                                className={`org-wizard-step${advTab === id ? ' is-active' : ''}`}
                                                onClick={() => setAdvTab(id)}
                                            >
                                                <span>{label}</span>
                                            </button>
                                        ))}
                                    </div>

                                    {advTab === 'persona' && (
                                        <div className="org-wizard-section">
                                            <div className="org-form-grid">
                                                <label className="org-field">
                                                    <span>{zh ? '指定模型（留空跟随默认）' : 'Model override (optional)'}</span>
                                                    <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="claude-opus-5-5 / gpt-5.6-sol" />
                                                </label>
                                            </div>
                                            <label className="org-field">
                                                <span>{zh ? 'Bot 专属指令（Markdown，每轮自动注入）' : 'Bot Persona & System Instructions (Markdown)'}</span>
                                                <textarea
                                                    className="org-textarea"
                                                    rows={3}
                                                    value={systemInstructions}
                                                    onChange={(e) => setSystemInstructions(e.target.value)}
                                                    placeholder={zh ? '例：你是后端与基础设施专家。回答先给结论与命令；严禁在未经确认的情况下修改生产库。' : 'e.g. You are an SRE specialist. Always verify logs first...'}
                                                />
                                            </label>
                                            <div className="org-field">
                                                <span className="org-privacy-label">
                                                    <Lock size={12} />
                                                    {zh ? '额外提供给 Bot 的文档，个人文档默认不选' : 'Additional documents for delegated runs. Personal documents are opt-in.'}
                                                </span>
                                                <p className="org-faint">{zh
                                                    ? '受托时会加载当前组织和适用团队的索引。勾选的个人文档也可用于回答同事，请勿选择私密资料。'
                                                    : 'The current organization and applicable team indexes are loaded automatically. Selected personal documents can inform replies to colleagues.'}</p>
                                                {availableDocs.length === 0 ? (
                                                    <p className="org-faint">{zh ? '暂无可选上下文文档，可稍后在「上下文」页新建。' : 'No context documents yet.'}</p>
                                                ) : (
                                                    <div className="org-chip-picker">
                                                        {availableDocs.map((d) => {
                                                            const active = isMounted(d);
                                                            return (
                                                                <button
                                                                    key={`${d.scope}:${d.scopeId}:${d.slug}`}
                                                                    type="button"
                                                                    className={`org-pick-chip${active ? ' is-selected' : ''}`}
                                                                    aria-pressed={active}
                                                                    disabled={!active && (mountedContextSlugs.length >= 12 || (d.scope === 'team' && !selectedTeamIds.includes(d.scopeId)))}
                                                                    onClick={() => toggleMounted(d)}
                                                                >
                                                                    <span>[{d.scope === 'team' ? teamName(d.scopeId) : d.scope}] {d.title || d.slug}</span>
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {advTab === 'access' && (
                                        <div className="org-wizard-section">
                                            <div className="org-field">
                                                <span>{zh ? '谁可以呼叫 / Handoff 给这个 Bot？' : 'Who can call or hand off to this Bot?'}</span>
                                                <div className="org-policy-cards">
                                                    {([
                                                        ['owner_only', zh ? '仅自己' : 'Owner only', zh ? '外部同事与跨会话均不可呼叫' : 'Blocks all external calls'],
                                                        ['team_members', zh ? '同 Team 成员' : 'Same Team', zh ? '仅加入了同一 Team 的同事可呼叫' : 'Members sharing a Team'],
                                                        ['org_members', zh ? '全组织成员' : 'Whole Org', zh ? '组织内所有活跃成员可发现与呼叫' : 'Any active org member'],
                                                    ] as const).map(([val, title, desc]) => (
                                                        <button
                                                            key={val}
                                                            type="button"
                                                            className={`org-policy-card${callerScope === val ? ' is-selected' : ''}`}
                                                            onClick={() => setCallerScope(val)}
                                                        >
                                                            <strong>{title}</strong>
                                                            <span>{desc}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>

                                            <div className="org-field">
                                                <span>{zh ? '同事跨会话 Handoff 接单策略' : 'Intake approval mode'}</span>
                                                <div className="org-policy-cards">
                                                    {([
                                                        ['owner_approve_first', zh ? '每次先问我' : 'Approve first', zh ? '收到请求先弹审批卡' : 'Shows approval card every time'],
                                                        ['team_auto_cross_approve', zh ? '同 Team 直通，跨 Team 审批' : 'Auto in Team, approve cross-team', zh ? '本组直接接单，跨组需点头' : 'Same team runs directly'],
                                                        ['auto', zh ? '允许范围内自动接单' : 'Auto-accept', zh ? '适合只读顾问型 Bot' : 'Best for read-only advisors'],
                                                    ] as const).map(([val, title, desc]) => (
                                                        <button
                                                            key={val}
                                                            type="button"
                                                            className={`org-policy-card${acceptMode === val ? ' is-selected' : ''}`}
                                                            onClick={() => setAcceptMode(val)}
                                                        >
                                                            <strong>{title}</strong>
                                                            <span>{desc}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>

                                            <div className="org-field">
                                                <span>{zh ? '执行权限档位' : 'Execution permission tier'}</span>
                                                <div className="org-policy-cards">
                                                    {([
                                                        ['readonly', zh ? '只读分析 (Plan)' : 'Read-only', zh ? '仅查代码/日志/给建议' : 'Inspect & advise only'],
                                                        ['owner_gated', zh ? '主人审批高危动作' : 'Owner-gated', zh ? '写文件/命令需主人实时确认' : 'Writes ask owner'],
                                                        ['autonomous', zh ? '全自动执行' : 'Autonomous', zh ? '允许目录与 Worktree 内自主执行' : 'Autonomous inside allowlist'],
                                                    ] as const).map(([val, title, desc]) => (
                                                        <button
                                                            key={val}
                                                            type="button"
                                                            className={`org-policy-card${permissionTier === val ? ' is-selected' : ''}`}
                                                            onClick={() => setPermissionTier(val)}
                                                        >
                                                            <strong>{title}</strong>
                                                            <span>{desc}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>


                                        </div>
                                    )}

                                    {advTab === 'guardrails' && (
                                        <div className="org-wizard-section">
                                            <div className="org-field">
                                                <span>{zh ? '离线策略' : 'Offline Policy'}</span>
                                                <div className="vh-segmented">
                                                    <button
                                                        type="button"
                                                        className={`vh-seg-btn${offlinePolicy === 'fallback' ? ' is-active' : ''}`}
                                                        onClick={() => setOfflinePolicy('fallback')}
                                                    >
                                                        {zh ? '故障转移到在线机器' : 'Fallback to next online machine'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={`vh-seg-btn${offlinePolicy === 'queue' ? ' is-active' : ''}`}
                                                        onClick={() => setOfflinePolicy('queue')}
                                                    >
                                                        {zh ? '主机器离线时排队等待' : 'Queue until primary reconnects'}
                                                    </button>
                                                </div>
                                            </div>

                                            <div className="org-form-grid">
                                                <label className="org-field">
                                                    <span>{zh ? '默认工作目录' : 'Default Working Directory'}</span>
                                                    <Input value={directory} onChange={(e) => setDirectory(e.target.value)} placeholder="/home/ubuntu/code/app" />
                                                </label>
                                                <label className="org-field">
                                                    <span>{zh ? '最大并发派单数' : 'Max Concurrency'}</span>
                                                    <Input type="number" min={1} max={10} value={String(maxConcurrency)} onChange={(e) => setMaxConcurrency(Math.max(1, Math.min(10, Number(e.target.value) || 2)))} />
                                                </label>
                                            </div>

                                            <label className="org-field">
                                                <span>{zh ? '目录白名单（每行一个绝对路径，受托越界自动拒绝）' : 'Allowed Directory Prefixes (one per line)'}</span>
                                                <textarea
                                                    className="org-textarea mono"
                                                    rows={2}
                                                    value={allowedDirsText}
                                                    onChange={(e) => setAllowedDirsText(e.target.value)}
                                                    placeholder={'/home/ubuntu/code/my-repo\n/srv/infra'}
                                                />
                                            </label>

                                            <label className="org-field">
                                                <span>{zh ? '工具白名单（逗号分隔，留空使用安全默认集）' : 'Delegated Tool Allowlist (comma-separated)'}</span>
                                                <Input value={allowedToolsText} onChange={(e) => setAllowedToolsText(e.target.value)} placeholder="context_list, context_read, org_room_post, org_room_status" />
                                            </label>

                                            <div className="org-toggle-row">
                                                <Checkbox
                                                    className="org-check-row"
                                                    checked={worktreePolicy === 'auto'}
                                                    onCheckedChange={(checked) => setWorktreePolicy(checked ? 'auto' : 'disabled')}
                                                >
                                                    {zh ? '偏好独立 Git 工作区（当前任务仍使用已配置目录）' : 'Prefer an isolated worktree. Current tasks still use the configured directory.'}
                                                </Checkbox>
                                                {editingAgent && (
                                                    <Checkbox
                                                        className="org-check-row"
                                                        checked={enabled}
                                                        onCheckedChange={(checked) => setEnabled(checked)}
                                                    >
                                                        {zh ? '启用该 Bot（关闭后不再响应群聊与交接）' : 'Enable this Bot'}
                                                    </Checkbox>
                                                )}
                                                <Checkbox
                                                    className="org-check-row"
                                                    checked={paused}
                                                    onCheckedChange={(checked) => setPaused(checked)}
                                                >
                                                    {zh ? '紧急熔断：暂停该 Bot 接收外部派单（Kill Switch）' : 'Kill Switch: Pause all external intake'}
                                                </Checkbox>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {teamError && <div role="alert" className="org-wizard-team-error">{teamError}</div>}
                <div className="org-modal-foot">
                    <Button onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
                    <div className="org-modal-foot-right">
                        <Button variant="primary" loading={saving} data-bot-wizard-submit onClick={() => void handleSubmit()}>
                            <Sparkles size={14} /> {editingAgent ? (zh ? '保存配置' : 'Save') : (zh ? '创建 Bot' : 'Create Bot')}
                        </Button>
                    </div>
                </div>
            </div>
        </div>
    );
}
