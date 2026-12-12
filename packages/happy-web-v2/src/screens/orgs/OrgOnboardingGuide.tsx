import { useEffect, useRef, useState } from 'react';
import type { OrgMemberRole } from '@slopus/happy-wire';
import { ArrowRight, Bot, Check, CheckSquare, Compass, Layers, Lock, MessageSquare, Sparkles, User, X } from 'lucide-react';
import { Button } from '@/ui';

const STORAGE_PREFIX = 'vh.org.onboarding.v1:';

export function isOrgOnboardingDismissed(orgId: string, accountId: string): boolean {
    try {
        return localStorage.getItem(`${STORAGE_PREFIX}${accountId}:${orgId}`) === '1';
    } catch {
        return false;
    }
}

export function markOrgOnboardingDismissed(orgId: string, accountId: string): void {
    try {
        localStorage.setItem(`${STORAGE_PREFIX}${accountId}:${orgId}`, '1');
    } catch {
        // Private browsing or storage quota — ignore gracefully
    }
}

interface OrgOnboardingGuideProps {
    zh: boolean;
    orgName: string;
    hasMyBot: boolean;
    hasRooms: boolean;
    welcome: boolean;
    role: OrgMemberRole;
    onOpenPeople: () => void;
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
    orgName,
    hasMyBot,
    hasRooms,
    welcome,
    role,
    onOpenPeople,
    firstRoomName,
    onClose,
    onOpenBotWizard,
    onOpenRoom,
    onCreateRoom,
    onOpenTodos,
}: OrgOnboardingGuideProps) {
    const [step, setStep] = useState<0 | 1 | 2 | 3>(0);

    const [intro, setIntro] = useState(welcome);
    const steps = [
        { id: 0 as const, label: zh ? '个人与组织' : 'Workspaces' },
        { id: 1 as const, label: zh ? '接入 Bot' : 'Connect a bot' },
        { id: 2 as const, label: zh ? '群聊' : 'Group chat' },
        { id: 3 as const, label: zh ? '任务与交接' : 'Issues and handoffs' },
    ];

    const handleFinish = () => {
        onClose(true);
    };

    if (intro) {
        return <OrgWelcome {...{ zh, orgName, role, firstRoomName, onOpenRoom, onOpenTodos, onOpenPeople }}
            finish={handleFinish} tour={() => setIntro(false)} />;
    }

    return (
        <div
            className="org-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={zh ? '协作指南' : 'Collaboration guide'}
            onKeyDown={e => { if (e.key === 'Escape') handleFinish(); }}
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
                            {zh ? `进度 ${step + 1}/4` : `Step ${step + 1}/4`}
                        </span>
                    </div>
                    <button
                        type="button"
                        className="org-icon-btn"
                        autoFocus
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
                            className={`org-onboarding-step${step === s.id ? ' is-active' : ''}`}
                            onClick={() => setStep(s.id)}
                        >
                            <span>{s.label}</span>
                        </button>
                    ))}
                </div>

                <div className="org-onboarding-body">
                    {step === 0 && (
                        <div className="org-onboarding-pane">
                            <h3 className="org-onboarding-heading">
                                {zh ? '什么时候切换空间？' : 'When should I switch workspaces?'}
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
                                {zh ? '按需接入组织 Bot' : 'Connect a bot when you need one'}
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
                                    ? '输入 @ 选择群内的 Bot，写清目标和需要的结果。是否主动回复取决于群聊设置和 Bot 的权限。'
                                    : 'Type @ to choose a bot in the room and describe the outcome you need. Automatic replies depend on room settings and bot permissions.'}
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
                                    ? '在有权限的群聊里，把需要跟进的消息转为团队 Issue。自动认领取决于团队设置，审批和验收可在组织待办查看。'
                                    : 'Turn a message into a team issue where permitted. Automatic claiming depends on team settings. Check organization tasks for approvals and reviews.'}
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
                        {zh ? '暂时跳过' : 'Skip for now'}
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

type WelcomeProps = Pick<OrgOnboardingGuideProps,
    'zh' | 'orgName' | 'role' | 'firstRoomName' | 'onOpenRoom' | 'onOpenTodos' | 'onOpenPeople'
> & { finish: () => void; tour: () => void };

function OrgWelcome({ zh, orgName, role, firstRoomName, onOpenRoom, onOpenTodos, onOpenPeople, finish, tour }: WelcomeProps) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    const roles = zh ? { guest: '访客', member: '成员', admin: '管理员', owner: '所有者' }
        : { guest: 'Guest', member: 'Member', admin: 'Admin', owner: 'Owner' };
    const actions = [
        ...(firstRoomName ? [{
            icon: MessageSquare, go: onOpenRoom, id: 'room',
            title: zh ? `进入「${firstRoomName}」` : `Open #${firstRoomName}`,
            hint: zh ? '查看最近的讨论，输入 @ 找同事或群里的 Bot。' : 'Catch up on the conversation. Type @ to mention a teammate or bot.',
        }] : []),
        { icon: User, go: onOpenPeople, id: 'people',
            title: zh ? '认识成员和 Bot' : 'Meet people and bots',
            hint: !firstRoomName
                ? (zh ? '暂时没有可见群聊。可在这里找到管理员，申请加入项目群。' : 'No chats are visible yet. Find an admin here to ask for access.')
                : (zh ? '查看谁在这个组织里，以及可以协作的 Bot。' : 'See who is here and find bots you can work with.') },
        { icon: CheckSquare, go: onOpenTodos, id: 'todos',
            title: zh ? '查看组织待办' : 'Open organization tasks',
            hint: zh ? '在这里跟进团队任务、交接和审批。' : 'Follow team issues, handoffs and approvals here.' },
    ];
    return (
        <dialog ref={ref} className="org-welcome" data-org-onboarding-guide data-org-welcome
            onCancel={finish} aria-labelledby="org-welcome-title" aria-describedby="org-welcome-note">
            <div className="org-welcome-top">
                <span><Compass size={16} />{zh ? '组织空间' : 'Organization'} · {roles[role]}</span>
                <button type="button" className="org-icon-btn" aria-label={zh ? '关闭引导' : 'Close guide'} onClick={finish}><X size={16} /></button>
            </div>
            <h2 id="org-welcome-title">{zh ? `欢迎加入「${orgName}」` : `Welcome to ${orgName}`}</h2>
            <p id="org-welcome-note">{zh
                ? '个人会话不会自动共享。你能看到的群聊和任务取决于组织与团队权限。'
                : 'Your personal sessions stay private unless shared. Chat and task access depends on your organization and team permissions.'}</p>
            <div className="org-welcome-actions">
                {actions.map(({ id, icon: Icon, go, title, hint }) => (
                    <button type="button" key={id} data-welcome-action={id} onClick={() => { finish(); go(); }}>
                        <Icon size={18} />
                        <span><strong>{title}</strong><small>{hint}</small></span>
                        <ArrowRight size={15} />
                    </button>
                ))}
            </div>
            <div className="org-welcome-foot">
                <Button variant="ghost" size="sm" onClick={tour}>{zh ? '完整协作指南' : 'Full collaboration guide'}</Button>
                <Button variant="secondary" size="sm" onClick={finish}>{zh ? '先自己看看' : 'Explore on my own'}</Button>
            </div>
        </dialog>
    );
}
