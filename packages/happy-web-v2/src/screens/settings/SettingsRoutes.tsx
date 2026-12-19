import { BROWSER_STORE_URL } from '@slopus/happy-wire';
import { sessionAgentLabel } from '@/screens/session/sessionAgentLabel';
import { useTeamNavigationCopy } from '@/screens/sessions/teamNavigationCopy';
import { GlobalContextSettings } from './GlobalContextSettings';
import { CHAT_TEXT_SCALE, CHAT_TEXT_SIZES, useChatTextSize } from '@/ui/chatTextSize';
import { useChatMotion } from '@/ui/asciiField/asciiMotionPreference';
import { EffortSegments } from '@/components/EffortSegments';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Routes, Route, useNavigate } from 'react-router-dom';
import * as Switch from '@radix-ui/react-switch';
import {
  Globe,
  ChevronRight,
  User,
  Palette,
  Bot,
  Cpu,
  BookMarked,
  Bookmark,
  Bell,
  Volume2,
  HardDrive,
  BarChart3,
  Stethoscope,
  LogOut,
  Check,
  Plus,
  Trash2,
  Github,
  Server as ServerIcon,
  Cable,
  ExternalLink,
  BookOpen,
  ClipboardList,
  FileText,
  Info,
  MessageSquareHeart,
  Share2,
} from 'lucide-react';
import {
  ItemList,
  ItemGroup,
  Item,
  Button,
  Input,
  Spinner,
  Badge,
  StatusDot,
  CopyButton,
  Segmented,
  SelectMenu,
  Combobox,
  useToast,
} from '@/ui';
import { useTheme } from '@/ui';
import { WrapupTemplateGroup } from './WrapupTemplateGroup';
import { Modal } from '@/modal';
import { useAuth } from '@/auth/AuthContext';
import { checkForUpdateNow } from '@/app/staleBundleReload';
import { WebhookDeliveryGroup } from './WebhookDeliveryGroup';
import { machineCliUpdateNotice } from '@/app/cliUpdatePolicy';
import { useTranslation, type SupportedLanguage } from '@/i18n/useTranslation';
import type { SimpleTranslationKey } from '@/text';
import { SUPPORTED_LANGUAGES } from '@/text/_all';
import {
  useSettingMutable,
  useLocalSettingMutable,
  useProfile,
  useAllMachines,
  useAllSessions,
  useSocketStatus,
} from '@/sync/storage';
import { sync } from '@/sync/sync';
import {
  agentKeys,
  normalizeAgentKey,
  type AgentKey,
  type AgentDefaultField,
  resolveAgentDefaultConfig,
  resolveNewSessionPermissionMode,
  getAgentDefaultOverrideValue,
  setAgentDefaultOverride,
} from '@/sync/agentDefaults';
import { layoutModelPicker } from '@/screens/session/modelPickerLayout';
import { autoEffortName, effortLevelName, localizeModelDescriptions, localizeModelNames, namedContextOptions, namedEffortOptions } from '@/screens/session/runSetupCopy';
import { withPiDefaults } from '@/sync/piModelOptions';
import { piDraftThoughtLevels } from '@/sync/piModelTable';
import { settingsCodexEffort } from '@/sync/settingsEffort';
import { settingsCodexContextOptions } from '@/sync/codexContextMode';
import { CODEX_CONTEXT_DEFAULT_MODE } from '@slopus/happy-wire';
import { followEntryModel, followLatestState } from '@/sync/followLatestDisplay';
import { resolveLatestForAgent } from '@/sync/agentDefaults';
import { collectRecentCatalogs, runnableFromCatalogs } from '@/sync/launcherModels';
import { machineLabel } from '@/utils/machineUtils';
import { useLatestModelTable } from '@/sync/latestModels';
import { followLatestByMachine, summarizeFollowLatest, type FollowLatestState, type MachineFollowLatest } from '@/sync/followLatestDisplay';
import { isLatestModelMode } from '@slopus/happy-wire';
import {
  getHardcodedPermissionModes,
  getLauncherModelModes,
  getEffortLevelsForModel,
  type ModeOption,
} from '@/components/modelModeOptions';
import { setAccountCredentials, AccountAuthError } from '@/auth/passwordUnlock';
import { rateLimitedMessage } from '@/auth/rateLimitMessage';
import {
  CloudAuthError,
  linkEmailIdentity,
  linkGoogleIdentity,
  loadAccountLoginMethods,
  loadPublicAuthConfig,
  refreshCloudLogin,
  requestEmailLoginCode,
  type AccountLoginMethods,
} from '@/auth/cloudAuth';
import { emailOtpTiming } from '@/screens/auth/emailOtpPresentation';
import { GoogleLoginButton } from '@/screens/auth/GoogleLoginButton';
import { persistAuthReturnTarget } from '@/app/authReturnTarget';
import { accountIdentityAction, accountIdentityState, type AccountIdentityState } from './accountIdentityPresentation';
import { disconnectGitHub } from '@/sync/apiGithub';
import { disconnectService } from '@/sync/apiServices';
import { getDisplayName } from '@/sync/profile';
import {
  isWebPushSupported,
  enableWebPush,
  disableWebPush,
} from '@/sync/webPush';
import {
  useNotificationPrefs,
  setNotificationPrefs,
  setTypeEnabled,
  setQuietHours,
  formatMinute,
} from '@/sync/notificationPrefs';
import { getNotificationPermission, requestNotificationPermission } from '@/sync/webNotifications';
import { TestPushItem } from '@/screens/notifications/TestPushItem';
import {
  useSoundPrefs,
  updateSoundPrefs,
  setSoundEventEnabled,
  getSoundPrefs,
} from '@/sync/soundPrefs';
import { playChime, CHIME_VOICES, type ChimeVoice } from '@/utils/chimes';
import { playPackSound, preloadSoundPack } from '@/utils/soundPackPlayer';
import { SOUND_PACKS } from '@/sync/soundPacks';
import {
  useRetentionDays,
  setRetentionDays,
  RETENTION_DAY_OPTIONS,
} from '@/sync/localNotificationStore';
import type { SoundEvent } from '@/sync/notificationInbox';
import { setConsoleOutputEnabled } from '@/utils/consoleLogging';
import { fetchWebhookConfig, saveWebhookConfig, deleteWebhookConfig, type WebhookEvent } from '@/sync/apiWebhook';
import type { NotifType } from '@/sync/feedTypes';
import { getServerInfo } from '@/sync/serverConfig';
import { openClipboardHistory } from '@/screens/clipboard/ClipboardHistoryPanel';
import { UsageSettings } from './UsageSettings';
import { VoiceSettings } from './VoiceSettings';
import { MainAgentSettings } from './MainAgentSettings';
import { MachinesSettings } from './MachinesSettings';
import { PluginDetailSettings, PluginReviewSettings, PluginsOverviewItem, PluginsSettings } from './PluginsSettings';
import { SharedSettings } from './SharedSettings';
import { FeedbackInbox, FeedbackSettings } from './FeedbackSettings';
import { MachineModelsAndAccounts } from './ModelProviderSettings';
import { LEGACY_SETTINGS_REDIRECTS, MODELS_ACCOUNTS_PATH, SettingsRedirect } from './settingsRedirect';
import { resetFeatureTips } from '@/components/featureTips/FeatureTips';
import { CodeView } from '@/screens/session/CodeView';
import { SettingsPage as Page, SettingsHeader as Header, SettingsWorkspace } from './SettingsLayout';
import { AboutSettings } from './AboutSettings';
import { shortBuildId } from '@/app/attribution';
import { ProfileSettings } from './ProfileSettings';

const MIN_PASSWORD = 8;

// ----- shared layout shells -----

function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <Switch.Root
      className="set-switch vh-hit"
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
    >
      <Switch.Thumb className="set-switch__thumb" />
    </Switch.Root>
  );
}

export function BrowserSettings() {
  const { t, lang } = useTranslation();
  const zh = lang.startsWith('zh');
  const navigate = useNavigate();
  const [open, setOpen] = useSettingMutable('browserOpenByDefault');
  const [preview, setPreview] = useSettingMutable('previewChatLinks');
  return <Page>
    <Header title={t('settings.browser')} subtitle={t('settings.browserSubtitle')} />
    <ItemList>
      <ItemGroup title={t('settings.browserExtension')} footer={zh
        ? '在个人会话里点「⋯ → 浏览器」，选电脑并连接。只勾选想分享的标签页。网页内容和截图会进入对话，随时可点「我来接管」断开。'
        : 'Choose ⋯ → Browser in a personal chat and connect to a computer. Share only the tabs you need. Page content and screenshots can enter the chat. Choose Take over to disconnect.'}>
        <Item href={BROWSER_STORE_URL} left={<Globe size={18} />} right={<ExternalLink size={16} />}
          title={zh ? '在 Chrome 应用商店安装扩展' : 'Install from the Chrome Web Store'}
          subtitle={zh ? '在要操作的电脑上，用平时登录网站的 Chrome 安装。' : 'On the target computer, use the Chrome profile you normally sign in with.'} />
        <Item onClick={() => navigate('/settings/machines')} left={<HardDrive size={18} />} right={<ChevronRight size={16} />}
          title={zh ? '检查电脑和客户端版本' : 'Check computers and CLI versions'}
          subtitle={zh ? '会话和浏览器所在的电脑都需更新 Very Happy。更新后新建或重启个人会话。' : 'Update Very Happy on both the chat and browser computers. Start a new personal chat or restart an existing one.'} />
      </ItemGroup>
      <ItemGroup title={zh ? '会话偏好' : 'Chat preferences'}>
        <Item settingId="browser.open" title={t('settings.browserOpen')} subtitle={t('settings.browserOpenHint')}
          right={<Toggle checked={open === true} onChange={setOpen} label={t('settings.browserOpen')} />} />
        <Item settingId="browser.preview" title={t('settings.browserPreview')} subtitle={t('settings.browserPreviewHint')}
          right={<Toggle checked={preview === true} onChange={setPreview} label={t('settings.browserPreview')} />} />
      </ItemGroup>
      <ItemGroup>
        <Item href={import.meta.env.BASE_URL + 'docs/browser'} left={<BookOpen size={18} />} right={<ExternalLink size={16} />}
          title={zh ? '网页预览与浏览器控制指南' : 'Guide to preview and browser control'}
          subtitle={zh ? '内嵌预览、站点授权、文件、录制与连接排查' : 'Preview, site access, files, recording and troubleshooting'} />
      </ItemGroup>
    </ItemList>
  </Page>;
}

// ===================================================================
// Overview
// ===================================================================

function Overview() {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const { t } = useTranslation();
  const [loggingOut, setLoggingOut] = useState(false);

  async function onLogout() {
    const ok = await Modal.confirm(
      t('settingsAccount.logout'),
      t('settingsAccount.logoutConfirm'),
      { confirmText: t('common.logout'), destructive: true },
    );
    if (!ok) return;
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <Page>
      <Header title={t('settings.title')} />
      <ItemList>
        <ItemGroup title={t('settings.groupGeneral')}>
          <Item
            title={t('settings.appearance')}
            subtitle={t('settings.appearanceSubtitle')}
            left={<Palette size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/appearance')}
          />
          <Item
            title={t('settings.account')}
            subtitle={t('settings.accountSubtitle')}
            left={<User size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/account')}
          />
          <Item
            title={t('notifications.title')}
            subtitle={t('notifications.settingsSubtitle')}
            left={<Bell size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/notifications')}
          />
          <Item
            title={t('settingsVoice.title')}
            subtitle={t('settingsVoice.subtitle')}
            left={<Volume2 size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/voice')}
          />
        </ItemGroup>

        <ItemGroup title={t('settings.groupAgents')}>
          <Item
            title={t('accounts.pageTitle')}
            subtitle={t('accounts.overviewSubtitle')}
            left={<Cpu size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate(`/settings/${MODELS_ACCOUNTS_PATH}`)}
          />
          <Item
            title={t('settingsMainAgent.title')}
            subtitle={t('settingsMainAgent.subtitle')}
            left={<Bot size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/main-agent')}
          />
          <Item
            title={t('settings.globalContext')}
            subtitle={t('settings.globalContextSubtitle')}
            left={<BookMarked size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/context')}
          />
          <Item
            title={t('settingsSnippets.navTitle')}
            subtitle={t('settingsSnippets.navSubtitle')}
            left={<Bookmark size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/snippets')}
          />
        </ItemGroup>

        <ItemGroup title={t('settings.groupIntegrations')}>
          <Item
            title={t('settings.browser')}
            subtitle={t('settings.browserSubtitle')}
            left={<Globe size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/browser')}
          />
          <Item
            title={t('settingsMachines.title')}
            subtitle={t('settingsMachines.subtitle')}
            left={<HardDrive size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/machines')}
          />
          <Item
            title={t('settingsChannels.title')}
            subtitle={t('settingsChannels.subtitle')}
            left={<Cable size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/channels')}
          />
          <PluginsOverviewItem />
          <Item
            title={t('share.settings.title')}
            subtitle={t('share.settings.subtitle')}
            left={<Share2 size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/shared')}
          />
        </ItemGroup>

        <ItemGroup title={t('settings.groupSystem')}>
          <Item
            title={t('settings.usage')}
            subtitle={t('settings.usageSubtitle')}
            left={<BarChart3 size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/usage')}
          />
          <Item
            title={t('diagnostics.title')}
            subtitle={t('diagnostics.subtitle')}
            left={<Stethoscope size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/diagnostics')}
          />
          <Item
            title={t('feedback.title')}
            subtitle={t('feedback.subtitle')}
            left={<MessageSquareHeart size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/feedback')}
          />
          <Item
            title={t('settings.about')}
            subtitle={`${t('credit.builtBy')} · ${shortBuildId(__APP_VERSION__)}`}
            left={<Info size={18} />}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/settings/about')}
          />
          <Item
            title={t('settings.help')}
            subtitle={t('settings.helpSubtitle')}
            left={<BookOpen size={18} />}
            right={<ExternalLink size={14} />}
            onClick={() => navigate('/help')}
          />
          <Item
            title={t('settings.whatsNew')}
            subtitle={t('settings.whatsNewSubtitle')}
            left={<FileText size={18} />}
            right={<ExternalLink size={14} />}
            onClick={() => navigate('/changelog')}
          />
        </ItemGroup>

        <ItemGroup title={t('settingsAccount.dangerZone')}>
          <Item
            title={t('settingsAccount.logout')}
            subtitle={t('settingsAccount.logoutSubtitle')}
            left={<LogOut size={18} />}
            destructive
            onClick={onLogout}
            loading={loggingOut}
          />
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Appearance
// ===================================================================

function Appearance() {
  const { t, setLanguage, useDeviceLanguage } = useTranslation();
  const { preference, setPreference } = useTheme();
  // NOTE: wired to `showLineNumbersInToolViews` — the key ToolView actually
  // reads. (The legacy `showLineNumbers` schema key has no web consumer.)
  const [showLineNumbers, setShowLineNumbers] = useSettingMutable('showLineNumbersInToolViews');
  // Consumed by DiffView on coarse-pointer (touch) devices only — desktop
  // diffs always use horizontal scroll (see DiffView for why).
  const [wrapDiffLines, setWrapDiffLines] = useSettingMutable('wrapLinesInDiffs');
  // B-582: device-local chat type scale (ui/chatTextSize.ts), not synced.
  const [chatTextSize, setChatTextSize] = useChatTextSize();
  // B-720: device-local switch for every AsciiField backdrop (ui/asciiField).
  const [backgroundMotion, setBackgroundMotion] = useChatMotion();
  const [preferredLanguage, setPreferredLanguage] = useSettingMutable('preferredLanguage');
  // device-local: what `/` shows when nothing is open (empty detail vs board)
  const [homeView, setHomeView] = useLocalSettingMutable('homeView');
  const [happyBotEntryVisible, setHappyBotEntryVisible] = useLocalSettingMutable('happyBotEntryVisible');
  const teamCopy = useTeamNavigationCopy();
  // device-local: the two ⌘W close guards (in-app confirm / browser leave-site
  // dialog). Separate switches — different mechanisms, different annoyance.
  const [closeViewConfirm, setCloseViewConfirm] = useLocalSettingMutable('closeViewConfirm');
  const [closeTabWarning, setCloseTabWarning] = useLocalSettingMutable('closeTabWarning');
  const [workbenchTabsPersonal, setWorkbenchTabsPersonal] = useLocalSettingMutable('workbenchTabsPersonal');
  const [workbenchTabsOrg, setWorkbenchTabsOrg] = useLocalSettingMutable('workbenchTabsOrg');
  const [showTurnDiffSummary, setShowTurnDiffSummary] = useLocalSettingMutable('showTurnDiffSummary');
  // B-588: one-time feature tips are device-local; this brings them all back.
  const toast = useToast();

  const themeOpts: { key: 'system' | 'dark' | 'light'; label: string; desc: string }[] = [
    {
      key: 'system',
      label: t('settingsAppearance.themeOptions.adaptive'),
      desc: t('settingsAppearance.themeDescriptions.adaptive'),
    },
    {
      key: 'light',
      label: t('settingsAppearance.themeOptions.light'),
      desc: t('settingsAppearance.themeDescriptions.light'),
    },
    {
      key: 'dark',
      label: t('settingsAppearance.themeOptions.dark'),
      desc: t('settingsAppearance.themeDescriptions.dark'),
    },
  ];

  const langCodes = Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];

  function pickLanguage(code: SupportedLanguage | null) {
    // Persist the synced preference AND flip the live in-memory language so the
    // UI updates instantly — no app restart needed on web.
    setPreferredLanguage(code);
    if (code) setLanguage(code);
    else useDeviceLanguage();
  }

  return (
    <Page>
      <Header
        title={t('settings.appearance')}
        subtitle={t('settings.appearanceSubtitle')}
      />
      <ItemList>
        <ItemGroup
          settingId="appearance.theme"
          title={t('settingsAppearance.theme')}
          footer={t('settingsAppearance.themeDescription')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">{themeOpts.find((o) => o.key === preference)?.label}</span>
              <span className="vh-item__subtitle">{themeOpts.find((o) => o.key === preference)?.desc}</span>
            </div>
            <div className="set-control-row__control">
              <Segmented
                label={t('settingsAppearance.theme')}
                value={preference}
                onChange={setPreference}
                options={themeOpts.map((o) => ({ value: o.key, label: o.label }))}
              />
            </div>
          </div>
        </ItemGroup>

        <ItemGroup
          settingId="appearance.chatTextSize"
          title={t('settingsAppearance.chatTextSize')}
          footer={t('settingsAppearance.chatTextSizeDescription')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">{t(`settingsAppearance.chatTextSizeOptions.${chatTextSize}`)}</span>
              <span className="vh-item__detail">{`${Math.round(CHAT_TEXT_SCALE[chatTextSize] * 100)}%`}</span>
            </div>
            <div className="set-control-row__control">
              <Segmented
                label={t('settingsAppearance.chatTextSize')}
                value={chatTextSize}
                onChange={setChatTextSize}
                options={CHAT_TEXT_SIZES.map((size) => ({
                  value: size,
                  label: t(`settingsAppearance.chatTextSizeOptions.${size}`),
                }))}
              />
            </div>
          </div>
        </ItemGroup>

        <ItemGroup title={t('settingsAppearance.backgroundMotion')}>
          <Item
            settingId="appearance.backgroundMotion"
            title={t('settingsAppearance.backgroundMotion')}
            subtitle={t('settingsAppearance.backgroundMotionDescription')}
            right={<Toggle checked={backgroundMotion} onChange={setBackgroundMotion} label={t('settingsAppearance.backgroundMotion')} />}
          />
        </ItemGroup>

        <ItemGroup title={teamCopy.title}><Item settingId="appearance.teamsEntry" title={teamCopy.show} subtitle={teamCopy.hint} right={<Toggle checked={happyBotEntryVisible} onChange={setHappyBotEntryVisible} />} /></ItemGroup>

        <ItemGroup
          settingId="appearance.homeView"
          title={t('settingsAppearance.homeView')}
          footer={t('settingsAppearance.homeViewDescription')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">{t(`settingsAppearance.homeViewOptions.${homeView}`)}</span>
              <span className="vh-item__subtitle">{t(`settingsAppearance.homeViewDescriptions.${homeView}`)}</span>
            </div>
            <div className="set-control-row__control">
              <Segmented
                label={t('settingsAppearance.homeView')}
                value={homeView}
                onChange={setHomeView}
                options={(['normal', 'board'] as const).map((v) => ({
                  value: v,
                  label: t(`settingsAppearance.homeViewOptions.${v}`),
                }))}
              />
            </div>
          </div>
        </ItemGroup>

        <ItemGroup
          title={t('settingsAppearance.workbenchTabs')}
          footer={t('settingsAppearance.workbenchTabsDescription')}
        >
          <Item
            settingId="appearance.workbenchTabsPersonal"
            title={t('settingsAppearance.workbenchTabsPersonal')}
            subtitle={t('settingsAppearance.workbenchTabsPersonalDescription')}
            right={
              <Toggle
                checked={workbenchTabsPersonal}
                onChange={setWorkbenchTabsPersonal}
                label={t('settingsAppearance.workbenchTabsPersonal')}
              />
            }
          />
          <Item
            settingId="appearance.workbenchTabsOrg"
            title={t('settingsAppearance.workbenchTabsOrg')}
            subtitle={t('settingsAppearance.workbenchTabsOrgDescription')}
            right={
              <Toggle
                checked={workbenchTabsOrg}
                onChange={setWorkbenchTabsOrg}
                label={t('settingsAppearance.workbenchTabsOrg')}
              />
            }
          />
        </ItemGroup>

        <ItemGroup
          title={t('settingsAppearance.closeGuard')}
          footer={t('settingsAppearance.closeGuardDescription')}
        >
          <Item
            settingId="appearance.closeViewConfirm"
            title={t('settingsAppearance.closeViewConfirm')}
            subtitle={t('settingsAppearance.closeViewConfirmDescription')}
            right={
              <Toggle
                checked={closeViewConfirm}
                onChange={setCloseViewConfirm}
                label={t('settingsAppearance.closeViewConfirm')}
              />
            }
          />
          <Item
            settingId="appearance.closeTabWarning"
            title={t('settingsAppearance.closeTabWarning')}
            subtitle={t('settingsAppearance.closeTabWarningDescription')}
            right={
              <Toggle
                checked={closeTabWarning}
                onChange={setCloseTabWarning}
                label={t('settingsAppearance.closeTabWarning')}
              />
            }
          />
        </ItemGroup>

        {/* Task Board V2 — LLM analysis is a DAEMON-side opt-in; the synced
            settings blob is client-side encrypted and the CLI can't read it,
            so there is deliberately no toggle here — only the pointer. */}
        <ItemGroup
          settingId="appearance.boardLlm"
          title={t('settingsAppearance.boardLlm')}
          footer={t('settingsAppearance.boardLlmDescription')}
        >
          <Item
            title={t('settingsAppearance.boardLlmHowTo')}
            subtitle={t('settingsAppearance.boardLlmHowToDetail')}
          />
        </ItemGroup>

        <ItemGroup
          settingId="appearance.language"
          title={t('settingsLanguage.title')}
          footer={t('settingsLanguage.description')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">
                {preferredLanguage && SUPPORTED_LANGUAGES[preferredLanguage as SupportedLanguage]
                  ? SUPPORTED_LANGUAGES[preferredLanguage as SupportedLanguage].nativeName
                  : t('settingsLanguage.automatic')}
              </span>
              <span className="vh-item__subtitle">
                {preferredLanguage && SUPPORTED_LANGUAGES[preferredLanguage as SupportedLanguage]
                  ? SUPPORTED_LANGUAGES[preferredLanguage as SupportedLanguage].englishName
                  : t('settingsLanguage.automaticSubtitle')}
              </span>
            </div>
            <div className="set-control-row__control set-picker-wrap">
              <SelectMenu
                label={t('settingsLanguage.title')}
                variant="soft"
                size="sm"
                align="end"
                value={preferredLanguage ?? '__auto__'}
                onChange={(v) => pickLanguage(v === '__auto__' ? null : (v as SupportedLanguage))}
                options={[
                  {
                    value: '__auto__',
                    label: t('settingsLanguage.automatic'),
                    description: t('settingsLanguage.automaticSubtitle'),
                  },
                  ...langCodes.map((code) => ({
                    value: code,
                    label: SUPPORTED_LANGUAGES[code].nativeName,
                    description: SUPPORTED_LANGUAGES[code].englishName,
                    meta: code,
                  })),
                ]}
              />
            </div>
          </div>
        </ItemGroup>

        <ItemGroup
          title={t('settingsAppearance.display')}
          footer={t('settingsAppearance.displayDescription')}
        >
          <Item
            settingId="appearance.lineNumbers"
            title={t('settingsAppearance.showLineNumbersInDiffs')}
            subtitle={t('settingsAppearance.showLineNumbersInDiffsDescription')}
            right={
              <Toggle
                checked={showLineNumbers}
                onChange={setShowLineNumbers}
                label={t('settingsAppearance.showLineNumbersInDiffs')}
              />
            }
          />
          <Item
            settingId="appearance.wrapDiff"
            title={t('settingsAppearance.wrapLinesInDiffs')}
            subtitle={t('settingsAppearance.wrapLinesInDiffsDescription')}
            right={
              <Toggle
                checked={wrapDiffLines}
                onChange={setWrapDiffLines}
                label={t('settingsAppearance.wrapLinesInDiffs')}
              />
            }
          />
          <Item
            settingId="appearance.turnDiffSummary"
            title={t('settingsAppearance.showTurnDiffSummary')}
            subtitle={t('settingsAppearance.showTurnDiffSummaryDescription')}
            right={
              <Toggle
                checked={showTurnDiffSummary}
                onChange={setShowTurnDiffSummary}
                label={t('settingsAppearance.showTurnDiffSummary')}
              />
            }
          />
        </ItemGroup>

        <ItemGroup title={t('featureTips.groupTitle')}>
          <Item
            settingId="appearance.featureTips"
            title={t('featureTips.resetTitle')}
            subtitle={t('featureTips.resetDescription')}
            onClick={() => {
              resetFeatureTips();
              toast.success(t('featureTips.resetDone'));
            }}
          />
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Account
// ===================================================================

function Account() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { logout, credentials } = useAuth();
  const toast = useToast();
  const profile = useProfile();
  const [passwordLoginEnabled, setPasswordLoginEnabled] = useState<boolean | null>(null);
  const [emailOtpEnabled, setEmailOtpEnabled] = useState<boolean | null>(null);
  const [googleLoginEnabled, setGoogleLoginEnabled] = useState<boolean | null>(null);
  const [authConfigError, setAuthConfigError] = useState(false);
  const [loginMethods, setLoginMethods] = useState<AccountLoginMethods | null>(null);
  const [loginMethodsError, setLoginMethodsError] = useState(false);
  const [loginMethodsReload, setLoginMethodsReload] = useState(0);
  const [authConfigReload, setAuthConfigReload] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoginMethods(null);
    setLoginMethodsError(false);
    setAuthConfigError(false);
    setPasswordLoginEnabled(null);
    setEmailOtpEnabled(null);
    setGoogleLoginEnabled(null);
    void loadPublicAuthConfig().then((config) => {
      if (cancelled) return;
      if (!config) {
        setAuthConfigError(true);
        return;
      }
      setPasswordLoginEnabled(config.passwordLoginEnabled !== false);
      setEmailOtpEnabled(config.emailOtpEnabled === true);
      setGoogleLoginEnabled(!!config.googleClientId);
    });
    if (credentials) {
      void loadAccountLoginMethods(credentials).then((methods) => {
        if (!cancelled) setLoginMethods(methods);
      }).catch(() => {
        if (!cancelled) setLoginMethodsError(true);
      });
    }
    return () => { cancelled = true; };
  }, [credentials, loginMethodsReload, authConfigReload]);

  const displayName = getDisplayName(profile);
  const serverInfo = getServerInfo();

  async function onDisconnectGithub() {
    if (!credentials) return;
    const ok = await Modal.confirm(
      t('modals.disconnectGithub'),
      t('modals.disconnectGithubConfirm'),
      { confirmText: t('modals.disconnect'), destructive: true },
    );
    if (!ok) return;
    setBusyAction('github');
    try {
      await disconnectGitHub(credentials);
      await sync.refreshProfile();
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setBusyAction(null);
    }
  }

  async function onDisconnectService(service: string) {
    if (!credentials) return;
    const ok = await Modal.confirm(
      t('modals.disconnectService', { service }),
      t('modals.disconnectServiceConfirm', { service }),
      { confirmText: t('modals.disconnect'), destructive: true },
    );
    if (!ok) return;
    setBusyAction(`service:${service}`);
    try {
      await disconnectService(credentials, service);
      await sync.refreshProfile();
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setBusyAction(null);
    }
  }

  async function onLogout() {
    const ok = await Modal.confirm(
      t('settingsAccount.logout'),
      t('settingsAccount.logoutConfirm'),
      { confirmText: t('common.logout'), destructive: true },
    );
    if (!ok) return;
    setBusyAction('logout');
    try {
      await logout();
    } finally {
      setBusyAction(null);
    }
  }

  const otherServices = (profile.connectedServices ?? []).filter((s) => s !== 'github');
  const emailState = accountIdentityState({
    methodsLoaded: loginMethods !== null,
    methodsError: loginMethodsError,
    connected: !!loginMethods?.email,
    configEnabled: emailOtpEnabled,
    configError: authConfigError,
  });
  const googleState = accountIdentityState({
    methodsLoaded: loginMethods !== null,
    methodsError: loginMethodsError,
    connected: loginMethods?.google.connected === true,
    configEnabled: googleLoginEnabled,
    configError: authConfigError,
  });

  function identityAction(state: AccountIdentityState, linkPath: string) {
    const action = accountIdentityAction(state);
    if (action === 'retry-methods') return () => setLoginMethodsReload((value) => value + 1);
    if (action === 'retry-config') return () => setAuthConfigReload((value) => value + 1);
    if (action === 'link') return () => navigate(linkPath);
    return undefined;
  }

  function emailSubtitle() {
    if (emailState === 'methods-loading') return t('common.loading');
    if (emailState === 'methods-error') return t('settingsAccount.loginMethodsUnavailable');
    if (emailState === 'linked-config-loading') return t('settingsAccount.emailLinkedChecking', { email: loginMethods!.email! });
    if (emailState === 'linked-config-error') return t('settingsAccount.emailLinkedConfigUnknown', { email: loginMethods!.email! });
    if (emailState === 'linked-disabled') return t('settingsAccount.emailLinkedUnavailable', { email: loginMethods!.email! });
    if (emailState === 'linked-enabled') return loginMethods!.email!;
    if (emailState === 'unlinked-config-loading') return t('common.loading');
    if (emailState === 'unlinked-config-error') return t('settingsAccount.authConfigUnavailable');
    return emailState === 'unlinked-enabled' ? t('settingsAccount.emailNotLinked') : t('settingsAccount.emailUnavailable');
  }

  function googleSubtitle() {
    const identity = loginMethods?.google.email ?? t('settingsAccount.googleConnected');
    if (googleState === 'methods-loading') return t('common.loading');
    if (googleState === 'methods-error') return t('settingsAccount.loginMethodsUnavailable');
    if (googleState === 'linked-config-loading') return t('settingsAccount.googleLinkedChecking', { email: identity });
    if (googleState === 'linked-config-error') return t('settingsAccount.googleLinkedConfigUnknown', { email: identity });
    if (googleState === 'linked-disabled') return t('settingsAccount.googleLinkedUnavailable', { email: identity });
    if (googleState === 'linked-enabled') return identity;
    if (googleState === 'unlinked-config-loading') return t('common.loading');
    if (googleState === 'unlinked-config-error') return t('settingsAccount.authConfigUnavailable');
    return googleState === 'unlinked-enabled' ? t('settingsAccount.googleNotLinked') : t('settingsAccount.googleUnavailable');
  }

  return (
    <Page>
      <Header
        title={t('settings.account')}
        subtitle={t('settings.accountSubtitle')}
      />
      <ItemList>
        <ItemGroup title={t('settingsAccount.accountInformation')}>
          <Item
            title={t('settingsAccount.status')}
            right={
              <Badge tone={credentials ? 'live' : 'muted'}>
                {credentials ? t('settingsAccount.statusActive') : t('settingsAccount.statusNotAuthenticated')}
              </Badge>
            }
          />
          {profile.id && (
            <Item
              title={t('settingsAccount.publicId')}
              detail={profile.id}
              right={<CopyButton text={profile.id} label={t('common.copy')} />}
            />
          )}
          <Item
            settingId="account.emailLogin"
            title={t('settingsAccount.emailLogin')}
            subtitle={emailSubtitle()}
            right={accountIdentityAction(emailState) ? <ChevronRight size={16} /> : undefined}
            onClick={identityAction(emailState, '/settings/email')}
          />
          <Item
            settingId="account.googleLogin"
            title={t('settingsAccount.googleLogin')}
            subtitle={googleSubtitle()}
            right={accountIdentityAction(googleState) ? <ChevronRight size={16} /> : undefined}
            onClick={identityAction(googleState, '/settings/google')}
          />
          {(passwordLoginEnabled === true || passwordLoginEnabled === null) && <Item
            settingId="account.password"
            title={t('settingsAccount.password')}
            subtitle={authConfigError ? t('settingsAccount.authConfigUnavailable') : passwordLoginEnabled === null ? t('common.loading') : t('settingsAccount.passwordChange')}
            right={(authConfigError || passwordLoginEnabled === true) ? <ChevronRight size={16} /> : undefined}
            onClick={authConfigError ? () => setAuthConfigReload((value) => value + 1) : passwordLoginEnabled === true ? () => navigate('/settings/password') : undefined}
          />}
          <Item settingId="account.server" title={t('settingsAccount.server')} detail={serverInfo.hostname} />
        </ItemGroup>

        <ItemGroup title={t('settingsAccount.profile')}>
            <Item
              settingId="account.profile"
              title={t('settingsProfile.title')}
              subtitle={[displayName, profile.username ? `@${profile.username}` : null].filter(Boolean).join(' · ') || t('settingsProfile.notSet')}
              right={<ChevronRight size={16} />}
              onClick={() => navigate('/settings/profile')}
            />
            {profile.github && (
              <Item
                title={t('settingsAccount.github')}
                subtitle={t('settings.githubConnected', { login: profile.github.login })}
                left={<Github size={18} />}
                right={
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busyAction === 'github'}
                    onClick={onDisconnectGithub}
                  >
                    {t('modals.disconnect')}
                  </Button>
                }
              />
            )}
            {otherServices.map((s) => (
              <Item
                key={s}
                title={s}
                left={<ServerIcon size={18} />}
                right={
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busyAction === `service:${s}`}
                    onClick={() => onDisconnectService(s)}
                  >
                    {t('modals.disconnect')}
                  </Button>
                }
              />
            ))}
          </ItemGroup>

        <ItemGroup title={t('settingsAccount.dangerZone')}>
          <Item
            settingId="account.logout"
            title={t('settingsAccount.logout')}
            subtitle={t('settingsAccount.logoutSubtitle')}
            left={<LogOut size={18} />}
            destructive
            onClick={onLogout}
            loading={busyAction === 'logout'}
          />
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Email identity
// ===================================================================

function EmailIdentity() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { credentials, logout } = useAuth();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const normalizedEmail = email.trim().toLowerCase();
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
  const { remainingSeconds, resendSeconds } = emailOtpTiming(now, sentAt, expiresAt);

  useEffect(() => {
    if (!challengeId) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [challengeId]);

  function messageFor(errorValue: unknown) {
    if (!(errorValue instanceof CloudAuthError)) return t('emailAuth.network');
    if (errorValue.code === 'invalid-email-code') return t('emailAuth.invalidCode');
    if (errorValue.code === 'email-identity-in-use') return t('emailLink.inUse');
    if (errorValue.code === 'reauth-required') return t('emailLink.reauthRequired');
    if (errorValue.code === 'invalid-account-secret') return t('emailLink.invalidAccount');
    if (errorValue.code === 'email-delivery-unavailable') return t('emailAuth.deliveryUnavailable');
    if (errorValue.code === 'email-not-configured') return t('emailAuth.notConfigured');
    if (errorValue.code === 'rate-limited') return rateLimitedMessage(t, errorValue.retryAfterSeconds);
    return t('emailAuth.network');
  }

  async function sendCode() {
    if (!emailValid) { setError(t('emailAuth.invalidEmail')); return; }
    setBusy(true);
    setError(null);
    setNeedsReauth(false);
    try {
      const challenge = await requestEmailLoginCode(normalizedEmail);
      setChallengeId(challenge.challengeId);
      setExpiresAt(Date.parse(challenge.expiresAt));
      setSentAt(Date.now());
      setNow(Date.now());
      setCode('');
    } catch (errorValue) {
      setError(messageFor(errorValue));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!challengeId) { await sendCode(); return; }
    if (!credentials) { setError(t('emailLink.reauthRequired')); return; }
    if (remainingSeconds === 0) { setError(t('emailAuth.expired')); return; }
    if (!/^\d{6}$/.test(code)) { setError(t('emailAuth.invalidCode')); return; }
    setBusy(true);
    setError(null);
    try {
      try {
        await linkEmailIdentity(normalizedEmail, challengeId, code, credentials);
      } catch (errorValue) {
        if (!(errorValue instanceof CloudAuthError) || errorValue.code !== 'reauth-required') throw errorValue;
        const refreshed = await refreshCloudLogin(credentials);
        await linkEmailIdentity(normalizedEmail, challengeId, code, refreshed);
      }
      toast.success(t('emailLink.success'));
      navigate('/settings/account');
    } catch (errorValue) {
      setNeedsReauth(errorValue instanceof CloudAuthError && errorValue.code === 'reauth-required');
      setError(messageFor(errorValue));
    } finally {
      setBusy(false);
    }
  }

  return <Page>
    <Header title={t('emailLink.title')} subtitle={t('emailLink.subtitle')} />
    <div className="set-note">{t('emailLink.securityNote')}</div>
    <form className="set-editor" onSubmit={submit}>
      {!challengeId ? <Input
        label={t('emailAuth.email')}
        type="email"
        autoFocus
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        placeholder={t('emailAuth.emailPlaceholder')}
        error={error}
      /> : <>
        <div className="set-email-status">
          <span role="status">{t('emailAuth.sent', { email: normalizedEmail })}</span>
          <span>{remainingSeconds > 0 ? t('emailAuth.expiresIn', { seconds: remainingSeconds }) : t('emailAuth.expired')}</span>
        </div>
        <Input
          label={t('emailAuth.code')}
          autoFocus
          autoComplete="one-time-code"
          inputMode="numeric"
          maxLength={6}
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder={t('emailAuth.codePlaceholder')}
          error={error}
        />
      </>}
      <Button type="submit" variant="primary" fullWidth loading={busy} disabled={busy || (!challengeId ? !emailValid : code.length !== 6 || remainingSeconds === 0)}>
        {challengeId ? t('emailLink.verifyAndLink') : t('emailAuth.sendCode')}
      </Button>
      {challengeId && <div className="set-email-actions">
        <Button type="button" variant="ghost" size="sm" disabled={busy || resendSeconds > 0} onClick={() => void sendCode()}>
          {resendSeconds > 0 ? t('emailAuth.resendIn', { seconds: resendSeconds }) : t('emailAuth.resend')}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setChallengeId(null); setExpiresAt(null); setCode(''); setError(null); }}>
          {t('emailAuth.changeEmail')}
        </Button>
      </div>}
      {needsReauth && <Button type="button" variant="secondary" fullWidth onClick={() => {
        persistAuthReturnTarget({ pathname: '/settings/email', search: '', hash: '' });
        void logout();
      }}>
        {t('emailLink.signOutAndReauth')}
      </Button>}
    </form>
  </Page>;
}

// ===================================================================
// Google identity
// ===================================================================

function GoogleIdentity() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { credentials, logout } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  function messageFor(errorValue: unknown) {
    if (!(errorValue instanceof CloudAuthError)) return t('googleLink.network');
    if (errorValue.code === 'google-identity-in-use') return t('googleLink.inUse');
    if (errorValue.code === 'reauth-required') return t('googleLink.reauthRequired');
    if (errorValue.code === 'invalid-account-secret') return t('googleLink.invalidAccount');
    if (errorValue.code === 'origin-not-allowed') return t('googleLink.originNotAllowed');
    if (errorValue.code === 'google-not-configured') return t('googleLink.notConfigured');
    if (errorValue.code === 'rate-limited') return rateLimitedMessage(t, errorValue.retryAfterSeconds);
    if (errorValue.code === 'invalid-credential') return t('googleLink.invalidCredential');
    return t('googleLink.network');
  }

  async function onCredential(credential: string, nonce: string) {
    if (!credentials || busy) return;
    setBusy(true);
    setError(null);
    setNeedsReauth(false);
    try {
      try {
        await linkGoogleIdentity(credential, nonce, credentials);
      } catch (errorValue) {
        if (!(errorValue instanceof CloudAuthError) || errorValue.code !== 'reauth-required') throw errorValue;
        const refreshed = await refreshCloudLogin(credentials);
        await linkGoogleIdentity(credential, nonce, refreshed);
      }
      toast.success(t('googleLink.success'));
      navigate('/settings/account');
    } catch (errorValue) {
      const reauth = errorValue instanceof CloudAuthError && errorValue.code === 'reauth-required';
      setNeedsReauth(reauth);
      setError(messageFor(errorValue));
    } finally {
      setBusy(false);
    }
  }

  return <Page>
    <Header title={t('googleLink.title')} subtitle={t('googleLink.subtitle')} />
    <div className="set-note">{t('googleLink.securityNote')}</div>
    <div className="set-editor">
      <GoogleLoginButton
        required
        disabled={busy || !credentials}
        retryLabel={t('common.retry')}
        unavailableLabel={t('googleLink.unavailable')}
        loadingLabel={t('googleLink.loading')}
        onCredential={onCredential}
      />
      {busy && <div className="set-google-status" role="status"><Spinner size={16} />{t('googleLink.linking')}</div>}
      {error && <div className="set-google-error" role="alert">{error}</div>}
      {needsReauth && <Button type="button" variant="secondary" fullWidth onClick={() => {
        persistAuthReturnTarget({ pathname: '/settings/google', search: '', hash: '' });
        void logout();
      }}>
        {t('emailLink.signOutAndReauth')}
      </Button>}
    </div>
  </Page>;
}

// ===================================================================
// Agents
// ===================================================================

function AgentField({
  label,
  options,
  resolvedValue,
  override,
  codeDefault,
  onPick,
  followLatest,
  defaultSuffix,
  moreKeys,
}: {
  label: string;
  options: ModeOption[];
  resolvedValue: string | null;
  /** the user's explicit override key, or undefined when using the code default */
  override: string | undefined;
  codeDefault: string | null;
  onPick: (value: string | null) => void;
  /** B-844b: the code default is "follow latest" — what it runs on each machine
   *  (resolved like a send from that machine's newest session) and the
   *  account-level summary of those. */
  followLatest?: { summary: FollowLatestState | { kind: 'varies' }; machines: MachineFollowLatest[] };
  /** Replaces 「（默认）」 when the value is not the plain code default (B-849a: review-first). */
  defaultSuffix?: string;
  /** B-849a: older versions and aliases, listed behind 「更多模型」. */
  moreKeys?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const current = options.find((o) => o.key === resolvedValue);
  const nameOf = (key: string) => options.find((o) => o.key === key)?.name ?? key;
  const stateValue = (state: FollowLatestState | { kind: 'varies' }, short: boolean) => {
    switch (state.kind) {
      case 'latest': return short ? nameOf(state.model) : t('settingsAgents.followLatestValue', { model: nameOf(state.model) });
      case 'machineConfig': return t('settingsAgents.followMachineConfigValue', { model: nameOf(state.model) });
      case 'machineDefault': return t('settingsAgents.followLatestUpgradeCliValue');
      case 'dependsOnMachine': return t('settingsAgents.followLatestDependsValue');
      case 'varies': return t('settingsAgents.followLatestVariesValue');
    }
  };
  const followSubtitle = followLatest
    ? (followLatest.machines.length === 0
      ? t('settingsAgents.followLatestNoMachine')
      : t('settingsAgents.followLatestByMachine', {
        list: followLatest.machines.map((entry) => t('settingsAgents.machineEntry', { machine: entry.label, value: stateValue(entry.state, true) })).join(t('settingsAgents.machineListSeparator')),
      }))
    : undefined;

  const displayLabel = followLatest
    ? (override
      ? t('settingsAgents.pinnedTo', { model: current?.name ?? override })
      : stateValue(followLatest.summary, false))
    : `${current?.name ?? resolvedValue ?? t('settingsAgents.useCodeDefault')}${!override ? (defaultSuffix ?? t('settingsAgents.codeDefaultSuffix')) : ''}`;

  const moreGroupLabel = t('session.chat.modelPicker.more');
  const defaultDesc = followLatest
    ? followSubtitle
    : resolvedValue && !override
      ? options.find((o) => o.key === resolvedValue)?.name ?? resolvedValue
      : codeDefault
        ? options.find((o) => o.key === codeDefault)?.name ?? codeDefault
        : undefined;

  const pickerOptions = [
    {
      value: '__code_default__',
      label: followLatest ? t('settingsAgents.followLatest') : t('settingsAgents.useCodeDefault'),
      description: defaultDesc,
    },
    ...options
      .filter((o) => !moreKeys?.has(o.key))
      .map((o) => ({
        value: o.key,
        label: o.name,
        description: o.description ?? undefined,
        meta: o.key === 'default' ? undefined : o.key,
        keywords: o.key,
      })),
    ...options
      .filter((o) => moreKeys?.has(o.key))
      .map((o) => ({
        value: o.key,
        label: o.name,
        description: o.description ?? undefined,
        meta: o.key === 'default' ? undefined : o.key,
        group: moreGroupLabel,
        keywords: o.key,
      })),
  ];

  return (
    <Item
      title={label}
      right={
        <div className="set-picker-wrap">
          <Combobox
            label={label}
            variant="soft"
            size="sm"
            align="end"
            value={override ?? '__code_default__'}
            onChange={(v) => onPick(v === '__code_default__' ? null : v)}
            options={pickerOptions}
            renderValue={() => <span className="vh-select-value">{displayLabel}</span>}
          />
        </div>
      }
    />
  );
}

/** Which agent the quick "+" flow spawns. */
function NewSessionAgentField({
  value,
  onPick,
}: {
  value: AgentKey;
  onPick: (agent: AgentKey) => void;
}) {
  const { t } = useTranslation();
  return (
    <Item
      settingId="agents.defaultAgent"
      title={t('settingsAgents.defaultAgent')}
      right={
        <div className="set-picker-wrap">
          <SelectMenu
            label={t('settingsAgents.defaultAgent')}
            variant="soft"
            size="sm"
            align="end"
            value={value}
            onChange={(v) => onPick(v as AgentKey)}
            options={agentKeys.map((a) => ({
              value: a,
              label: sessionAgentLabel(a, a),
            }))}
          />
        </div>
      }
    />
  );
}

/**
 * B-850c: Settings → 模型与账号 — the former 「智能体默认设置」 (account-level
 * new-session defaults, below) and 「模型与 Provider」 (per machine, now with
 * its accounts) on one page. The old paths redirect here (SettingsRedirect).
 */
function ModelsAndAccounts() {
  const { t } = useTranslation();
  const toast = useToast();
  const [, setOverrides] = useSettingMutable('agentDefaultOverrides');
  async function clearAll() {
    const ok = await Modal.confirm(
      t('settingsAgents.clearOverrides'),
      t('settingsAgents.clearOverridesConfirm'),
      { confirmText: t('common.reset'), destructive: true },
    );
    if (!ok) return;
    setOverrides({});
    toast.success(t('settingsAgents.cleared'));
  }
  return (
    <Page>
      <Header
        title={t('accounts.pageTitle')}
        subtitle={t('accounts.pageSubtitle')}
        right={
          <Button size="sm" variant="ghost" onClick={clearAll}>
            {t('settingsAgents.clearOverrides')}
          </Button>
        }
      />
      <ItemList>
        <AgentDefaults />
        <MachineModelsAndAccounts />
      </ItemList>
    </Page>
  );
}

function AgentDefaults() {
  const { t } = useTranslation();
  const [overrides, setOverrides] = useSettingMutable('agentDefaultOverrides');
  // Quick new-chat flow (sidebar "+" / palette): which agent it spawns, and
  // whether to always open the full options dialog instead.
  const [newSessionAgent, setNewSessionAgent] = useSettingMutable('newSessionAgent');
  const [alwaysAsk, setAlwaysAsk] = useSettingMutable('newSessionAlwaysAsk');
  const [reviewFirst, setReviewFirst] = useLocalSettingMutable('newSessionReviewFirst');
  const quickAgent = normalizeAgentKey(newSessionAgent);
  // B-370: pi's model list is whatever its sessions have published (no
  // hardcodable registry) — see sync/piModelOptions.ts.
  const allSessions = useAllSessions();
  const piModelOverride = getAgentDefaultOverrideValue(overrides, 'pi', 'modelMode');

  const translate = useCallback((k: SimpleTranslationKey) => t(k), []);
  const latestTable = useLatestModelTable();
  // B-844b: follow-latest is shown per machine, in a stable order (by label),
  // so the account value no longer flips with whichever machine started the
  // newest session.
  const allMachines = useAllMachines({ includeOffline: true });
  // B-978: pi's list is one catalog per machine like every other agent's — the
  // table each daemon reports (`pi --list-models`), else what its pi sessions
  // published — so the default is pickable on a machine that never ran pi.
  const piCatalogs = useMemo(() => collectRecentCatalogs(allSessions, 'pi', undefined, allMachines), [allSessions, allMachines]);
  const piModelOptions = useMemo(
    () => withPiDefaults(piCatalogs, [piModelOverride]),
    [piCatalogs, piModelOverride],
  );
  const machineList = useMemo(
    () => allMachines.map((machine) => ({ id: machine.id, label: machineLabel(machine) })).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    [allMachines],
  );

  function pick(agent: AgentKey, field: AgentDefaultField, value: string | null) {
    setOverrides(setAgentDefaultOverride(overrides, agent, field, value));
  }

  return (
    <>
        <ItemGroup
          title={t('settingsAgents.newSessions')}
          footer={t('settingsAgents.newSessionsFooter')}
        >
          <NewSessionAgentField value={quickAgent} onPick={(a) => setNewSessionAgent(a)} />
          <Item
            settingId="agents.alwaysAsk"
            title={t('settingsAgents.alwaysAsk')}
            subtitle={t('settingsAgents.alwaysAskDescription')}
            right={
              <Toggle
                checked={alwaysAsk === true}
                onChange={setAlwaysAsk}
                label={t('settingsAgents.alwaysAsk')}
              />
            }
          />
          <Item
            settingId="agents.reviewFirst"
            title={t('settingsFeatures.reviewChangesFirst')}
            subtitle={reviewFirst ? t('settingsFeatures.reviewChangesFirstEnabled') : t('settingsFeatures.reviewChangesFirstDisabled')}
            right={
              <Toggle
                checked={reviewFirst}
                onChange={setReviewFirst}
                label={t('settingsFeatures.reviewChangesFirst')}
              />
            }
          />
        </ItemGroup>
        {agentKeys.map((agent) => {
          const resolved = resolveAgentDefaultConfig(overrides, agent);
          const codeDefaults = resolveAgentDefaultConfig({}, agent);
          const permOptions = getHardcodedPermissionModes(agent, translate);
          // B-844: the live catalogs this agent's sessions published (one per
          // machine, newest first) join the code list and the latest table.
          const catalogs = agent === 'pi' ? piCatalogs : collectRecentCatalogs(allSessions, agent);
          // The raw `default` key is never shown: it is the machine default.
          const resolvedOf = (key: string) => catalogs.flatMap((catalog) => catalog.models ?? []).find((model) => model.code === key)?.resolvedModel ?? null;
          const modelOptions = localizeModelDescriptions(agent, localizeModelNames(agent, agent === 'pi' ? piModelOptions : getLauncherModelModes(agent, catalogs, translate, latestTable), t)
            .map((option) => option.key === 'default'
              ? { ...option, name: t('settingsAgents.machineDefault'), description: t(agent === 'claude' ? 'session.chat.machineDefaultModelDescription' : 'session.chat.machineDefaultModelDescriptionOther') }
              : option), { resolved: resolvedOf, keep: new Set(['default']), translate: t });
          const followsLatestByDefault = isLatestModelMode(codeDefaults.modelMode);
          const perMachine = followsLatestByDefault ? followLatestByMachine(latestTable, agent, allSessions, machineList) : [];
          const followSummary = summarizeFollowLatest(perMachine);
          const effectiveModel = isLatestModelMode(resolved.modelMode)
            ? (followSummary.kind === 'latest' ? followSummary.model : 'default')
            : resolved.modelMode;
          const savedEffort = getAgentDefaultOverrideValue(overrides, agent, 'effortLevel');
          // B-975b: Codex levels come from the machines' reported catalogs, as in the composer.
          const codexEffort = agent === 'codex' ? settingsCodexEffort({ modelMode: resolved.modelMode, catalogs, table: latestTable, saved: savedEffort }) : null;
          // B-977: the account-wide Codex 「上下文」 default, offered only for a model the machines report as able to run larger.
          const codexContext = agent === 'codex' ? settingsCodexContextOptions({
            modelMode: resolved.modelMode,
            catalogs,
            followedModelOf: (catalog) => {
              const followed = catalog ? followEntryModel(followLatestState(resolveLatestForAgent(latestTable, 'codex', catalog), true)) : null;
              return followed ?? catalog?.configuredModel ?? catalog?.defaultModelCode;
            },
          }) : null;
          const savedContext = getAgentDefaultOverrideValue(overrides, agent, 'contextMode');
          // B-978: pi levels only for a model a machine reported as reasoning;
          // otherwise 「默认」 alone, and the session's own levels apply once it runs.
          const piEffortCatalog = agent === 'pi'
            ? { thoughtLevels: piCatalogs.map((catalog) => piDraftThoughtLevels(catalog, effectiveModel)).find((levels) => levels.length > 0) ?? [] } as unknown as Parameters<typeof getEffortLevelsForModel>[2]
            : null;
          const effortOptions = namedEffortOptions(codexEffort?.levels ?? getEffortLevelsForModel(agent, effectiveModel, piEffortCatalog), t);
          // B-849a: the newest per family stays on top, older versions/aliases fold away.
          const overrideModel = getAgentDefaultOverrideValue(overrides, agent, 'modelMode');
          // QA26 P2-7: Settings has no 1M switch — everything off the top list (1M twins too) folds under 更多模型.
          const settingsLayout = layoutModelPicker(modelOptions, { flavor: agent, selectedKey: overrideModel, resolved: resolvedOf, runnable: runnableFromCatalogs(agent, catalogs) });
          const primaryKeys = new Set(settingsLayout.primary.map((option) => option.key));
          const moreKeys = new Set(modelOptions.filter((option) => !primaryKeys.has(option.key)).map((option) => option.key));
          // B-849a: with 「先审阅改动」 on, a new session starts in review mode — say so here too.
          const newSessionPermission = resolveNewSessionPermissionMode(overrides, agent, reviewFirst);
          const reviewFirstApplies = reviewFirst && getAgentDefaultOverrideValue(overrides, agent, 'permissionMode') === undefined && newSessionPermission !== codeDefaults.permissionMode;
          // The Codex wrapper starts every thread at medium; Claude Code's default
          // depends on the model and the machine's settings (see AgentInput).
          const autoEffort = autoEffortName(agent === 'codex' ? 'medium' : agent === 'agy' ? 'high' : null, t);
          return (
            <ItemGroup key={agent} settingId={`agents.${agent}`} title={sessionAgentLabel(agent, agent)}>
              {agent === 'openclaw' ? <Item title={t('session.chat.gatewayPermissions')} /> : <AgentField
                label={t('settingsAgents.permission')}
                options={permOptions}
                resolvedValue={newSessionPermission}
                override={getAgentDefaultOverrideValue(overrides, agent, 'permissionMode')}
                codeDefault={codeDefaults.permissionMode}
                defaultSuffix={reviewFirstApplies ? t('settingsAgents.reviewFirstSuffix') : undefined}
                onPick={(v) => pick(agent, 'permissionMode', v)}
              />}
              {modelOptions.length > 0 && (
                <AgentField
                  label={t('settingsAgents.model')}
                  options={modelOptions}
                  resolvedValue={effectiveModel}
                  override={getAgentDefaultOverrideValue(overrides, agent, 'modelMode')}
                  codeDefault={codeDefaults.modelMode}
                  onPick={(v) => pick(agent, 'modelMode', v)}
                  followLatest={followsLatestByDefault ? { summary: followSummary, machines: perMachine } : undefined}
                  moreKeys={moreKeys}
                />
              )}
              {codexContext && (
                <Item
                  title={t('session.chat.contextLabel')}
                  subtitle={<EffortSegments
                    labelHidden
                    className="set-effort"
                    label={t('session.chat.contextLabel')}
                    options={namedContextOptions(codexContext.options, t)}
                    value={savedContext ?? CODEX_CONTEXT_DEFAULT_MODE}
                    hint={t('session.chat.contextDefaultHint', { value: namedContextOptions(codexContext.options, t).find((o) => o.key === (savedContext ?? CODEX_CONTEXT_DEFAULT_MODE))?.name ?? '' })}
                    onChange={(v) => pick(agent, 'contextMode', v === CODEX_CONTEXT_DEFAULT_MODE ? null : v)}
                  />}
                />
              )}
              {effortOptions.length > 0 && (
                <Item
                  title={t('settingsAgents.effort')}
                  subtitle={<EffortSegments
                    labelHidden
                    className="set-effort"
                    label={t('settingsAgents.effort')}
                    options={[{ key: '__code_default__', name: autoEffort }, ...effortOptions]}
                    value={savedEffort ?? '__code_default__'}
                    hint={codexEffort?.unsupported && savedEffort ? t('settingsAgents.effortUnsupported', { level: effortLevelName(savedEffort, savedEffort, t) }) : undefined}
                    onChange={(v) => pick(agent, 'effortLevel', v === '__code_default__' ? null : v)}
                  />}
                />
              )}
            </ItemGroup>
          );
        })}
    </>
  );
}

// ===================================================================
// Snippets
// ===================================================================

// Unified shortcuts (B-052): ONE synced list (promptPresets) drives the chat
// composer menu AND the terminal menu. Every entry inserts its text; entries
// with run:true additionally auto-execute (Enter) when picked in the
// TERMINAL. The legacy terminalCommands list has no management UI anymore —
// it is migrated into this list on load (see sync/shortcutPresets.ts).
interface EditorState {
  id: string | null;
  title: string;
  body: string;
  run: boolean;
}

function genId() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

function Snippets() {
  const { t } = useTranslation();
  const toast = useToast();
  const [presets, setPresets] = useSettingMutable('promptPresets');
  const [editor, setEditor] = useState<EditorState | null>(null);
  // Startup command for NEW web terminals (synced; daemon skips reattaches).
  // Draft-then-commit so we don't push a settings sync on every keystroke;
  // null draft = "not editing, show the stored value". Empty = disabled.
  const [startupCommand, setStartupCommand] = useSettingMutable('terminalStartupCommand');
  const [startupDraft, setStartupDraft] = useState<string | null>(null);
  // Experimental terminal input path (device-local, see localSettings).
  const [inputOwnership, setInputOwnership] = useLocalSettingMutable('terminalInputOwnership');
  // B-105: device default for mirrored terminals — xterm or structured view.
  const [viewDefault, setViewDefault] = useLocalSettingMutable('terminalViewDefault');

  function commitStartup() {
    if (startupDraft === null) return;
    const next = startupDraft.trim();
    setStartupDraft(null);
    if (next === (startupCommand ?? '')) return;
    setStartupCommand(next);
    toast.success(t('common.success'));
  }

  function openEditor(item?: { id: string; title: string; text: string; run?: boolean }) {
    setEditor({
      id: item?.id ?? null,
      title: item?.title ?? '',
      body: item?.text ?? '',
      run: item?.run === true,
    });
  }

  function saveEditor() {
    if (!editor || editor.body.trim().length === 0) return;
    const title = editor.title.trim() || editor.body.trim().split('\n')[0].slice(0, 60);
    const next = [...(presets ?? [])];
    // run stored only when true — off entries stay shape-identical to
    // pre-B-052 blobs (old bundles round-trip them untouched).
    const entry = {
      id: editor.id ?? genId(),
      title,
      text: editor.body,
      ...(editor.run ? { run: true } : {}),
    };
    const idx = next.findIndex((p) => p.id === editor.id);
    if (idx >= 0) next[idx] = entry;
    else next.push(entry);
    setPresets(next);
    setEditor(null);
    toast.success(t('common.success'));
  }

  async function del(id: string) {
    const ok = await Modal.confirm(
      t('settingsSnippets.deleteTitle'),
      undefined,
      { confirmText: t('settingsSnippets.deleteConfirm'), destructive: true },
    );
    if (!ok) return;
    setPresets((presets ?? []).filter((p) => p.id !== id));
  }

  return (
    <Page>
      <Header
        title={t('settingsSnippets.navTitle')}
        subtitle={t('settingsSnippets.navSubtitle')}
      />

      {editor && (
        <div className="set-editor">
          <span className="eyebrow">
            {editor.id
              ? t('settingsSnippets.editPreset')
              : t('settingsSnippets.newPreset')}
          </span>
          <Input
            label={t('settingsSnippets.editorTitleLabel')}
            placeholder={t('settingsSnippets.editorTitlePlaceholder')}
            value={editor.title}
            onChange={(e) => setEditor({ ...editor, title: e.target.value })}
          />
          <textarea
            className="set-editor__textarea"
            value={editor.body}
            autoFocus
            onChange={(e) => setEditor({ ...editor, body: e.target.value })}
          />
          <div className="set-editor__row">
            {/* Radix Switch renders a <button>, so a wrapping <label> can't
                forward clicks — the text span toggles explicitly instead. */}
            <div className="set-editor__toggle">
              <Toggle
                checked={editor.run}
                onChange={(v) => setEditor({ ...editor, run: v })}
                label={t('settingsSnippets.runToggle')}
              />
              <span onClick={() => setEditor({ ...editor, run: !editor.run })}>
                {t('settingsSnippets.runToggle')}
              </span>
            </div>
            <Button variant="ghost" onClick={() => setEditor(null)}>
              {t('settingsSnippets.editorCancel')}
            </Button>
            <Button variant="primary" disabled={editor.body.trim().length === 0} onClick={saveEditor}>
              {t('settingsSnippets.editorSave')}
            </Button>
          </div>
        </div>
      )}

      <ItemList>
        <ItemGroup
          settingId="snippets.presets"
          title={t('settingsSnippets.presetsGroup')}
          footer={t('settingsSnippets.presetsFooter')}
        >
          {(presets ?? []).map((p) => (
            <div className="set-split-row" key={p.id}>
              <Item
                title={
                  p.run === true ? (
                    <>
                      <span className="set-snippet-run" aria-hidden>$</span>
                      {p.title || p.text.split('\n')[0]}
                    </>
                  ) : (
                    p.title || p.text.split('\n')[0]
                  )
                }
                subtitle={p.text}
                onClick={() => openEditor(p)}
              />
              <div className="set-split-row__actions">
                <button
                  type="button"
                  className="set-icon-btn"
                  aria-label={t('common.delete')}
                  onClick={() => del(p.id)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
          <Item
            title={t('settingsSnippets.addPreset')}
            left={<Plus size={18} />}
            onClick={() => openEditor()}
          />
        </ItemGroup>

        <ItemGroup
          settingId="snippets.startup"
          title={t('settingsSnippets.startupGroup')}
          footer={t('settingsSnippets.startupFooter')}
        >
          <div className="set-field-pad">
            <Input
              value={startupDraft ?? startupCommand ?? ''}
              placeholder={t('settingsSnippets.startupPlaceholder')}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setStartupDraft(e.target.value)}
              onBlur={commitStartup}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          </div>
        </ItemGroup>

        {/* B-915: the account's 收尾 template (session menu 收尾 / `/wrapup`). */}
        <WrapupTemplateGroup />

        {/* Experimental (B-093): who owns the terminal's keyboard/IME state
            machine. Device-local — input hardware is a device trait, and the
            whole point of a setting (rather than a build flag) is that rolling
            back needs no release. */}
        <ItemGroup
          settingId="snippets.inputOwnership"
          title={t('settingsSnippets.inputOwnershipGroup')}
          footer={t('settingsSnippets.inputOwnershipFooter')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">{t(`settingsSnippets.inputOwnershipOptions.${inputOwnership}`)}</span>
              <span className="vh-item__subtitle">{t(`settingsSnippets.inputOwnershipDescriptions.${inputOwnership}`)}</span>
            </div>
            <div className="set-control-row__control">
              <Segmented
                label={t('settingsSnippets.inputOwnershipGroup')}
                value={inputOwnership}
                onChange={setInputOwnership}
                options={(['xterm', 'own'] as const).map((v) => ({
                  value: v,
                  label: t(`settingsSnippets.inputOwnershipOptions.${v}`),
                }))}
              />
            </div>
          </div>
        </ItemGroup>

        {/* B-105 terminal mirror: which face a mirrored terminal opens with
            on THIS device (M-3③ level 1; per-terminal toggles override). */}
        <ItemGroup
          settingId="snippets.viewDefault"
          title={t('settingsSnippets.viewDefaultGroup')}
          footer={t('settingsSnippets.viewDefaultFooter')}
        >
          <div className="set-control-row">
            <div className="set-control-row__text">
              <span className="vh-item__title">{t(`settingsSnippets.viewDefaultOptions.${viewDefault}`)}</span>
              <span className="vh-item__subtitle">{t(`settingsSnippets.viewDefaultDescriptions.${viewDefault}`)}</span>
            </div>
            <div className="set-control-row__control">
              <Segmented
                label={t('settingsSnippets.viewDefaultGroup')}
                value={viewDefault}
                onChange={setViewDefault}
                options={(['xterm', 'structured'] as const).map((v) => ({
                  value: v,
                  label: t(`settingsSnippets.viewDefaultOptions.${v}`),
                }))}
              />
            </div>
          </div>
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Notifications
// ===================================================================

const NOTIF_TYPES: NotifType[] = ['permission_request', 'reply_done', 'input_needed', 'error'];

// Per-type i18n keys, spelled out so tsc can verify each one exists.
const NOTIF_TYPE_LABEL = {
  permission_request: 'notifications.type_permission_request',
  reply_done: 'notifications.type_reply_done',
  input_needed: 'notifications.type_input_needed',
  error: 'notifications.type_error',
} as const satisfies Record<NotifType, string>;

const NOTIF_TYPE_DESC = {
  permission_request: 'notifications.type_permission_request_desc',
  reply_done: 'notifications.type_reply_done_desc',
  input_needed: 'notifications.type_input_needed_desc',
  error: 'notifications.type_error_desc',
} as const satisfies Record<NotifType, string>;

/**
 * Webhook notifications: the SERVER posts a generic {"title","message"} JSON
 * to a user-owned HTTPS endpoint on session events (turn done / permission /
 * question) — e.g. a notify-gateway ingest URL that forwards to a group chat.
 * Independent of browser notification support, so it renders even when Web
 * Push is unavailable. One webhook per account; saving replaces the old one.
 */
function WebhookGroup() {
  const { t } = useTranslation();
  const { credentials } = useAuth();
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [existing, setExisting] = useState(false);
  const [url, setUrl] = useState('');
  // Last URL the SERVER confirmed (GET or successful save). The event toggles
  // persist with THIS, never the input draft: toggling while a half-typed URL
  // sits in the box must not silently submit the draft (or fail on it).
  const [savedUrl, setSavedUrl] = useState('');
  const [completedOn, setCompletedOn] = useState(true);
  const [permissionOn, setPermissionOn] = useState(true);
  const [busyAction, setBusyAction] = useState<'save' | 'remove' | 'completed' | 'permission' | null>(null);
  const busy = busyAction !== null;

  useEffect(() => {
    let cancelled = false;
    if (!credentials) return;
    fetchWebhookConfig(credentials)
      .then((config) => {
        if (cancelled) return;
        if (config) {
          setExisting(true);
          setUrl(config.url);
          setSavedUrl(config.url);
          setCompletedOn(config.events.includes('completed'));
          setPermissionOn(config.events.includes('permission'));
        }
      })
      .catch(() => {
        /* keep defaults; user can still type and save */
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [credentials]);

  /** Save `nextUrl` + events; returns whether the server accepted it. */
  async function persist(
    nextUrl: string,
    nextCompleted: boolean,
    nextPermission: boolean,
    announce: boolean,
    action: 'save' | 'completed' | 'permission' = 'save',
  ): Promise<boolean> {
    if (!credentials) return false;
    const events: WebhookEvent[] = [];
    if (nextCompleted) events.push('completed');
    if (nextPermission) events.push('permission');
    setBusyAction(action);
    try {
      await saveWebhookConfig(credentials, { url: nextUrl, events });
      setExisting(true);
      setSavedUrl(nextUrl);
      if (announce) toast.success(t('notifications.webhookSaved'));
      return true;
    } catch (e) {
      // Surfaces the server's validation message (https-only, private
      // addresses blocked, …) instead of a generic error.
      toast.error(e instanceof Error ? e.message : (t('common.error')));
      return false;
    } finally {
      setBusyAction(null);
    }
  }

  // Event toggles apply immediately once a webhook exists (like the other
  // toggles on this page); before the first save they just stage state. They
  // submit the SAVED url (see savedUrl) and roll the switch back if the
  // server rejects the save, so the UI never shows a state that didn't stick.
  function toggleCompleted(v: boolean) {
    setCompletedOn(v);
    if (existing && savedUrl.length > 0) {
      void persist(savedUrl, v, permissionOn, false, 'completed').then((ok) => {
        if (!ok) setCompletedOn(!v);
      });
    }
  }

  function togglePermission(v: boolean) {
    setPermissionOn(v);
    if (existing && savedUrl.length > 0) {
      void persist(savedUrl, completedOn, v, false, 'permission').then((ok) => {
        if (!ok) setPermissionOn(!v);
      });
    }
  }

  async function remove() {
    if (!credentials) return;
    setBusyAction('remove');
    try {
      await deleteWebhookConfig(credentials);
      setExisting(false);
      setUrl('');
      setSavedUrl('');
      toast.success(t('notifications.webhookRemoved'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <ItemGroup
      settingId="channels.webhook"
      title={t('notifications.webhook')}
      footer={t('notifications.webhookDescription')}
    >
      <div className="set-webhook">
        <Input
          label={t('notifications.webhookUrl')}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t('notifications.webhookUrlPlaceholder')}
          value={url}
          disabled={!loaded || busy}
          onChange={(e) => setUrl(e.target.value)}
        />
        <div className="set-webhook__row">
          {existing && (
            <Button variant="ghost" loading={busyAction === 'remove'} disabled={!loaded || busy} onClick={remove}>
              {t('notifications.webhookRemove')}
            </Button>
          )}
          <Button
            variant="primary"
            loading={busyAction === 'save'}
            disabled={!loaded || busy || url.trim().length === 0}
            onClick={() => void persist(url.trim(), completedOn, permissionOn, true)}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
      <Item
        title={t('notifications.webhookEventCompleted')}
        subtitle={t('notifications.webhookEventCompletedDesc')}
        right={
          <Toggle
            checked={completedOn}
            disabled={!loaded || busy}
            onChange={toggleCompleted}
            label={t('notifications.webhookEventCompleted')}
          />
        }
      />
      <Item
        title={t('notifications.webhookEventPermission')}
        subtitle={t('notifications.webhookEventPermissionDesc')}
        right={
          <Toggle
            checked={permissionOn}
            disabled={!loaded || busy}
            onChange={togglePermission}
            label={t('notifications.webhookEventPermission')}
          />
        }
      />
    </ItemGroup>
  );
}

/**
 * Pointer left behind on the Notifications page: WebhookGroup moved to the
 * Channels page (webhooks are an integration surface, not a browser-push
 * preference), and rendering the same account-level state twice would mean
 * two competing copies of it. One row, one owner.
 */
function WebhookMovedGroup() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  return (
    <ItemGroup>
      <Item
        title={t('settingsChannels.movedTitle')}
        subtitle={t('settingsChannels.movedSubtitle')}
        left={<Cable size={18} />}
        right={<ChevronRight size={16} />}
        onClick={() => navigate('/settings/channels')}
      />
    </ItemGroup>
  );
}

// ===================================================================
// Channels — external integrations hub: outbound webhook notifications
// (stateful, WebhookGroup) + read-only how-to sections for the inbound
// automation surfaces (CLI spawn/send, clipboard MCP, IM adapters).
// ===================================================================

const CHANNELS_DOCS_URL = 'https://github.com/Mereithhh/very-happy/blob/main/docs/channels.md';
// Commands are NOT translated — they are copy-paste material.
const SPAWN_CMD = 'very-happy spawn --dir <directory> --prompt <text> --json';
const SEND_CMD = 'very-happy send --session <session-id> --prompt <text>';
const MCP_CMD = 'claude mcp add --scope user very-happy-clipboard -- very-happy mcp';

function Channels() {
  const { t } = useTranslation();

  return (
    <Page>
      <Header
        title={t('settingsChannels.title')}
        subtitle={t('settingsChannels.subtitle')}
      />
      <ItemList>
        {/* Outbound: server → your endpoint. Carries its own title/footer. */}
        <WebhookGroup />

        {/* Inbound: external tools → sessions. Read-only how-to. */}
        <ItemGroup settingId="channels.cli" title={t('settingsChannels.cliTitle')}>
          <div className="set-channel">
            <p className="set-note">{t('settingsChannels.cliIntro')}</p>
            <p className="set-note">{t('settingsChannels.cliSpawnLabel')}</p>
            <CodeView code={SPAWN_CMD} lang="bash" />
            <p className="set-note">{t('settingsChannels.cliSpawnExit')}</p>
            <p className="set-note">{t('settingsChannels.cliSendLabel')}</p>
            <CodeView code={SEND_CMD} lang="bash" />
            <p className="set-note">{t('settingsChannels.cliSendExit')}</p>
          </div>
        </ItemGroup>

        <ItemGroup settingId="channels.mcp" title={t('settingsChannels.mcpTitle')}>
          <div className="set-channel">
            <p className="set-note">{t('settingsChannels.mcpIntro')}</p>
            <CodeView code={MCP_CMD} lang="bash" />
          </div>
          <ClipboardReceiveItems />
          <FilePreviewReceiveItems />
        </ItemGroup>

        <ItemGroup settingId="channels.im" title={t('settingsChannels.imTitle')}>
          <div className="set-channel">
            <p className="set-note">{t('settingsChannels.imIntro')}</p>
          </div>
          <Item
            title={t('settingsChannels.imDocs')}
            subtitle={t('settingsChannels.imDocsSubtitle')}
            left={<BookOpen size={18} />}
            right={<ExternalLink size={16} />}
            onClick={() => window.open(CHANNELS_DOCS_URL, '_blank', 'noopener,noreferrer')}
          />
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

/** Receive-side behaviour of the clipboard MCP tool: the device-local
 *  auto-copy toggle + the entry point to the received-content history panel
 *  (the ⌘K "Clipboard history" action opens the same panel). */
function ClipboardReceiveItems() {
  const { t } = useTranslation();
  const [autoCopy, setAutoCopy] = useLocalSettingMutable('clipboardAutoCopy');
  return (
    <>
      <Item
        settingId="channels.clipboardAutoCopy"
        title={t('clipboard.autoCopyTitle')}
        subtitle={t('clipboard.autoCopySubtitle')}
        right={
          <Toggle
            checked={autoCopy}
            onChange={setAutoCopy}
            label={t('clipboard.autoCopyTitle')}
          />
        }
      />
      <Item
        settingId="channels.clipboardHistory"
        title={t('clipboard.historyTitle')}
        subtitle={t('clipboard.historyOpenSubtitle')}
        left={<ClipboardList size={18} />}
        right={<ChevronRight size={16} />}
        onClick={openClipboardHistory}
      />
    </>
  );
}

/** Receive-side behaviour of the open_preview tool (B-131): device-local switch
 *  for whether an agent may pop the file-preview overlay on THIS device. The
 *  push itself always reaches every web client; this only decides if this
 *  screen acts on it. */
function FilePreviewReceiveItems() {
  const { t } = useTranslation();
  const [receive, setReceive] = useLocalSettingMutable('filePreviewReceive');
  return (
    <Item
      settingId="channels.filePreview"
      title={t('filePreview.receiveTitle')}
      subtitle={t('filePreview.receiveSubtitle')}
      left={<FileText size={18} />}
      right={
        <Toggle
          checked={receive}
          onChange={setReceive}
          label={t('filePreview.receiveTitle')}
        />
      }
    />
  );
}

// --- notification sound (WebAudio chime — device-local, no OS permission) ---

const CHIME_VOICE_LABEL: Record<ChimeVoice, SimpleTranslationKey> = {
  ding: 'notifications.voiceDing',
  duo: 'notifications.voiceDuo',
  woodblock: 'notifications.voiceWoodblock',
  melody: 'notifications.voiceMelody',
};

const SOUND_EVENTS: SoundEvent[] = ['permission', 'question', 'done'];

const SOUND_EVENT_LABEL: Record<SoundEvent, SimpleTranslationKey> = {
  permission: 'notifications.soundEventPermission',
  question: 'notifications.soundEventQuestion',
  done: 'notifications.soundEventDone',
};

const SOUND_EVENT_DESC: Record<SoundEvent, SimpleTranslationKey> = {
  permission: 'notifications.soundEventPermissionDesc',
  question: 'notifications.soundEventQuestionDesc',
  done: 'notifications.soundEventDoneDesc',
};

/** Chime settings. Rendered even where browser Notifications are unsupported —
 *  WebAudio needs no permission, only a first user gesture (autoplay policy;
 *  the settings clicks themselves unlock it). */
function SoundGroups() {
  const { t } = useTranslation();
  const prefs = useSoundPrefs();

  // Preview reads prefs from the store (not the render closure) so the value
  // just committed by the same interaction is what plays. With a pack chosen,
  // the volume/enable previews play the pack (what the user will hear).
  const preview = (voice?: ChimeVoice) => {
    const cur = getSoundPrefs();
    if (!voice && cur.pack) {
      void previewPack(cur.pack, 'done');
      return;
    }
    playChime(voice ?? cur.voice, cur.volume);
  };
  // B-469: per-row pack preview state — the first play fetches the pack from
  // its host, so the row shows busy and then whether a line actually played.
  const [packPreview, setPackPreview] = useState<{ id: string; state: 'loading' | 'played' | 'unavailable' } | null>(null);
  const previewPack = async (id: string, event: SoundEvent) => {
    setPackPreview({ id, state: 'loading' });
    const outcome = await playPackSound(id, event, getSoundPrefs().volume);
    setPackPreview({ id, state: outcome });
  };

  return (
    <>
      <ItemGroup settingId="notifications.sound" title={t('notifications.sound')} footer={t('notifications.soundDescription')}>
        <Item
          title={t('notifications.soundEnable')}
          right={
            <Toggle
              checked={prefs.enabled}
              onChange={(v) => updateSoundPrefs({ enabled: v })}
              label={t('notifications.soundEnable')}
            />
          }
        />
        <Item
          title={t('notifications.soundVolume')}
          right={
            <span className="set-volume-wrap">
              <input
                type="range"
                className="set-range"
                min={0}
                max={100}
                step={5}
                value={Math.round(prefs.volume * 100)}
                disabled={!prefs.enabled}
                aria-label={t('notifications.soundVolume')}
                onChange={(e) => updateSoundPrefs({ volume: Number(e.target.value) / 100 })}
                onPointerUp={() => preview()}
                onKeyUp={(e) => {
                  if (e.key.startsWith('Arrow')) preview();
                }}
              />
              <span className="set-volume-pct">{Math.round(prefs.volume * 100)}%</span>
            </span>
          }
        />
      </ItemGroup>

      <ItemGroup settingId="notifications.soundVoice" title={t('notifications.soundVoice')} footer={t('notifications.soundVoiceDescription')}>
        {CHIME_VOICES.map((voice) => (
          <div className="set-split-row" key={voice}>
            <Item
              title={t(CHIME_VOICE_LABEL[voice])}
              selected={prefs.pack === null && prefs.voice === voice}
              onClick={() => {
                updateSoundPrefs({ voice, pack: null });
                preview(voice);
              }}
              right={prefs.pack === null && prefs.voice === voice ? <Check size={16} /> : undefined}
            />
            <div className="set-split-row__actions">
              <button
                type="button"
                className="set-voice-preview"
                title={t('notifications.soundPreview')}
                aria-label={`${t('notifications.soundPreview')} · ${t(CHIME_VOICE_LABEL[voice])}`}
                onClick={() => preview(voice)}
              >
                <Volume2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </ItemGroup>

      {/* B-469: OpenPeon / peon-ping voice packs — searchable Combobox instead of 52 stacked rows. */}
      <ItemGroup settingId="notifications.soundPacks" title={t('notifications.soundPacks')} footer={t('notifications.soundPacksDescription')}>
        {(() => {
          const activePack = SOUND_PACKS.find((p) => p.id === prefs.pack) ?? null;
          const activeState = activePack && packPreview?.id === activePack.id ? packPreview.state : null;
          return (
            <div className="set-control-row">
              <div className="set-control-row__text">
                <span className="vh-item__title">
                  {activePack ? activePack.name : t('notifications.soundPackNone')}
                </span>
                {activePack && (
                  <span className="vh-item__subtitle">
                    {`${activePack.franchise} · ${activePack.language}${activeState === 'unavailable' ? ` · ${t('notifications.soundPackUnavailable')}` : ''}`}
                  </span>
                )}
              </div>
              <div className="set-control-row__control set-voice-right" data-pack={activePack?.id ?? 'none'} data-preview={activeState ?? 'idle'}>
                <div className="set-picker-wrap">
                  <Combobox
                    label={t('notifications.soundPacks')}
                    variant="soft"
                    size="sm"
                    align="end"
                    searchable
                    value={prefs.pack ?? '__none__'}
                    onChange={(v) => {
                      if (v === '__none__') {
                        updateSoundPrefs({ pack: null });
                        return;
                      }
                      updateSoundPrefs({ pack: v });
                      void previewPack(v, 'done');
                      void preloadSoundPack(v);
                    }}
                    options={[
                      { value: '__none__', label: t('notifications.soundPackNone') },
                      ...SOUND_PACKS.map((pack) => ({
                        value: pack.id,
                        label: pack.name,
                        description: `${pack.franchise} · ${pack.language}`,
                        group: pack.franchise,
                        keywords: `${pack.id} ${pack.franchise} ${pack.language}`,
                      })),
                    ]}
                  />
                </div>
                {activePack && (
                  <button
                    type="button"
                    className="set-voice-preview"
                    title={t('notifications.soundPreview')}
                    aria-label={`${t('notifications.soundPreview')} · ${activePack.name}`}
                    aria-busy={activeState === 'loading'}
                    onClick={() => void previewPack(activePack.id, 'permission')}
                  >
                    {activeState === 'loading' ? <Spinner size={14} /> : <Volume2 size={15} />}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </ItemGroup>

      <ItemGroup settingId="notifications.soundEvents" title={t('notifications.soundEvents')} footer={t('notifications.soundEventsDescription')}>
        {SOUND_EVENTS.map((ev) => (
          <Item
            key={ev}
            title={t(SOUND_EVENT_LABEL[ev])}
            subtitle={t(SOUND_EVENT_DESC[ev])}
            right={
              <Toggle
                checked={prefs.events[ev]}
                disabled={!prefs.enabled}
                onChange={(v) => setSoundEventEnabled(ev, v)}
                label={t(SOUND_EVENT_LABEL[ev])}
              />
            }
          />
        ))}
      </ItemGroup>
    </>
  );
}

/** Notification-center behaviour: how long entries stay in the bell panel. */
function InboxGroup() {
  const { t } = useTranslation();
  const days = useRetentionDays();
  return (
    <ItemGroup
      settingId="notifications.inbox"
      title={t('notifications.inboxGroup')}
      footer={t('notifications.inboxRetentionDescription')}
    >
      <div className="set-control-row">
        <div className="set-control-row__text">
          <span className="vh-item__title">{t('notifications.retentionDays', { days })}</span>
        </div>
        <div className="set-control-row__control">
          <Segmented
            label={t('notifications.inboxGroup')}
            value={String(days)}
            onChange={(v) => setRetentionDays(Number(v) as (typeof RETENTION_DAY_OPTIONS)[number])}
            options={RETENTION_DAY_OPTIONS.map((d) => ({
              value: String(d),
              label: t('notifications.retentionDays', { days: d }),
            }))}
          />
        </div>
      </div>
    </ItemGroup>
  );
}

function Notifications() {
  const { t } = useTranslation();
  const { credentials } = useAuth();
  const prefs = useNotificationPrefs();
  const supported = isWebPushSupported() && getNotificationPermission() !== 'unsupported';
  const permission = getNotificationPermission();
  const [busy, setBusy] = useState(false);

  if (!supported) {
    return (
      <Page>
        <Header title={t('notifications.title')} subtitle={t('notifications.settingsSubtitle')} />
        <ItemList>
          <ItemGroup title={t('notifications.webOnly')}>
            <Item title={t('notifications.unsupported')} />
          </ItemGroup>
          {/* the chime + notification center work without the Notification API */}
          <SoundGroups />
          <InboxGroup />
          <WebhookMovedGroup />
        </ItemList>
      </Page>
    );
  }

  async function toggleMaster(on: boolean) {
    setBusy(true);
    try {
      if (on) {
        const granted = (await requestNotificationPermission()) === 'granted';
        if (!granted) {
          setBusy(false);
          return;
        }
        if (credentials) await enableWebPush(credentials);
      } else if (credentials) {
        await disableWebPush(credentials);
      }
      setNotificationPrefs({ ...prefs, enabled: on });
    } finally {
      setBusy(false);
    }
  }

  function timeToMinute(v: string): number {
    const [h, m] = v.split(':').map((x) => parseInt(x, 10));
    return (h || 0) * 60 + (m || 0);
  }

  const denied = permission === 'denied';

  return (
    <Page>
      <Header
        title={t('notifications.title')}
        subtitle={t('notifications.settingsSubtitle')}
      />
      <ItemList>
        <ItemGroup
          settingId="notifications.browser"
          title={t('notifications.browserNotifications')}
          footer={
            denied
              ? (t('notifications.permissionDeniedHint'))
              : (t('notifications.masterDescription'))
          }
        >
          <Item
            title={t('notifications.enable')}
            subtitle={prefs.enabled ? t('notifications.enabledOn') : t('notifications.enabledOff')}
            right={
              busy ? (
                <Spinner size={14} />
              ) : (
                <Toggle
                  checked={prefs.enabled}
                  disabled={denied}
                  onChange={toggleMaster}
                  label={t('notifications.enable')}
                />
              )
            }
          />
          {/* B-570: verify delivery end to end */}
          <TestPushItem />
        </ItemGroup>

        <ItemGroup
          settingId="notifications.types"
          title={t('notifications.types')}
          footer={t('notifications.typesDescription')}
        >
          {NOTIF_TYPES.map((type) => (
            <Item
              key={type}
              title={t(NOTIF_TYPE_LABEL[type])}
              subtitle={t(NOTIF_TYPE_DESC[type])}
              right={
                <Toggle
                  checked={prefs.types[type]}
                  disabled={!prefs.enabled}
                  onChange={(v) => setTypeEnabled(type, v)}
                  label={t(NOTIF_TYPE_LABEL[type])}
                />
              }
            />
          ))}
        </ItemGroup>

        <ItemGroup
          settingId="notifications.quietHours"
          title={t('notifications.quietHours')}
          footer={t('notifications.quietHoursDescription')}
        >
          <Item
            title={t('notifications.quietHoursEnable')}
            right={
              <Toggle
                checked={prefs.quietHours.enabled}
                disabled={!prefs.enabled}
                onChange={(v) => setQuietHours({ enabled: v })}
                label={t('notifications.quietHoursEnable')}
              />
            }
          />
          {prefs.quietHours.enabled && (
            <>
              <Item
                title={t('notifications.quietHoursStart')}
                right={
                  <input
                    type="time"
                    className="set-value"
                    value={formatMinute(prefs.quietHours.startMinute)}
                    onChange={(e) => setQuietHours({ startMinute: timeToMinute(e.target.value) })}
                  />
                }
              />
              <Item
                title={t('notifications.quietHoursEnd')}
                right={
                  <input
                    type="time"
                    className="set-value"
                    value={formatMinute(prefs.quietHours.endMinute)}
                    onChange={(e) => setQuietHours({ endMinute: timeToMinute(e.target.value) })}
                  />
                }
              />
            </>
          )}
        </ItemGroup>

        <SoundGroups />
        <InboxGroup />
        <WebhookMovedGroup />
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Diagnostics
// ===================================================================

function statusLabel(t: any, status: string): string {
  switch (status) {
    case 'connected':
      return t('diagnostics.statusConnected');
    case 'connecting':
      return t('diagnostics.statusConnecting');
    case 'error':
      return t('diagnostics.statusError');
    case 'idle':
      return t('diagnostics.statusIdle');
    default:
      return t('diagnostics.statusDisconnected');
  }
}

/** Web build identity + manual update check. The build id is the VH_VERSION
 *  deploy salt (a timestamp) baked in at build time — the ANSWER to "is my
 *  phone's PWA stale?". The button runs the same comparison the automatic
 *  stale-bundle watcher uses (app/staleBundleReload.ts) and reloads on match
 *  failure, so a suspended-then-woken PWA can be force-updated by hand. */
function WebBuildGroup() {
  const { t } = useTranslation();
  const toast = useToast();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const r = await checkForUpdateNow();
      if (r === 'current') toast.success(t('diagnostics.webBuildCurrent'));
      else if (r === 'blocked') toast.error(t('changelog.updateDraft'));
      else if (r === 'updated') toast.success(t('diagnostics.webBuildUpdating'));
      else toast.error(t('diagnostics.webBuildCheckFailed'));
    } finally {
      setChecking(false);
    }
  };
  return (
    <ItemGroup settingId="diagnostics.webBuild" title={t('diagnostics.webBuild')}>
      <Item
        title={t('diagnostics.webBuildVersion')}
        right={<span className="set-value mono">{__APP_VERSION__}</span>}
      />
      <Item
        title={t('diagnostics.webBuildCheck')}
        right={
          <Button
            variant="secondary"
            size="sm"
            loading={checking}
            onClick={() => void check()}
          >
            {checking ? t('diagnostics.webBuildChecking') : t('diagnostics.webBuildCheck')}
          </Button>
        }
      />
    </ItemGroup>
  );
}

function Diagnostics() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const socket = useSocketStatus();
  const machines = useAllMachines({ includeOffline: true });
  // Developer/troubleshooting toggles — device-local, consumed by
  // apiSocket.isVerboseLogging() and utils/consoleLogging respectively.
  const [verboseLogging, setVerboseLogging] = useLocalSettingMutable('verboseLogging');
  const [consoleLogging, setConsoleLogging] = useLocalSettingMutable('consoleLoggingEnabled');

  const socketTone =
    socket.status === 'connected' ? 'connected' : socket.status === 'connecting' ? 'thinking' : 'offline';

  return (
    <Page>
      <Header
        title={t('diagnostics.title')}
        subtitle={t('diagnostics.subtitle')}
      />
      <ItemList>
        <WebBuildGroup />
        <ItemGroup settingId="diagnostics.relay" title={t('diagnostics.relay')}>
          <Item
            title={t('diagnostics.serverSocket')}
            subtitle={
              socket.lastConnectedAt
                ? `${t('diagnostics.lastConnected')}: ${new Date(socket.lastConnectedAt).toLocaleString()}`
                : undefined
            }
            left={<StatusDot status={socketTone as any} pulse={socket.status === 'connected'} />}
            right={<span className="set-value">{statusLabel(t, socket.status)}</span>}
          />
        </ItemGroup>

        <ItemGroup
          settingId="diagnostics.machines"
          title={t('diagnostics.machinesAndDaemons')}
          footer={t('diagnostics.cliHint')}
        >
          {machines.length === 0 ? (
            <Item title={t('diagnostics.noMachines')} />
          ) : (
            machines.map((m) => {
              const online = m.active;
              const cli = m.metadata?.cliAvailability;
              const claudeMissing = online && cli && !cli.claude;
              const name = m.metadata?.displayName || m.metadata?.host || m.id;
              const daemonStatus = m.metadata?.daemonLastKnownStatus;
              const cliUpdate = machineCliUpdateNotice(m);
              return (
                <Item
                  key={m.id}
                  title={name}
                  subtitle={
                    cliUpdate
                      ? `${cliUpdate.currentVersion} → ${cliUpdate.targetVersion}`
                      : claudeMissing
                      ? (t('diagnostics.cliMissing', { cli: 'claude' }))
                      : daemonStatus
                        ? `${t('diagnostics.daemonStatus')}: ${daemonStatus}`
                        : undefined
                  }
                  detail={m.metadata?.host}
                  left={<StatusDot status={online ? 'connected' : 'offline'} />}
                  right={
                    <Badge tone={cliUpdate?.severity === 'required' ? 'err' : cliUpdate ? 'warn' : claudeMissing ? 'err' : online ? 'live' : 'muted'}>
                      {cliUpdate?.severity === 'required'
                        ? t('cliUpdate.required')
                        : cliUpdate
                          ? t('cliUpdate.available')
                          : online ? t('diagnostics.online') : t('diagnostics.offline')}
                    </Badge>
                  }
                  onClick={() => navigate(`/machine/${m.id}`)}
                />
              );
            })
          )}
        </ItemGroup>

        <WebhookDeliveryGroup />

        <ItemGroup
          title={t('diagnostics.developer')}
          footer={t('diagnostics.developerFooter')}
        >
          <Item
            settingId="diagnostics.viewportDiag"
            title={t('diagnostics.viewportDiag')}
            subtitle={t('diagnostics.viewportDiagDescription')}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/diag/viewport')}
          />
          <Item
            settingId="diagnostics.safeAreaDiag"
            title={t('diagnostics.safeAreaDiag')}
            subtitle={t('diagnostics.safeAreaDiagDescription')}
            right={<ChevronRight size={16} />}
            onClick={() => navigate('/dev/safe-area')}
          />
          <Item
            settingId="diagnostics.verboseLogging"
            title={t('diagnostics.verboseLogging')}
            subtitle={t('diagnostics.verboseLoggingDescription')}
            right={
              <Toggle
                checked={verboseLogging}
                onChange={setVerboseLogging}
                label={t('diagnostics.verboseLogging')}
              />
            }
          />
          <Item
            settingId="diagnostics.consoleLogging"
            title={t('diagnostics.consoleLogging')}
            subtitle={t('diagnostics.consoleLoggingDescription')}
            right={
              <Toggle
                checked={consoleLogging}
                onChange={(v) => {
                  setConsoleLogging(v);
                  // Apply immediately — initConsoleLogging only reads the
                  // stored value once at startup.
                  setConsoleOutputEnabled(v);
                }}
                label={t('diagnostics.consoleLogging')}
              />
            }
          />
        </ItemGroup>
      </ItemList>
    </Page>
  );
}

// ===================================================================
// Password
// ===================================================================

function Password() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { credentials, login } = useAuth();
  const toast = useToast();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [touched, setTouched] = useState<{ u?: boolean; p?: boolean; c?: boolean }>({});
  const [passwordLoginEnabled, setPasswordLoginEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadPublicAuthConfig().then((config) => {
      if (!cancelled) setPasswordLoginEnabled(config?.passwordLoginEnabled !== false);
    });
    return () => { cancelled = true; };
  }, []);

  const usernameError = touched.u && username.trim().length === 0 ? (t('profile.username')) : null;
  const passwordError =
    touched.p && password.length < MIN_PASSWORD
      ? (t('setPassword.errorTooShort', { count: MIN_PASSWORD }))
      : null;
  const confirmError =
    touched.c && confirm.length > 0 && confirm !== password ? (t('setPassword.errorMismatch')) : null;

  const canSubmit =
    username.trim().length > 0 && password.length >= MIN_PASSWORD && confirm === password && !busy && !!credentials;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTouched({ u: true, p: true, c: true });
    if (!canSubmit || !credentials) return;
    setBusy(true);
    setServerError(null);
    try {
      const replacement = await setAccountCredentials(username, password, credentials.secret, credentials);
      if (replacement) await login(replacement.token, replacement.secret);
      toast.success(t('setPassword.success'));
      setPassword('');
      setConfirm('');
      navigate('/settings/account');
    } catch (err: any) {
      if (err instanceof AccountAuthError && err.code === 'username-taken') {
        setServerError(t('signup.errorUsernameTaken'));
      } else if (err instanceof AccountAuthError && err.code === 'reauth-required') {
        setServerError(t('setPassword.errorReauthRequired'));
      } else if (err instanceof AccountAuthError && err.code === 'rate-limited') {
        setServerError(rateLimitedMessage(t, err.retryAfterSeconds));
      } else {
        setServerError(t('setPassword.errorSaveFailed'));
      }
      setPassword('');
      setConfirm('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <Header title={t('settingsAccount.password')} />
      {passwordLoginEnabled === null ? <div className="set-note"><Spinner /></div> : !passwordLoginEnabled ? <div className="set-note">{t('emailAuth.passwordDisabled')}</div> : <>
      <div className="set-note">{t('setPassword.intro')}</div>
      <form className="set-editor set-form-stack" onSubmit={onSubmit}>
        <Input
          label={t('profile.username')}
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value.toLowerCase())}
          onBlur={() => setTouched((s) => ({ ...s, u: true }))}
          error={usernameError}
        />
        <Input
          label={t('setPassword.passwordLabel')}
          type="password"
          autoComplete="new-password"
          placeholder={t('setPassword.passwordPlaceholder')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onBlur={() => setTouched((s) => ({ ...s, p: true }))}
          error={passwordError}
        />
        <Input
          label={t('setPassword.confirmLabel')}
          type="password"
          autoComplete="new-password"
          placeholder={t('setPassword.confirmPlaceholder')}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          onBlur={() => setTouched((s) => ({ ...s, c: true }))}
          error={confirmError}
        />
        {serverError && <div className="set-form-error" role="alert">{serverError}</div>}
        <Button type="submit" variant="primary" fullWidth loading={busy} disabled={!canSubmit}>
          {t('setPassword.save')}
        </Button>
      </form>
      </>}
    </Page>
  );
}

// ===================================================================
// Routes
// ===================================================================

export function SettingsRoutes({ basePath }: { basePath?: string } = {}) {
  return (
    <SettingsWorkspace basePath={basePath}><Routes>
      <Route index element={<Overview />} />
      <Route path="appearance" element={<Appearance />} />
      <Route path="account" element={<Account />} />
      <Route path={MODELS_ACCOUNTS_PATH} element={<ModelsAndAccounts />} />
      {Object.entries(LEGACY_SETTINGS_REDIRECTS).map(([from, to]) => <Route key={from} path={from} element={<SettingsRedirect to={to} />} />)}
      <Route path="snippets" element={<Snippets />} />
      <Route path="context" element={<GlobalContextSettings />} />
      <Route path="notifications" element={<Notifications />} />
      <Route path="channels" element={<Channels />} />
      <Route path="voice" element={<VoiceSettings />} />
      <Route path="main-agent" element={<MainAgentSettings />} />
      <Route path="machines" element={<MachinesSettings />} />
      <Route path="browser" element={<BrowserSettings />} />
      <Route path="plugins" element={<PluginsSettings />} />
      <Route path="plugins/:installId" element={<PluginDetailSettings />} />
      <Route path="plugins/:installId/review" element={<PluginReviewSettings />} />
      <Route path="shared" element={<SharedSettings />} />
      <Route path="usage" element={<UsageSettings />} />
      <Route path="diagnostics" element={<Diagnostics />} />
      <Route path="about" element={<AboutSettings />} />
      <Route path="password" element={<Password />} />
      <Route path="profile" element={<ProfileSettings />} />
      <Route path="email" element={<EmailIdentity />} />
      <Route path="google" element={<GoogleIdentity />} />
      <Route path="feedback" element={<FeedbackSettings />} />
      <Route path="feedback/inbox" element={<FeedbackInbox />} />
    </Routes></SettingsWorkspace>
  );
}
