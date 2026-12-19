import { PullReconnect } from '@/app/PullReconnect.tsx';
import { PluginWidgetChips } from '@/plugins/PluginWidgets';
import { ClaudeRuntimeDialog } from './ClaudeRuntimeDialog';
import { useTeamNavigation } from '@/screens/sessions/useTeamNavigation';
import { useLocalSetting } from '@/sync/storage';
import { useNavigate } from 'react-router-dom';
import { IS_MAC } from '@/app/appChord';
import { toggleFlow, useFlow } from '@/flow/state';
import { Focus, Bot, Info, Lock, Moon, LogOut, Globe, PanelRight } from 'lucide-react';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { askMainAgent } from '@/assistant/mainAgentStore';
import { SessionInfoDialog } from './SessionInfoDialog';
import { useModelFeedbackOffText } from './modelFeedback/useModelFeedbackOffText';
import { claudeRunningModelLabel } from '@/components/modelModeOptions';
import { normalizeAgentKey } from '@/sync/agentDefaults';
import { useProjects } from '@/sync/projects';
import { buildSessionMenu, sessionMenuAvailability, withSessionTools } from '@/app/sessionMenu';
import { openHandoffDialog, startWrapup } from '@/app/sessionWrapup';
import { copySessionLink, leaveSessionProject, stopSessionTurn } from '@/app/sessionMenuActions';
import { confirmArchiveSession, nextSessionPathAfterClose, collectAllTags, saveRowRename } from '@/app/rowActions';
import { isAgentWorkLive } from '@/sync/agentLiveness';
import { useHeartbeatFresh } from '@/sync/heartbeatLease';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { priorityLevel, setPriorityLevel } from '@/utils/tags';
import { sessionUpdateTitleTags } from '@/sync/ops';
import { RenameModal } from '@/screens/sessions/RenameModal';
import { MoveToProjectModal } from '@/screens/projects/MoveToProjectModal';
import { sessionProjectMenu } from '@/screens/projects/projectChoice';
import { ShareDialog } from './ShareDialog';
import { canOperate, isSharedWithMe } from '@/app/sessionAccess';
import { OperatorPresenceChip } from './OperatorPresenceChip';
import { OperatorTerminalDialog } from './OperatorTerminal';
import { OperatorFilesDialog } from './OperatorFiles';
import { formatShareTime } from './shareFormat';
import { isMirrorSession } from '@/assistant/assistantSession';
import * as Popover from '@radix-ui/react-popover';
/**
 * ChatHeader — title (editable rename), machine·cwd breadcrumb, relay badge,
 * and the global back button.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StickyNote, Check, FolderOpen, MessageCircleQuestion, MoreHorizontal, Pencil, TerminalSquare, X } from 'lucide-react';
import { BackButton } from '@/app/BackButton';
import { useMachine, useSession, useSessions } from '@/sync/storage';
import { sessionMachineName } from '@/utils/machineUtils';
import { sessionSetKeepAwake, sessionSetNoAutoUpdateOrArchive, sessionUpdateTitle } from '@/sync/ops';
import { supportsKeepAwake } from '@/app/sessionHibernation';
import { toast } from '@/ui/Toast';
import { confirmExitTeamMode, teamExitTarget } from '@/screens/teams/teamExit';
import { toggleNotesPanel } from '@/screens/notes/notesPanelState';
import { useTranslation } from '@/i18n/useTranslation';
import { ActionDropdownMenu, Badge, Spinner, type MenuItemDef } from '@/ui';
import { useIsDesktop, useIsTablet } from '@/app/useMediaQuery';
import { useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { chatHeaderCompact, chatHeaderFoldsIdentity, planChatHeaderActions, type ChatHeaderActionKey } from './chatHeaderLayout';
import { useElementWidth } from '@/app/useElementWidth';
import { useImeGuard } from '@/utils/ime';
import { apiSocket, type MachineRelayStatus } from '@/sync/apiSocket';
import { RelayBadge } from '@/components/RelayBadge';
import { sessionAgentLabel } from './sessionAgentLabel';
import { useSessionForkItem } from './useSessionFork';
import { PrStatusChip } from './git/PrStatusChip';
import { SessionIssueChip, useSessionIssue, useSessionIssueMenuItem } from '@/screens/issues/SessionIssueChip';
import { useFeatureTipAnchor } from '@/components/featureTips/FeatureTips';
import { LocationTrail } from '@/components/LocationTrail';
import { sessionTrail, trailCopy, visibleTrail } from '@/app/locationTrail';
import './header.css';

export function ChatHeader({
    sessionId,
    filesOpen,
    onToggleFiles,
    onInspectIssue,
    onPreview,
    onBrowser,
    btwOpen,
    onToggleBtw,
    boardAction,
}: {
    sessionId: string;
    filesOpen?: boolean;
    onToggleFiles?: () => void;
    onInspectIssue?: () => void;
    onPreview?: () => void;
    onBrowser?: () => void;
    /** B-283 `/btw` side-question panel; absent = this session can't host it */
    btwOpen?: boolean;
    onToggleBtw?: () => void;
    /** B-766: the 汇报板 button (owned by the board; absent when the session has none). */
    boardAction?: ReactNode;
}) {
    const { t, lang } = useTranslation();
    // B-588: the ⌘P tip sits next to the files button — the visible neighbour
    // of a keyboard-only entry, so only offered to fine (keyboard) pointers.
    const filesBtnRef = useRef<HTMLButtonElement | null>(null);
    const finePointer = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches === true;
    useFeatureTipAnchor('quick-open', filesBtnRef, finePointer && !!onToggleFiles, { dismissOnClick: false });
    const navigateTeam = useNavigate();
    const showTeams = useLocalSetting('happyBotEntryVisible');
    const teams = useTeamNavigation();
    const session = useSession(sessionId);
    const feedbackOff = useModelFeedbackOffText(sessionId);
    const [editing, setEditing] = useState(false);
    const [runtimeOpen, setRuntimeOpen] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [moveProjectOpen, setMoveProjectOpen] = useState(false);
    const [tagsOpen, setTagsOpen] = useState(false);
    const [infoOpen, setInfoOpen] = useState(false);
    const projectsSnap = useProjects();
    // B-619: shared WITH me → every owner-only control disappears (the server refuses them anyway).
    const sharedWithMe = !!session && isSharedWithMe(session);
    // B-867: an operator grantee gets a terminal and a project-folder file panel
    // on the owner's machine, both through the server broker (never fs-* / machine key).
    const operator = !!session && canOperate(session);
    const [opTerminalOpen, setOpTerminalOpen] = useState(false);
    const [opFilesOpen, setOpFilesOpen] = useState(false);
    useEffect(() => { if (!operator) { setOpTerminalOpen(false); setOpFilesOpen(false); } }, [operator]);
    const toggleFiles = operator ? () => setOpFilesOpen((v) => !v) : onToggleFiles;
    // B-756: same liveness entry point as the composer's Stop (铁律 13) and the same gate as the sidebar row menu.
    const leaseFresh = useHeartbeatFresh(sessionId);
    const running = !!session && isAgentWorkLive({ presence: session.presence, thinking: session.thinking, runningSubagentsInTurn: 0, heartbeatFresh: leaseFresh });
    const avail = session ? sessionMenuAvailability({ archivedAt: session.archivedAt, share: sharedWithMe ? true : undefined }, { running, mirror: isMirrorSession(session) }) : null;
    const canShare = !!avail?.share;
    // B-851: 「分叉会话」 — a new session with this conversation (null = this agent cannot fork).
    const forkItem = useSessionForkItem(sessionId, running);
    const canControlRuntime = !sharedWithMe && session?.metadata?.capabilities?.includes('claude-runtime-controls-v1') === true;
    // B-587: only a wrapper that can hibernate offers「保持唤醒」(AGENTS #14).
    const canKeepAwake = !sharedWithMe && supportsKeepAwake(session?.metadata);
    const keepAwake = session?.metadata?.keepAwake === true;
    const toggleKeepAwake = () => {
        const next = !keepAwake;
        sessionSetKeepAwake(sessionId, next)
            .then(() => toast.success(next ? t('hibernation.keepAwakeOn') : t('hibernation.keepAwakeOff')))
            .catch(() => toast.error(t('hibernation.keepAwakeFailed')));
    };
    // B-1092: session-level never-auto-update / archive protection (all owned unarchived sessions).
    const canLockAutoLifecycle = !sharedWithMe && !!session && session.archivedAt == null;
    const noAutoUpdateOrArchive = session?.metadata?.noAutoUpdateOrArchive === true;
    const toggleNoAutoUpdateOrArchive = () => {
        const next = !noAutoUpdateOrArchive;
        sessionSetNoAutoUpdateOrArchive(sessionId, next)
            .then(() => toast.success(next ? t('autoLifecycle.sessionEnabled') : t('autoLifecycle.sessionDisabled')))
            .catch(() => toast.error(t('autoLifecycle.sessionFailed')));
    };
    const [draft, setDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const ime = useImeGuard();
    const headerRef = useRef<HTMLElement>(null);
    const headerWidth = useElementWidth(headerRef);
    const viewportDesktop = useIsDesktop();
    const viewportTablet = useIsTablet();
    const tabBarVisible = useWorkbenchTabsStore((s) => s.tabBarVisible);
    const underDesktopTabs = viewportDesktop && tabBarVisible;
    const compact = chatHeaderCompact(headerWidth, viewportTablet);
    // B-798 P1-9: a phone-width header folds agent · machine and the relay badge into ⋯ 「会话信息」.
    const foldIdentity = chatHeaderFoldsIdentity(headerWidth, viewportTablet);
    const inlineIssue = (headerWidth ?? 0) >= 480;

    const meta = session?.metadata;
    const title = meta?.summary?.text?.trim() || t('session.newChat');
    // B-908: Claude's running model (wrapper-reported, `[1m]` kept) rides on the agent label: 「Claude · Fable 5.2 · 1M」.
    const runningModel = normalizeAgentKey(meta?.flavor) === 'claude' && meta?.currentModelCode
        ? claudeRunningModelLabel(typeof meta.currentContextWindow === 'number' && meta.currentContextWindow >= 1_000_000 && !meta.currentModelCode.endsWith('[1m]') ? `${meta.currentModelCode}[1m]` : meta.currentModelCode)
        : null;
    const agentName = sessionAgentLabel(meta?.flavor, t('status.unknown'));
    const agent = [agentName, runningModel].filter(Boolean).join(' · ');
    const cwd = meta?.path;
    const machineId = meta?.machineId;
    // B-849a: the machine's display name, not the wrapper's hostname.
    const host = sessionMachineName(useMachine(machineId ?? ''), meta?.host);
    const [relayStatus, setRelayStatus] = useState<MachineRelayStatus>(() =>
        machineId ? apiSocket.getMachineRelayStatus(machineId) : { transport: 'legacy', state: 'fallback' });
    useEffect(() => {
        if (!machineId) return;
        setRelayStatus(apiSocket.getMachineRelayStatus(machineId));
        return apiSocket.onMachineRelayStatus((changedMachineId, next) => {
            if (changedMachineId === machineId) setRelayStatus(next);
        });
    }, [machineId]);

    const startEdit = () => {
        if (sharedWithMe) return; // B-619: the title is the owner's metadata
        setDraft(meta?.summary?.text ?? '');
        setEditing(true);
    };

    const save = async () => {
        setSaving(true);
        try {
            await sessionUpdateTitle(sessionId, draft);
            setEditing(false);
        } catch {
            /* keep editing on failure */
        } finally {
            setSaving(false);
        }
    };

    const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        // IME guard: committing a CJK composition must not save/close the editor.
        if (ime.isGuarded(e)) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            void save();
        } else if (e.key === 'Escape') {
            setEditing(false);
        }
    };

    // Header composition — see chatHeaderLayout.ts. On mobile this header is a
    // session's only chrome, and three rigid icon buttons next to the relay pill
    // left the title 8-12 characters at 360-390px.
    const plan = planChatHeaderActions({
        compact,
        hasBtw: !!onToggleBtw,
        hasFiles: !!toggleFiles,
    });
    // B-726: the session header can move this session into / out of a project (also from the sidebar row and the new-session dialog).
    // B-763: 项目 › 团队 › 当前 — the same placement as the sidebar tree; phones keep only the parent.
    const trail = useMemo(() => sessionTrail(sessionId, projectsSnap, teams), [sessionId, projectsSnap, teams]);
    const projectMenu = sessionProjectMenu(sessionId, projectsSnap, { shared: sharedWithMe, zh: lang.startsWith('zh') });
    const zh = lang.startsWith('zh');
    const canFocus = useFlow(s => s.available);
    const flowEnabled = useFlow(s => s.enabled);
    const flowLabel = flowEnabled ? (zh ? '退出心流模式' : 'Exit flow mode') : (zh ? '进入心流模式' : 'Enter flow mode');
    const leave = projectMenu.leave;
    // B-756: the session's shared actions — the same builder and gate as the sidebar row's ⋯ / right-click menu.
    const sessionItems: MenuItemDef[] = session && avail ? buildSessionMenu({
        t,
        zh,
        onShare: avail.share ? () => setShareOpen(true) : undefined,
        onRename: avail.rename ? startEdit : undefined,
        onTags: avail.tags ? () => setTagsOpen(true) : undefined,
        project: projectMenu,
        onMoveToProject: () => setMoveProjectOpen(true),
        onLeaveProject: leave ? () => void leaveSessionProject(leave.projectId, sessionId, zh) : undefined,
        priority: avail.priority ? {
            level: priorityLevel(meta?.tags),
            onSet: (level) => { void sessionUpdateTitleTags(sessionId, { tags: setPriorityLevel(meta?.tags, level) }).catch(() => {}); },
        } : undefined,
        onCopyLink: () => void copySessionLink(`/session/${encodeURIComponent(sessionId)}`, zh),
        onWrapup: avail.wrapup ? () => void startWrapup(sessionId) : undefined,
        onHandoff: avail.wrapup ? () => openHandoffDialog(sessionId) : undefined,
        onStop: avail.stop ? () => void stopSessionTurn(sessionId, t('session.chat.stopFailed')) : undefined,
        onArchive: avail.archive ? () => {
            void confirmArchiveSession(session).then((archived) => { if (archived) navigateTeam(nextSessionPathAfterClose(sessionId)); });
        } : undefined,
    }) : [];
    const canStartTeam = !sharedWithMe && showTeams && session?.metadata?.capabilities?.includes('teams-adopt-v1') && session.archivedAt == null && !teams.some(t => t.bots.some(b => b.sessionId === sessionId));
    // B-877: the lead of a live team can take this session out of team mode (Web ⋯; `very-happy teams exit` on the CLI).
    const exitTeam = !sharedWithMe && session?.archivedAt == null ? teamExitTarget(teams, sessionId) : null;
    const titleButton = (
        <button type="button" className="ch-title-btn" onClick={startEdit} disabled={sharedWithMe} title={sharedWithMe ? undefined : t('session.renameTitle')}>
            <span className="ch-title">{trail.member && <span className="ch-member">{trail.member.lead ? (zh ? '负责人' : 'Lead') : trail.member.name} · </span>}{title}</span>
            <Pencil size={13} className="ch-title-pencil" />
        </button>
    );
    // B-873b: the issue this session runs for — a chip on the bar, a ⋯ row once the phone header folds identity.
    const sessionIssue = useSessionIssue(sessionId)?.issue ?? null;
    const issueMenuItem = useSessionIssueMenuItem(inlineIssue ? null : sessionIssue, onInspectIssue);
    const infoItems: MenuItemDef[] = [{ key: 'session-info', label: t('session.infoTitle'), icon: Info, onSelect: () => setInfoOpen(true) }];
    if (issueMenuItem) infoItems.unshift(issueMenuItem);
    if (onPreview) infoItems.unshift({ key: 'preview-web', label: zh ? '网页预览' : 'Web preview', icon: PanelRight, onSelect: onPreview });
    if (onBrowser) infoItems.unshift({ key: 'browser', label: zh ? '浏览器' : 'Browser', icon: Globe, onSelect: onBrowser });
    // B-991 (P2-1): from any session, two taps to the main agent — prefilled with this session as a reference (not sent)
    infoItems.push({ key: 'ask-main-agent', label: mainAgentCopy(lang).sessionAsk, icon: Bot, onSelect: () => { askMainAgent({ prompt: mainAgentCopy(lang).sessionAskText, refs: [{ kind: 'session', id: sessionId, label: title }] }, lang); } });
    const overflowHasActive = plan.overflow.some(
        (key) => (key === 'btw' && btwOpen) || (key === 'files' && filesOpen),
    );
    const menuItem = (key: ChatHeaderActionKey): MenuItemDef => {
        switch (key) {
            case 'notes':
                return { key, label: t('notes.title'), icon: StickyNote, onSelect: toggleNotesPanel };
            // `checked` ⇒ menuitemcheckbox, so these keep the aria-pressed state
            // they had as header buttons before B-293 collapsed them.
            case 'btw':
                return { key, label: t('session.btw.title'), icon: MessageCircleQuestion, checked: !!btwOpen, onSelect: () => onToggleBtw?.() };
            case 'files':
                return { key, label: t('session.chat.files'), icon: FolderOpen, checked: operator ? opFilesOpen : !!filesOpen, onSelect: () => toggleFiles?.() };
        }
    };
    const renderAction = (key: ChatHeaderActionKey) => {
        switch (key) {
            case 'notes':
                // B-115: quick notes entry.
                return (
                    <button
                        key={key}
                        type="button"
                        className="ch-icon"
                        onClick={toggleNotesPanel}
                        aria-label={t('notes.title')}
                        title={t('notes.title')}
                    >
                        <StickyNote size={16} />
                    </button>
                );
            case 'btw':
                return (
                    <button
                        key={key}
                        type="button"
                        className={`ch-icon ch-btw-toggle${btwOpen ? ' is-active' : ''}`}
                        onClick={onToggleBtw}
                        aria-label={t('session.btw.title')}
                        title={t('session.btw.headerHint')}
                        aria-pressed={btwOpen}
                    >
                        <MessageCircleQuestion size={16} />
                    </button>
                );
            case 'files':
                return (
                    <button
                        key={key}
                        type="button"
                        ref={filesBtnRef}
                        className={`ch-icon ch-files-toggle${(operator ? opFilesOpen : filesOpen) ? ' is-active' : ''}`}
                        onClick={toggleFiles}
                        aria-label={t('session.chat.files')}
                        title={operator ? t('share.operator.filesScope') : t('session.chat.files')}
                        aria-pressed={operator ? opFilesOpen : filesOpen}
                    >
                        <FolderOpen size={16} />
                    </button>
                );
        }
    };

    return (
        <header className={`ch${underDesktopTabs ? ' ch--under-tabs' : ''}`} ref={headerRef}>
            <PullReconnect surfaceRef={headerRef} disabled={editing} />
            {!underDesktopTabs && <BackButton />}
            <div className="ch-main">
                {editing ? (
                    <div className="ch-rename">
                        <input
                            className="ch-rename-input"
                            value={draft}
                            autoFocus
                            placeholder={t('session.renamePlaceholder')}
                            onChange={(e) => setDraft(e.target.value)}
                            onCompositionStart={ime.onCompositionStart}
                            onCompositionEnd={ime.onCompositionEnd}
                            onKeyDown={onKey}
                            disabled={saving}
                        />
                        <button type="button" className="ch-icon" onClick={() => void save()} disabled={saving} aria-busy={saving} aria-label={t('common.save')}>
                            {saving ? <Spinner size={14} /> : <Check size={16} />}
                        </button>
                        <button type="button" className="ch-icon" onClick={() => setEditing(false)} disabled={saving} aria-label={t('common.cancel')}>
                            <X size={16} />
                        </button>
                    </div>
                ) : trail.ancestors.length > 0 ? (
                    <LocationTrail segments={visibleTrail(trail.ancestors, compact)} label={trailCopy(zh).label} className="ch-trail">{titleButton}</LocationTrail>
                ) : titleButton}

            </div>
            {!editing && !foldIdentity && <div className="ch-identity"><Popover.Root>
                <Popover.Trigger asChild><button type="button" className="ch-identity-trigger" title={[agent, host, cwd].filter(Boolean).join(' · ')}>
                    <span className="ch-agent">{agentName}</span>
                    {runningModel && <span className="ch-model" data-testid="header-running-model">{runningModel}</span>}
                    {host && <span className="ch-host">{host}</span>}
                </button></Popover.Trigger>
                <Popover.Portal><Popover.Content className="ch-identity-details" align="end" sideOffset={6} collisionPadding={12}>
                    <dl><dt>{t('session.infoAgent')}</dt><dd>{agent}</dd><dt>{t('session.infoHost')}</dt><dd>{host || t('status.unknown')}</dd><dt>{t('session.infoPath')}</dt><dd>{cwd || t('status.unknown')}</dd>{feedbackOff && <><dt>{feedbackOff.label}</dt><dd>{feedbackOff.text}</dd></>}</dl>
                </Popover.Content></Popover.Portal>
            </Popover.Root></div>}
            {/* Rename takes the whole bar: with the status pill and icons in
                place the input measured 4px wide at 360px — unusable. */}
            {!editing && (
                <div className="ch-status">
                    {noAutoUpdateOrArchive && (
                        <span title={t('autoLifecycle.sessionBadgeHint')}>
                            <Badge dot={false} tone="muted">
                                <Lock size={11} aria-hidden />
                                {!compact && ` ${t('autoLifecycle.sessionBadge')}`}
                            </Badge>
                        </span>
                    )}
                    {sessionIssue && inlineIssue && <SessionIssueChip issue={sessionIssue} onInspect={onInspectIssue} />}
                    {canShare && <OperatorPresenceChip sessionId={sessionId} compact={compact} />}
                    <PrStatusChip sessionId={sessionId} compact={compact} />
                    {/* B-974d: plugin widgets (≤ 3, this machine's live installs only) */}
                    <PluginWidgetChips sessionId={sessionId} compact={compact} />
                    {relayStatus.state !== 'connected' && <RelayBadge status={relayStatus} />}
                </div>
            )}
            {!editing && operator && (
                <button type="button" className={`ch-icon${opTerminalOpen ? ' is-active' : ''}`} onClick={() => setOpTerminalOpen(true)}
                    aria-label={t('share.operator.terminal')} title={t('share.operator.terminal')} aria-pressed={opTerminalOpen}>
                    <TerminalSquare size={16} />
                </button>
            )}
            {!editing && plan.inline.map(renderAction)}
            {!editing && boardAction}
            {!editing && canFocus && (
                <button type="button" className="ch-icon ch-flow" aria-label={flowLabel}
                    title={flowLabel + (IS_MAC ? ' ⌘⇧Enter' : ' Ctrl+Shift+Enter')}
                    onMouseDown={e => e.preventDefault()} onClick={toggleFlow}>
                    <Focus size={16} aria-hidden />
                    {!compact && <span>{flowEnabled ? flowLabel : zh ? '心流模式' : 'Flow mode'}</span>}
                </button>
            )}
            {!editing && (infoItems.length > 0 || plan.overflow.length > 0 || !!forkItem || canStartTeam || !!exitTeam || canControlRuntime || canKeepAwake || canLockAutoLifecycle || sessionItems.length > 0) && (
                <ActionDropdownMenu sheetTitle={title} items={[...plan.overflow.map(menuItem), ...infoItems, ...withSessionTools(sessionItems, [...(forkItem ? [forkItem] : []), ...(canControlRuntime ? [{key:'runtime-controls',label:t('runtimeControls.title'),icon:Bot,onSelect:()=>setRuntimeOpen(true)}] : []), ...(canLockAutoLifecycle ? [{key:'no-auto-lifecycle',label:t('autoLifecycle.sessionToggle'),icon:Lock,checked:noAutoUpdateOrArchive,onSelect:toggleNoAutoUpdateOrArchive}] : []), ...(canKeepAwake ? [{key:'keep-awake',label:t('hibernation.keepAwake'),icon:Moon,checked:keepAwake,onSelect:toggleKeepAwake}] : []), ...(canStartTeam ? [{key:'team-adopt',label:lang.startsWith('zh') ? '用这个对话组建 Agent 编排' : 'Start an Agent Swarm from this conversation',icon:Bot,onSelect:()=>navigateTeam(`/teams?fromSession=${encodeURIComponent(sessionId)}`)}] : []), ...(exitTeam ? [{key:'team-exit',label:t('teams.exitTeamMode'),icon:LogOut,onSelect:()=>void confirmExitTeamMode(exitTeam.team.id, machineId, sessionId)}] : [])]).map((item, i) => (i === 0 && plan.overflow.length + infoItems.length > 0 ? { ...item, separatorBefore: true } : item))]}>
                    <button
                        type="button"
                        className={`ch-icon${overflowHasActive ? ' is-active' : ''}`}
                        aria-label={t('session.chat.moreActions')}
                        title={t('session.chat.moreActions')}
                    >
                        <MoreHorizontal size={16} />
                    </button>
                </ActionDropdownMenu>
            )}
            {canControlRuntime && <ClaudeRuntimeDialog key={sessionId} sessionId={sessionId} open={runtimeOpen} onOpenChange={setRuntimeOpen}/>}
            <SessionInfoDialog session={sharedWithMe ? undefined : session ?? undefined} open={infoOpen} onOpenChange={setInfoOpen} agent={agent} host={host} cwd={cwd} relay={relayStatus} feedbackOff={feedbackOff} />
            {operator && session?.share && (
                <OperatorTerminalDialog sessionId={sessionId} owner={session.share.owner.displayName}
                    expiresAt={session.share.expiresAt ? formatShareTime(session.share.expiresAt) : '—'}
                    open={opTerminalOpen} onOpenChange={setOpTerminalOpen} />
            )}
            {operator && cwd && <OperatorFilesDialog sessionId={sessionId} root={cwd} open={opFilesOpen} onOpenChange={setOpFilesOpen} />}
            {canShare && <ShareDialog key={`share:${sessionId}`} sessionId={sessionId} open={shareOpen} onOpenChange={setShareOpen} />}
            {moveProjectOpen && <MoveToProjectModal initialSessionId={sessionId} candidates={[]} onClose={() => setMoveProjectOpen(false)} />}
            {tagsOpen && session && <HeaderTagsModal session={session} title={meta?.summary?.text ?? ''} onClose={() => setTagsOpen(false)} />}
        </header>
    );
}

/** B-756: 「标签…」 from the header ⋯ — the sidebar's rename dialog, focused on tags. */
function HeaderTagsModal({ session, title, onClose }: { session: NonNullable<ReturnType<typeof useSession>>; title: string; onClose: () => void }) {
    const sessions = useSessions();
    const terminals = useTerminalSessions((s) => s.terminals);
    const suggestions = useMemo(() => collectAllTags(sessions, terminals), [sessions, terminals]);
    return (
        <RenameModal
            defaultTitle={title}
            tags={session.metadata?.tags ?? []}
            suggestions={suggestions}
            focusTags
            onClose={onClose}
            onSave={(nextTitle, tags) => saveRowRename({ kind: 'session', session, currentTitle: title }, nextTitle, tags)}
        />
    );
}
