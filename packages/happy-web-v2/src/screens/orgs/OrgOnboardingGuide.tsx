import { useState } from 'react';
import { ArrowRight, Bot, Check, CheckSquare, Compass, Layers, Lock, MessageSquare, Sparkles, User, X } from 'lucide-react';
import { Button } from '@/ui';

const STORAGE_PREFIX = 'vh.org.onboarding.v1:';

export function isOrgOnboardingDismissed(orgId: string): boolean {
    try {
        return localStorage.getItem(`${STORAGE_PREFIX}${orgId}`) === '1';
    } catch {
        return false;
    }
}

export function markOrgOnboardingDismissed(orgId: string): void {
    try {
        localStorage.setItem(`${STORAGE_PREFIX}${orgId}`, '1');
    } catch {
        // Private browsing or storage quota — ignore gracefully
    }
}

interface OrgOnboardingGuideProps {
    zh: boolean;
    orgId: string;
    orgName: string;
    hasMyBot: boolean;
    hasRooms: boolean;
    hasTeams: boolean;
    firstRoomName?: string | null;
    onClose: (markDismissed: boolean) => void;
    onOpenBotWizard: () => void;
    onOpenRoom: () => void;
    onCreateRoom: () => void;
    onOpenTodos: () => void;
}

/**
 * B-1047: Interactive 4-step Organization Collaboration Onboarding Walkthrough.
 * Explains the Personal vs Org mental model visually and lets new users jump
 * straight into live actions (connect bot, chat in room, try issue/handoff loop).
 */
export function OrgOnboardingGuide({
    zh,
    orgId,
    orgName,
    hasMyBot,
    hasRooms,
    hasTeams,
    firstRoomName,
    onClose,
    onOpenBotWizard,
    onOpenRoom,
    onCreateRoom,
    onOpenTodos,
}: OrgOnboardingGuideProps) {
    const [step, setStep] = useState<0 | 1 | 2 | 3>(0);

    const steps = [
        {
            id: 0 as const,
            label: zh ? '1. 看懂产品结构' : '1. How it works',
            done: true,
        },
        {
            id: 1 as const,
            label: zh ? '2. 接入我的 Bot' : '2. Connect Bot',
            done: hasMyBot,
        },
        {
            id: 2 as const,
            label: zh ? '3. 群聊与主动协作' : '3. Group Chat',
            done: hasRooms,
        },
        {
            id: 3 as const,
            label: zh ? '4. Issue 与交接闭环' : '4. Issues & Handoff',
            done: hasTeams,
        },
    ];

    const completedCount = steps.filter((s) => s.done).length;

    const handleFinish = () => {
        markOrgOnboardingDismissed(orgId);
        onClose(true);
    };

    return (
        <div
            className="org-modal-backdrop"
            role="dialog"
            aria-modal="true"
            data-org-onboarding-guide
            onClick={() => handleFinish()}
        >
            <div className="org-modal org-onboarding-modal" onClick={(e) => e.stopPropagation()}>
                <div className="org-modal-head">
                    <div className="org-wizard-title-row">
                        <Compass size={16} />
                        <strong>
                            {zh ? `欢迎来到「${orgName}」协作指南` : `Welcome to ${orgName} — Quick Tour`}
                        </strong>
                        <span className="org-badge org-badge--subtle">
                            {zh ? `进度 ${completedCount}/4` : `${completedCount}/4 ready`}
                        </span>
                    </div>
                    <button
                        type="button"
                        className="org-icon-btn"
                        aria-label={zh ? '关闭引导' : 'Close tour'}
                        onClick={() => handleFinish()}
                    >
                        <X size={16} />
                    </button>
                </div>

                {/* Interactive step pills */}
                <div className="org-onboarding-steps" role="tablist">
                    {steps.map((s) => (
                        <button
                            key={s.id}
                            type="button"
                            role="tab"
                            aria-selected={step === s.id}
                            data-onboarding-step={s.id}
                            className={`org-onboarding-step${step === s.id ? ' is-active' : ''}${s.done ? ' is-done' : ''}`}
                            onClick={() => setStep(s.id)}
                        >
                            {s.done && <Check size={12} />}
                            <span>{s.label}</span>
                        </button>
                    ))}
                </div>

                <div className="org-onboarding-body">
                    {step === 0 && (
                        <div className="org-onboarding-pane">
                            <h3 className="org-onboarding-heading">
                                {zh ? '两层空间，各司其职，隐私绝不串台' : 'Two workspaces: Private by default, Collaborative by choice'}
                            </h3>
                            <p className="org-onboarding-desc">
                                {zh
                                    ? '左上角切换器随时在「个人空间」和「组织空间」之间切换，标签栏与上下文完全隔离：'
                                    : 'Switch anytime via the top-left Workspace Switcher — tabs, permissions, and context stay cleanly separated:'}
                            </p>
                            <div className="org-onboarding-compare">
                                <div className="org-onboarding-box">
                                    <div className="org-onboarding-box-head">
                                        <User size={15} />
                                        <strong>{zh ? '个人空间' : 'Personal Space'}</strong>
                                    </div>
                                    <ul>
                                        <li>{zh ? '你的私人会话、终端、本地机器与主 Agent' : 'Your private sessions, terminals, machines & Main Agent'}</li>
                                        <li>{zh ? '个人全局上下文（仅自己可见，绝不自动外泄）' : 'Personal global context (strictly private)'}</li>
                                        <li>{zh ? '需要同事协助时，可一键发起跨会话 Handoff' : 'Hand off tasks to teammates’ bots whenever needed'}</li>
                                    </ul>
                                </div>
                                <div className="org-onboarding-box org-onboarding-box--accent">
                                    <div className="org-onboarding-box-head">
                                        <Layers size={15} />
                                        <strong>{zh ? `组织空间（${orgName}）` : `Organization (${orgName})`}</strong>
                                    </div>
                                    <ul>
                                        <li>{zh ? '人 × Bot 混合协作群、共享组织/团队上下文' : 'Human + Bot group rooms & shared Org/Team context'}</li>
                                        <li>{zh ? '二级团队严格隔离（项目、群聊、文档、Issue）' : 'Strict Team isolation for projects, rooms, docs & issues'}</li>
                                        <li>{zh ? '组织待办统一闭环：审批交接、认领与验收' : 'Unified Org Todos for approvals, claims & reviews'}</li>
                                    </ul>
                                </div>
                            </div>
                        </div>
                    )}

                    {step === 1 && (
                        <div className="org-onboarding-pane">
                            <h3 className="org-onboarding-heading">
                                {zh ? '10 秒接入你的第一个组织 Bot' : 'Connect your first Org Bot in 10 seconds'}
                            </h3>
                            <p className="org-onboarding-desc">
                                {zh
                                    ? '把你的本地机器变成团队可协作的专属 Bot。只需选一个场景预设（如「团队协作者」或「只读顾问」），高危动作默认需要你本人确认，无需手配繁琐参数。'
                                    : 'Turn your machine into a collaborative Bot using 1-click presets (Team Collaborator or Read-Only Advisor). Sensitive actions stay gated by you.'}
                            </p>
                            <div className="org-onboarding-callout">
                                <div className="org-onboarding-callout-icon">
                                    {hasMyBot ? <Check size={16} /> : <Bot size={16} />}
                                </div>
                                <div className="org-onboarding-callout-text">
                                    <strong>
                                        {hasMyBot
                                            ? (zh ? '你已接入组织 Bot，随时可微调策略' : 'Your Org Bot is already connected')
                                            : (zh ? '你还没有在这个组织注册 Bot' : 'You have not registered a Bot in this org yet')}
                                    </strong>
                                    <span>
                                        {zh
                                            ? '内置隐私保护：外部同事调用时默认屏蔽你的个人 Context，并自动使用独立 Git Worktree。'
                                            : 'Built-in safety: personal context is stripped on colleague calls and isolated in a Git Worktree.'}
                                    </span>
                                </div>
                                <Button
                                    size="sm"
                                    variant={hasMyBot ? 'secondary' : 'primary'}
                                    data-onboarding-action-bot
                                    onClick={() => {
                                        handleFinish();
                                        onOpenBotWizard();
                                    }}
                                >
                                    <Sparkles size={13} /> {hasMyBot ? (zh ? '再添加一个' : 'Add another') : (zh ? '马上配置 Bot' : 'Set up Bot')}
                                </Button>
                            </div>
                        </div>
                    )}

                    {step === 2 && (
                        <div className="org-onboarding-pane">
                            <h3 className="org-onboarding-heading">
                                {zh ? '在协作群里自然聊天，Bot 主动响应' : 'Chat naturally in Group Rooms — Bots listen smartly'}
                            </h3>
                            <p className="org-onboarding-desc">
                                {zh
                                    ? '不用每次都死记 @handle：群聊默认开启「智能响应」——单 Bot 群、直接回复 Bot 消息或提出明确问题时，Bot 会主动接单并展示实时工作进度卡片；闲聊则自动保持安静。'
                                    : 'Rooms default to Smart Proactivity: bots respond automatically in 1-bot rooms, on direct replies, or relevant questions, while staying quiet on human side chatter.'}
                            </p>
                            <div className="org-onboarding-tips">
                                <div className="org-onboarding-tip">
                                    <MessageSquare size={14} />
                                    <span>{zh ? '想指定某个 Bot 或同事时，输入 @ 即可弹出自动补全' : 'Type @ anytime to target a specific Bot or teammate'}</span>
                                </div>
                                <div className="org-onboarding-tip">
                                    <Lock size={14} />
                                    <span>{zh ? '点右上角「群信息」可随时切换「智能响应 / 仅 @ 时 / 全员积极」并更换群头像' : 'Open Group Info to toggle Bot proactivity mode or customize the group avatar'}</span>
                                </div>
                            </div>
                            <div className="org-actions" style={{ marginTop: 12 }}>
                                {hasRooms ? (
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        data-onboarding-action-room
                                        onClick={() => {
                                            handleFinish();
                                            onOpenRoom();
                                        }}
                                    >
                                        <MessageSquare size={13} /> {zh ? `进入「${firstRoomName || '协作群'}」试试` : `Try "${firstRoomName || 'Room'}"`}
                                    </Button>
                                ) : (
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        data-onboarding-action-create-room
                                        onClick={() => {
                                            handleFinish();
                                            onCreateRoom();
                                        }}
                                    >
                                        <MessageSquare size={13} /> {zh ? '创建第一个协作群' : 'Create first room'}
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}

                    {step === 3 && (
                        <div className="org-onboarding-pane">
                            <h3 className="org-onboarding-heading">
                                {zh ? '从群聊讨论到 Issue 验收，一气呵成' : 'Close the loop: Chat → Issue → War Room → Review'}
                            </h3>
                            <p className="org-onboarding-desc">
                                {zh
                                    ? '重要需求无需复制粘贴：任意群消息可一键「转为团队 Issue」，团队 Bot 自动评估并认领拉作战群，所有待你拍板的交接、审批与验收都汇总在「组织待办」。'
                                    : 'Convert any room message into a Team Issue in 1 click. Bots claim & spin up a War Room, and every pending approval or review lands in Org Todos.'}
                            </p>
                            <div className="org-onboarding-flow">
                                <span>{zh ? '群聊讨论' : 'Room Chat'}</span>
                                <ArrowRight size={13} />
                                <span>{zh ? '一键转 Issue' : 'Team Issue'}</span>
                                <ArrowRight size={13} />
                                <span>{zh ? 'Bot 认领作战群' : 'Bot War Room'}</span>
                                <ArrowRight size={13} />
                                <span>{zh ? '组织待办验收' : 'Org Todos'}</span>
                            </div>
                            <div className="org-actions" style={{ marginTop: 14 }}>
                                <Button
                                    size="sm"
                                    variant="primary"
                                    data-onboarding-action-todos
                                    onClick={() => {
                                        handleFinish();
                                        onOpenTodos();
                                    }}
                                >
                                    <CheckSquare size={13} /> {zh ? '查看组织待办' : 'Open Org Todos'}
                                </Button>
                            </div>
                        </div>
                    )}
                </div>

                <div className="org-modal-foot">
                    <Button variant="ghost" size="sm" onClick={() => handleFinish()}>
                        {zh ? '暂跳过（可随时在左侧重开）' : 'Skip (reopen anytime in sidebar)'}
                    </Button>
                    <div className="org-modal-foot-right">
                        {step > 0 && (
                            <Button size="sm" variant="secondary" onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2 | 3)}>
                                {zh ? '上一步' : 'Back'}
                            </Button>
                        )}
                        {step < 3 ? (
                            <Button size="sm" variant="primary" onClick={() => setStep((s) => (s + 1) as 0 | 1 | 2 | 3)}>
                                {zh ? '下一步' : 'Next'} <ArrowRight size={13} />
                            </Button>
                        ) : (
                            <Button size="sm" variant="primary" data-onboarding-finish onClick={() => handleFinish()}>
                                <Check size={13} /> {zh ? '开始协作' : 'Start collaborating'}
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
