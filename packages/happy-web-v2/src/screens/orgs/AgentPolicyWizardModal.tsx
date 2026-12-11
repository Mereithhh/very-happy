import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Lock, Shield, Sparkles, X } from 'lucide-react';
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
import { apiOrgs } from '@/sync/apiOrgs';
import { Button, Checkbox, Input, toast } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';

const HARNESS_OPTIONS: ReadonlyArray<{ id: OrgAgentHarness; label: string; descZh: string; descEn: string }> = [
    { id: 'claude', label: 'Claude Code', descZh: '深度推理与代码工程', descEn: 'Deep coding & reasoning' },
    { id: 'codex', label: 'Codex', descZh: 'OpenAI 自动化工程', descEn: 'OpenAI engineering harness' },
    { id: 'gemini', label: 'Gemini CLI', descZh: 'Google 长上下文与检索', descEn: 'Google Gemini CLI' },
    { id: 'agy', label: 'Antigravity', descZh: 'AGY 多工具代理', descEn: 'Antigravity CLI' },
    { id: 'pi', label: 'pi', descZh: '轻量脚本代理', descEn: 'Lightweight agent' },
];

interface AgentPolicyWizardModalProps {
    orgId: string;
    zh: boolean;
    editingAgent: OrgAgentView | null;
    teams: readonly OrgTeamSummaryView[];
    myMachines: ReadonlyArray<{ id: string; active?: boolean; metadata?: { displayName?: string; host?: string } | null }>;
    onClose: () => void;
    onSaved: () => Promise<void>;
}

/**
 * B-1041: 3-Step First-Time Bot Policy & Persona Onboarding Wizard (+ full editor).
 * Step 1: Persona, Harness Logo & Privacy-Isolated Mounted Context Docs
 * Step 2: Caller Scope & Handoff Approval Policy (All policies supported!)
 * Step 3: Workspace Guardrails (Allowed Directories, Git Worktree, Tool Allowlist, Kill Switch)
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
    const [step, setStep] = useState<1 | 2 | 3>(1);
    const [saving, setSaving] = useState(false);

    // Step 1: Identity, Persona & Context Mounts
    const [handle, setHandle] = useState(editingAgent?.handle ?? '');
    const [displayName, setDisplayName] = useState(editingAgent?.displayName ?? '');
    const [description, setDescription] = useState(editingAgent?.description ?? '');
    const [harness, setHarness] = useState<OrgAgentHarness>(editingAgent?.harness ?? 'claude');
    const [model, setModel] = useState(editingAgent?.model ?? '');
    const [capabilitiesText, setCapabilitiesText] = useState((editingAgent?.capabilities ?? []).join(', '));
    const [systemInstructions, setSystemInstructions] = useState(editingAgent?.systemInstructions ?? '');
    const [mountedContextSlugs, setMountedContextSlugs] = useState<MountedContextRef[]>(editingAgent?.mountedContextSlugs ?? []);
    const [availableDocs, setAvailableDocs] = useState<ContextDocSummaryView[]>([]);

    // Step 2: Access & Approval Policy
    const [callerScope, setCallerScope] = useState<OrgAgentCallerScope>(editingAgent?.callerScope ?? 'team_members');
    const [acceptMode, setAcceptMode] = useState<OrgAgentAcceptMode>(editingAgent?.acceptMode ?? 'owner_approve_first');
    const [permissionTier, setPermissionTier] = useState<OrgAgentPermissionTier>(editingAgent?.permissionTier ?? 'owner_gated');
    const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>(editingAgent?.teamIds ?? (teams[0] ? [teams[0].id] : []));

    // Step 3: Host Pool & Guardrails
    const [machineIds, setMachineIds] = useState<string[]>(
        editingAgent?.machineIds ?? (myMachines.find((m) => m.active)?.id ? [myMachines.find((m) => m.active)!.id] : []),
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
        apiOrgs.listContextDocs().then((res) => setAvailableDocs(res.docs)).catch(() => {});
    }, []);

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
        if (!editingAgent && !handle.trim()) {
            toast.error(zh ? '请填写 Agent @handle' : 'Please enter an agent @handle');
            setStep(1);
            return;
        }
        if (!displayName.trim()) {
            toast.error(zh ? '请填写显示名称' : 'Please enter a display name');
            setStep(1);
            return;
        }
        if (machineIds.length === 0) {
            toast.error(zh ? '请至少绑定一台宿主机' : 'Select at least one host machine');
            setStep(3);
            return;
        }
        setSaving(true);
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
                await apiOrgs.updateAgent(orgId, editingAgent.id, payload);
                // Sync team assignments when edited
                const prevTeams = new Set(editingAgent.teamIds ?? []);
                const nextTeams = new Set(selectedTeamIds);
                const toAdd = [...nextTeams].filter((tid) => !prevTeams.has(tid));
                const toRemove = [...prevTeams].filter((tid) => !nextTeams.has(tid));
                await Promise.all([
                    ...toAdd.map((tid) => apiOrgs.addTeamAgent(orgId, tid, editingAgent.id).catch(() => {})),
                    ...toRemove.map((tid) => apiOrgs.removeTeamAgent(orgId, tid, editingAgent.id).catch(() => {})),
                ]);
                toast.success(zh ? `已保存 @${editingAgent.handle} 的人设与安全策略` : `Saved persona & security policy for @${editingAgent.handle}`);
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
                toast.success(zh ? `已注册 @${agent.handle} 并应用安全向导策略` : `Registered @${agent.handle} with policy`);
            }
            await onSaved();
            onClose();
        } catch (err: any) {
            toast.error(err?.message || (zh ? '保存失败' : 'Failed to save agent'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="org-modal-backdrop" role="dialog" aria-modal="true" data-agent-policy-wizard onClick={onClose}>
            <div className="org-modal org-wizard-modal" onClick={(e) => e.stopPropagation()}>
                <div className="org-modal-head">
                    <div className="org-wizard-title-row">
                        <Shield size={16} />
                        <strong>
                            {editingAgent
                                ? (zh ? `配置 @${editingAgent.handle} 人设与安全策略` : `Configure @${editingAgent.handle} Persona & Policy`)
                                : (zh ? '新 Bot 接入与安全策略向导' : 'New Bot Onboarding & Policy Wizard')}
                        </strong>
                    </div>
                    <button type="button" className="org-icon-btn" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><X size={16} /></button>
                </div>

                {/* 3-step indicator */}
                <div className="org-wizard-steps" role="tablist">
                    {([
                        [1, zh ? '1. 人设与上下文' : '1. Persona & Context'],
                        [2, zh ? '2. 谁可调用与审批' : '2. Access & Approval'],
                        [3, zh ? '3. 目录与隔离护栏' : '3. Guardrails & Host'],
                    ] as const).map(([n, label]) => (
                        <button
                            key={n}
                            type="button"
                            role="tab"
                            aria-selected={step === n}
                            className={`org-wizard-step${step === n ? ' is-active' : ''}${step > n ? ' is-done' : ''}`}
                            onClick={() => setStep(n)}
                        >
                            {step > n && <Check size={12} />}
                            <span>{label}</span>
                        </button>
                    ))}
                </div>

                <div className="org-wizard-body">
                    {step === 1 && (
                        <div className="org-wizard-section">
                            <div className="org-form-grid">
                                {!editingAgent && (
                                    <label className="org-field">
                                        <span>@handle</span>
                                        <Input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="infra-bot" />
                                    </label>
                                )}
                                <label className="org-field">
                                    <span>{zh ? '显示名称' : 'Display Name'}</span>
                                    <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={zh ? '如：Infra 专家 Bot' : 'Infra SRE Bot'} />
                                </label>
                                <label className="org-field">
                                    <span>{zh ? '擅长标签（用于 Issue 匹配，逗号分隔）' : 'Capabilities (comma-separated)'}</span>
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

                            <div className="org-form-grid">
                                <label className="org-field">
                                    <span>{zh ? '指定模型（留空跟随默认）' : 'Model override (optional)'}</span>
                                    <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="claude-opus-5-5 / gpt-5.6-sol" />
                                </label>
                                <label className="org-field">
                                    <span>{zh ? '对外简介（群成员可见）' : 'Public bio (visible to org)'}</span>
                                    <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={zh ? '负责线上排障与 K8s 变更' : 'Handles cluster diagnostics'} />
                                </label>
                            </div>

                            <label className="org-field">
                                <span>{zh ? 'Bot 专属设定与指令（Markdown，自动注入该 Bot 每轮执行）' : 'Bot Persona & System Instructions (Markdown)'}</span>
                                <textarea
                                    className="org-textarea"
                                    rows={4}
                                    value={systemInstructions}
                                    onChange={(e) => setSystemInstructions(e.target.value)}
                                    placeholder={zh ? '例：你是后端与基础设施专家。回答先给结论与命令；严禁在未经确认的情况下修改生产库或回显任何密钥。' : 'e.g. You are an SRE specialist. Always verify logs before proposing changes...'}
                                />
                            </label>

                            <div className="org-field">
                                <span className="org-privacy-label">
                                    <Lock size={12} />
                                    {zh ? '受托执行上下文白名单（隐私保护：默认绝不注入你的个人 Context，仅勾选以下显式授权文档）' : 'Delegated Context Allowlist (Personal context is stripped by default unless checked below)'}
                                </span>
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
                                                    onClick={() => toggleMounted(d)}
                                                >
                                                    <span>[{d.scope}] {d.slug}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {step === 2 && (
                        <div className="org-wizard-section">
                            <div className="org-field">
                                <span>{zh ? '谁可以呼叫 / Handoff 给这个 Bot？' : 'Who can call or hand off to this Bot?'}</span>
                                <div className="org-policy-cards">
                                    {([
                                        ['owner_only', zh ? '仅自己' : 'Owner only', zh ? '外部同事与跨会话均不可呼叫' : 'Blocks all external colleague calls'],
                                        ['team_members', zh ? '同 Team 成员（推荐）' : 'Same Team (Recommended)', zh ? '仅加入了同一 Team 的同事可呼叫' : 'Only members sharing a Team'],
                                        ['org_members', zh ? '全组织成员' : 'Whole Organization', zh ? '公司内所有活跃成员可发现与呼叫' : 'Any active org member'],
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
                                <span>{zh ? '收到同事跨会话 Handoff 时的接单策略（支持随时调整）' : 'Intake approval mode for colleague Handoffs'}</span>
                                <div className="org-policy-cards">
                                    {([
                                        ['owner_approve_first', zh ? '每次先问我（最安全）' : 'Approve first (Safest)', zh ? '收到请求先给你弹审批卡，可点「批准一次 / 信任该 Team / 拒绝」' : 'Shows approval card with Approve once / Trust team / Reject'],
                                        ['team_auto_cross_approve', zh ? '同 Team 直通，跨 Team 需审批（推荐）' : 'Auto in Team, approve cross-team', zh ? '本组同事直接接单，其他组同事首次需你点头' : 'Same team runs directly; cross-team asks first'],
                                        ['auto', zh ? '允许范围内全自动接单' : 'Auto-accept all allowed callers', zh ? '适合纯只读顾问型 Bot，省去审批摩擦' : 'Best for read-only advisor bots'],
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
                                <span>{zh ? '执行权限档位（跨人调用时自动衰减，永不提权）' : 'Execution permission tier (attenuated on cross-agent chains)'}</span>
                                <div className="org-policy-cards">
                                    {([
                                        ['readonly', zh ? '只读分析（Plan）' : 'Read-only (Plan)', zh ? '仅查代码/日志/给建议，绝不写文件或跑变更命令' : 'Inspect & advise only'],
                                        ['owner_gated', zh ? '主人审批高危动作（推荐）' : 'Owner-gated (Recommended)', zh ? '常规读操作放行，写文件/终端命令需主人实时确认' : 'Writes & shell require owner approval'],
                                        ['autonomous', zh ? '全自动执行' : 'Autonomous', zh ? '在允许目录与 Worktree 内自主改代码跑测试（可受组织审批管控）' : 'Autonomous inside allowed directories & worktrees'],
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

                            {teams.length > 0 && (
                                <div className="org-field">
                                    <span>{zh ? '所属 Team（可随时调整）' : 'Assigned Teams'}</span>
                                    <div className="org-chip-picker">
                                        {teams.map((t) => {
                                            const active = selectedTeamIds.includes(t.id);
                                            return (
                                                <button
                                                    key={t.id}
                                                    type="button"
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
                        </div>
                    )}

                    {step === 3 && (
                        <div className="org-wizard-section">
                            <div className="org-field">
                                <span>{zh ? '绑定运行机器（按优先级）' : 'Host Machine Pool'}</span>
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
                            </div>

                            <div className="org-field">
                                <span>{zh ? '离线策略' : 'Offline Policy'}</span>
                                <div className="vh-segmented">
                                    <button
                                        type="button"
                                        className={`vh-seg-btn${offlinePolicy === 'fallback' ? ' is-active' : ''}`}
                                        onClick={() => setOfflinePolicy('fallback')}
                                    >
                                        {zh ? '故障转移到下一台在线机器 (fallback)' : 'Fallback to next online machine'}
                                    </button>
                                    <button
                                        type="button"
                                        className={`vh-seg-btn${offlinePolicy === 'queue' ? ' is-active' : ''}`}
                                        onClick={() => setOfflinePolicy('queue')}
                                    >
                                        {zh ? '主机器离线时排队等待 (queue)' : 'Queue until primary reconnects'}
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
                                <span>{zh ? '目录白名单（每行一个绝对路径，受托执行越界自动拒绝；留空则允许默认目录）' : 'Allowed Directory Prefixes (one per line; delegated runs outside are blocked)'}</span>
                                <textarea
                                    className="org-textarea mono"
                                    rows={3}
                                    value={allowedDirsText}
                                    onChange={(e) => setAllowedDirsText(e.target.value)}
                                    placeholder={'/home/ubuntu/code/my-repo\n/srv/infra'}
                                />
                            </label>

                            <label className="org-field">
                                <span>{zh ? '工具白名单（逗号分隔，留空使用安全默认集；受托态代码层强拦截）' : 'Delegated Tool Allowlist (comma-separated; empty = safe default)'}</span>
                                <Input value={allowedToolsText} onChange={(e) => setAllowedToolsText(e.target.value)} placeholder="context_list, context_read, org_room_post, org_room_status" />
                            </label>

                            <div className="org-toggle-row">
                                <Checkbox
                                    className="org-check-row"
                                    checked={worktreePolicy === 'auto'}
                                    onCheckedChange={(checked) => setWorktreePolicy(checked ? 'auto' : 'disabled')}
                                >
                                    {zh ? '自动使用独立 Git Worktree 隔离外部派单（不踩主工作区）' : 'Auto-isolate delegated runs in dedicated Git Worktree'}
                                </Checkbox>
                                {editingAgent && (
                                    <Checkbox
                                        className="org-check-row"
                                        checked={enabled}
                                        onCheckedChange={(checked) => setEnabled(checked)}
                                    >
                                        {zh ? '启用该 Bot（关闭后不再响应群聊 @ 提及与交接）' : 'Enable this Bot (disable to stop all mentions & handoffs)'}
                                    </Checkbox>
                                )}
                                <Checkbox
                                    className="org-check-row"
                                    checked={paused}
                                    onCheckedChange={(checked) => setPaused(checked)}
                                >
                                    {zh ? '紧急熔断：暂停该 Bot 接收外部派单（Kill Switch）' : 'Kill Switch: Pause all external intake for this Bot'}
                                </Checkbox>
                            </div>
                        </div>
                    )}
                </div>

                <div className="org-modal-foot">
                    {step > 1 ? (
                        <Button onClick={() => setStep((s) => (s === 3 ? 2 : 1))}>
                            <ChevronLeft size={14} /> {zh ? '上一步' : 'Back'}
                        </Button>
                    ) : (
                        <Button onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
                    )}
                    <div className="org-modal-foot-right">
                        {editingAgent && step < 3 && (
                            <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
                                {zh ? '保存策略' : 'Save Policy'}
                            </Button>
                        )}
                        {step < 3 ? (
                            <Button variant={editingAgent ? 'secondary' : 'primary'} onClick={() => setStep((s) => (s === 1 ? 2 : 3))}>
                                {zh ? '下一步' : 'Next'} <ChevronRight size={14} />
                            </Button>
                        ) : (
                            <Button variant="primary" loading={saving} onClick={() => void handleSubmit()}>
                                <Sparkles size={14} /> {editingAgent ? (zh ? '保存策略' : 'Save Policy') : (zh ? '完成并启用 Bot' : 'Create & Enable Bot')}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
