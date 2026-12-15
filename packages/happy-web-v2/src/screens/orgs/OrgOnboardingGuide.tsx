import { useEffect, useRef, useState } from 'react';
import { orgRoleLabels } from './orgCopy';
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
    onOpenShared: () => void;
    onEnableRooms: () => void;
    onEnableTeam: () => void;
    firstRoomName?: string | null;
    onClose: (markDismissed: boolean) => void;
    onOpenBotWizard: () => void;
    onOpenRoom: () => void;
    onCreateRoom: () => void;
    onOpenTodos: () => void;
    onAsk: () => void;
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
    onOpenPeople, onOpenShared, onEnableRooms, onEnableTeam,
    firstRoomName,
    onClose,
    onOpenBotWizard,
    onOpenRoom,
    onCreateRoom,
    onOpenTodos, onAsk,
}: OrgOnboardingGuideProps) {
    const [step, setStep] = useState<0 | 1 | 2 | 3>(0);

    const [intro, setIntro] = useState(welcome);
    const steps = [
        { id: 0 as const, label: zh ? '个人与组织' : 'Workspaces' },
        { id: 1 as const, label: zh ? '接入 Bot' : 'Connect a bot' },
        { id: 2 as const, label: zh ? '群聊' : 'Group chat' },
        { id: 3 as const, label: zh ? '任务与协作' : 'Working together' },
    ];

    const handleFinish = () => {
        onClose(true);
    };

    if (intro) {
        return <OrgWelcome {...{ zh, orgName, role, firstRoomName, onOpenRoom, onAsk, onOpenPeople, onOpenShared }}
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
                                        <li>{zh ? '在群或 Bot 对话里贴链接，或输入 @GitHub、@GitLab。第一次用 @GitLab 简写时选择站点。查询仅自己可见，在更多功能里可关闭。'
                                            : 'Paste a link or type @GitHub or @GitLab. Choose a site on first use of GitLab shorthand. Results are private. Disable in More features.'}</li>
                                        <li>{zh ? '需要帮助时，在待办选择「请同事的 Bot 帮忙」，写下问题即可' : 'Choose “Ask a teammate’s bot” in Todos and type your question'}</li>
                                    </ul>
                                </div>
                                <div className="org-onboarding-box org-onboarding-box--accent">
                                    <div className="org-onboarding-box-head">
                                        <Layers size={15} />
                                        <strong>{zh ? `组织空间（${orgName}）` : `Organization (${orgName})`}</strong>
                                    </div>
                                    <ul>
                                        <li>{zh ? '会话里点「分享」选择组织，组织项目可从个人项目升级' : 'Share a session with the org or promote a personal project'}</li>
                                        <li>{zh ? '从会话请同事的 Bot 帮忙，回复会回到原会话' : 'Ask from a session to receive the reply there'}</li>
                                        <li>{zh ? '想用群聊或团队任务时，在待办打开「更多功能」' : 'Change shortcuts in Todos at any time'}</li>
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
                                    ? '选择在线机器，填入擅长的事情。默认「先批后答」，同事提问后由你批准。到高级配置选择文档，保存后点「调试 Bot」预览并试问。'
                                    : 'Choose an online machine and describe your skills. You approve read-only questions by default. Choose documents in Advanced settings, save, then use Test Bot to preview and ask a question.'}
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
                                            ? '填写擅长的问题，按需挂载文档。保存后在「成员与 Bot」调试并只读试问。'
                                            : 'List capabilities, mount selected docs and run a read-only test in People & Bots.'}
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
                            <Button size="sm" onClick={() => { handleFinish(); onEnableRooms(); }}>{zh ? '开启群聊入口' : 'Enable chat shortcuts'}</Button>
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
                                    ? '将群消息转成 Issue 并选择 Bot。免审认领仍需遵守 Bot 主人的执行审批。执行机接单后才开始，交付后由人验收。'
                                    : 'Convert a message to an issue and select a Bot. Claim approval is separate from owner consent. Work starts at pickup and ends with review.'}
                            </p>
                            <Button size="sm" onClick={() => { handleFinish(); onEnableTeam(); }}>{zh ? '开启团队任务入口' : 'Enable team shortcuts'}</Button>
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
    'zh' | 'orgName' | 'role' | 'firstRoomName' | 'onOpenRoom' | 'onAsk' | 'onOpenPeople' | 'onOpenShared'
> & { finish: () => void; tour: () => void };

function OrgWelcome({ zh, orgName, role, firstRoomName, onOpenRoom, onAsk, onOpenPeople, onOpenShared, finish, tour }: WelcomeProps) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    const roles = orgRoleLabels(zh);
    const actions = [
        { icon: Layers, go: onOpenShared, id: 'shared',
            title: zh ? '共享会话与项目' : 'Share sessions and projects',
            hint: zh ? '可指定个人。个人项目授权包含会话，组织或团队项目只共享目标和指令。' : 'Share with a person, team or organization. Personal project grants include sessions. Team and organization projects share goals and instructions only.' },
        { icon: CheckSquare, go: onAsk, id: 'todos',
            title: zh ? '请同事的 Bot 帮忙' : 'Ask a teammate’s Bot',
            hint: zh ? '按能力找 Bot，点提醒查看回复并追问。在「更多功能」可关闭弹窗。' : 'Find a bot by skill. Open its notification to read and follow up. Turn off pop-ups under More features.' },
        { icon: User, go: onOpenPeople, id: 'people',
            title: zh ? '配置并调试我的 Bot' : 'Configure and test my Bot',
            hint: zh ? '填写能力、选择可分享的文档，预览同事调用时的上下文。' : 'Describe capabilities, choose documents and preview delegated context.' },
        ...(firstRoomName ? [{
            icon: MessageSquare, go: onOpenRoom, id: 'room',
            title: zh ? `进入「${firstRoomName}」` : `Open #${firstRoomName}`,
            hint: zh ? '查看最近的讨论，输入 @ 找同事或群里的 Bot。' : 'Catch up on the conversation. Type @ to mention a teammate or bot.',
        }] : []),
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
