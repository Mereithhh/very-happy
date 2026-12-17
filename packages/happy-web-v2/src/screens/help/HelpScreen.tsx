import { Summary } from '@/ui/Summary';
import { useAllMachines } from '@/sync/storage';
import { isMachineOnline } from '@/utils/machineUtils';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Archive, ArrowRight, AtSign, Bell, ChevronDown, Clipboard, Download, Eye, FileDiff, FileSearch, FileUp, FolderKanban, FolderOpen, GitBranch, GitPullRequest,
  Keyboard, Layers3, ListChecks, MessageSquare, MessageSquareHeart, MessageSquarePlus, MessageSquareQuote, Moon, Navigation, PencilLine, Play, PlusCircle, Search,
  Info, Settings, ShieldCheck, StickyNote, TerminalSquare, Text, Type, Zap,
} from 'lucide-react';
import { Button } from '@/ui';
import { CreditLine } from '@/ui/CreditLine';
import { useTranslation } from '@/i18n/useTranslation';
import { prefetchSessionDetail } from '@/app/prefetchSessionDetail';
import { createChatOrConfigure, useNewChatPending } from '@/app/newChat';
import { createTerminalOrPick } from '@/app/newTerminal';
import { BackButton } from '@/app/BackButton';
import { NewSessionModal } from '@/screens/sessions/NewSessionModal';
import './helpScreen.css';
import { MachineWorkflowGuide, AgentSkillsGuide } from '@/screens/onboarding/CapabilityGuide';
import { TeamGettingStarted } from '@/screens/onboarding/TeamGettingStarted';
import { OrgGettingStarted } from '@/screens/onboarding/OrgGettingStarted';
import { AutomationsGettingStarted } from '@/screens/onboarding/AutomationsGettingStarted';

const GROUPS = [
  { key: 'navigate', icon: Keyboard, capabilities: [
    { key: 'shortcuts', icon: Keyboard, badge: '⌘ / Ctrl K' }, { key: 'sessionSearch', icon: Search, badge: '⌘ / Ctrl ⇧ F' },
    { key: 'quickOpen', icon: FileSearch, badge: '⌘ / Ctrl P' },
    { key: 'settingsSearch', icon: Search }, { key: 'peek', icon: Eye }, { key: 'files', icon: FolderOpen },
  ] },
  // B-593: the Orca-round features (B-563~B-588), described where people look for "how do I…"
  { key: 'review', icon: FileDiff, capabilities: [
    { key: 'turnDiff', icon: FileDiff }, { key: 'reviewAll', icon: ListChecks }, { key: 'diffComments', icon: MessageSquare }, { key: 'gitActions', icon: GitPullRequest },
  ] },
  { key: 'converse', icon: MessageSquareQuote, capabilities: [
    { key: 'approvals', icon: ShieldCheck }, { key: 'quote', icon: MessageSquareQuote }, { key: 'continue', icon: Play },
    { key: 'drafts', icon: PencilLine }, { key: 'fileMention', icon: AtSign },
    { key: 'promptRail', icon: Navigation }, { key: 'fontSize', icon: Type },
  ] },
  { key: 'sessions', icon: GitBranch, capabilities: [
    { key: 'worktree', icon: GitBranch }, { key: 'hibernate', icon: Moon }, { key: 'archive', icon: Archive, badge: '⌘ ⇧ W / Alt ⇧ W' }, { key: 'notify', icon: Bell },
  ] },
  { key: 'organize', icon: Layers3, capabilities: [{ key: 'projects', icon: FolderKanban }, { key: 'notes', icon: StickyNote, badge: '⌘ / Ctrl J' }, { key: 'todos', icon: ListChecks }, { key: 'automations', icon: Zap }] },
  { key: 'handoff', icon: Clipboard, capabilities: [
    { key: 'views', icon: Text }, { key: 'fileHandoff', icon: FileUp }, { key: 'termPaths', icon: TerminalSquare },
    { key: 'download', icon: Download }, { key: 'clipboard', icon: Clipboard },
  ] },
] as const;

export function HelpScreen() {
  const navigate = useNavigate();
  const machines = useAllMachines({ includeOffline: true });
  const online = machines.some(isMachineOnline);
  const creatingChat = useNewChatPending();
  const { t, lang } = useTranslation();
  const zh = lang.startsWith('zh');
  const [showNewChat, setShowNewChat] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  return (
    <main className="help-screen">
      <div className="help-screen__inner">
        {/* B-728 (P2-17 / UI-P1-11): the back arrow carries its page name, like the other workspace pages */}
        <div className="help-screen__back"><BackButton /><span className="help-screen__back-title">{t('sidebar.help')}</span></div>
        <section className="help-screen__hero" aria-labelledby="help-screen-title">
          <div className="eyebrow">{online ? t('workspaceGuide.eyebrow') : machines.length ? (zh ? '机器离线' : 'Machine offline') : t('sidebar.help')}</div>
          <h1 id="help-screen-title">{online ? t('workspaceGuide.title') : machines.length ? (zh ? '让机器重新上线' : 'Bring your machine online') : t('connectMachine.title')}</h1>
          <p>{online ? t('workspaceGuide.compactIntro') : machines.length ? (zh ? '在原来的电脑上启动 Very Happy 服务，或连接另一台电脑。' : 'Restart Very Happy on the existing machine or connect another computer.') : (zh ? '先连接存放项目的电脑，再新建会话。' : 'Connect the computer with your project, then start a chat.')}</p>
          <div className="help-screen__actions" aria-label={t('workspaceGuide.stepsLabel')}>
            {!online && <Button variant="primary" onClick={() => navigate('/machine/connect')} leftIcon={<PlusCircle size={16} />}>{t('connectMachine.title')}</Button>}
            {online && <Button variant="primary" loading={creatingChat} onPointerDown={prefetchSessionDetail} onClick={() => void createChatOrConfigure(navigate, () => setShowNewChat(true))} leftIcon={<MessageSquarePlus size={16} />}>{t('workspaceGuide.createChat')}</Button>}
          </div>
          <div className="help-paths">
            <button type="button" onClick={() => navigate('/main-agent')}>
              <MessageSquare size={17} aria-hidden /><strong>{zh ? '问主 Agent' : 'Ask the main agent'}</strong>
              <span>{zh ? '跨项目查进度，整理待办' : 'Check progress and plan across projects'}</span>
            </button>
            <button type="button" onClick={() => navigate('/projects')}>
              <FolderKanban size={17} aria-hidden /><strong>{zh ? '进入项目' : 'Open a project'}</strong>
              <span>{zh ? '选定目录，继续上次的工作' : 'Choose a folder and resume a conversation'}</span>
            </button>
          </div>
        </section>
        <div className="help-screen__actions">
          <Button variant="ghost" onClick={() => navigate('/settings/context')}>{zh ? '设置个人偏好' : 'Set personal preferences'}</Button>
          <Button variant="ghost" onClick={() => navigate('/docs/context')}>{t('onboarding.continueGuide')}</Button>
          <Button variant="ghost" onClick={() => navigate('/changelog')}>{t('settings.whatsNew')}</Button>
          <Button variant="ghost" onClick={() => navigate('/whats-new')}>{zh ? '精选亮点' : 'Highlights'}</Button>
        </div>
        <details className="help-guides">
          <Summary>{zh ? '连接与诊断、终端、团队和更多教程' : 'Connection help, terminals, teams and more guides'}</Summary>
          <div className="help-screen__actions">
            {online && <Button variant="secondary" onClick={() => navigate('/machine/connect')} leftIcon={<PlusCircle size={16} />}>{t('connectMachine.title')}</Button>}
            <Button variant="secondary" onClick={() => createTerminalOrPick(navigate)} leftIcon={<TerminalSquare size={16} />}>{t('workspaceGuide.createTerminal')}</Button>
            {/* B-836: the feedback form, one tap from 帮助 on every layout */}
            <Button variant="ghost" data-action="feedback" onClick={() => navigate('/settings/feedback')} leftIcon={<MessageSquareHeart size={16} />}>{t('feedback.title')}</Button>
          </div>
          <MachineWorkflowGuide />
          <TeamGettingStarted />
          <AutomationsGettingStarted />
          <OrgGettingStarted />
          <AgentSkillsGuide />
        </details>

        <section className="help-screen__topics" aria-labelledby="help-topics-title">
          <div className="help-screen__section-head">
            <div><div className="eyebrow">{t('workspaceGuide.toolkitEyebrow')}</div><h2 id="help-topics-title">{t('workspaceGuide.compactToolkitTitle')}</h2></div>
            <span>{t('workspaceGuide.expandHint')}</span>
          </div>
          <div className="help-screen__accordion">
            {GROUPS.map(({ key, icon: GroupIcon, capabilities }) => {
              const open = openGroup === key;
              const panelId = `help-topic-${key}`;
              return (
                <article className={`help-topic${open ? ' is-open' : ''}`} key={key}>
                  <button className="help-topic__trigger" type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpenGroup(open ? null : key)}>
                    <span className="help-topic__icon"><GroupIcon size={18} /></span>
                    <span className="help-topic__copy"><strong>{t(`workspaceGuide.groups.${key}Title`)}</strong><span>{t(`workspaceGuide.groups.${key}Summary`)}</span></span>
                    <ChevronDown className="help-topic__chevron" size={18} />
                  </button>
                  {open && (
                    <div className="help-topic__panel" id={panelId}>
                      {capabilities.map(({ key: capabilityKey, icon: Icon, ...capability }) => (
                        <div className="help-topic__detail" key={capabilityKey}>
                          <Icon size={17} />
                          <div><h3>{t(`workspaceGuide.capabilities.${capabilityKey}Title`)}</h3><p>{t(`workspaceGuide.capabilities.${capabilityKey}Description`)}</p></div>
                          {'badge' in capability && capability.badge && <kbd>{capability.badge}</kbd>}
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <nav className="help-screen__docs" aria-label={t('workspaceGuide.learnMore')}>
          <span>{t('workspaceGuide.learnMore')}</span>
          <button type="button" onClick={() => navigate('/machine/connect')}><PlusCircle size={14} />{t('connectMachine.title')}</button>
          <button type="button" onClick={() => navigate('/settings')}><Settings size={14} />{t('workspaceGuide.openSettings')}</button>
          <button type="button" onClick={() => navigate('/settings/machines')}>{lang.startsWith('zh') ? '机器与 CLI 更新' : 'Machines and CLI updates'} <ArrowRight size={13} /></button>
          <button type="button" onClick={() => navigate('/docs/quickstart')}>{t('workspaceGuide.quickStart')} <ArrowRight size={13} /></button>
          <button type="button" onClick={() => navigate('/docs/organizations')}>{lang.startsWith('zh') ? '组织协作与全局上下文' : 'Organizations & Global Context'} <ArrowRight size={13} /></button>
          <button type="button" onClick={() => navigate('/docs/keyboard')}>{t('workspaceGuide.keyboardGuide')} <ArrowRight size={13} /></button>
          <button type="button" onClick={() => navigate('/settings/about')}><Info size={14} />{t('settings.about')}</button>
        </nav>
        <CreditLine where="help" className="help-screen__credit" builtBy={t('credit.builtBy')} sourceLabel={t('credit.sourceOnGitHub')} />
      </div>
      {showNewChat && <NewSessionModal onClose={() => setShowNewChat(false)} />}
    </main>
  );
}
