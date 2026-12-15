import { ProjectPicker } from '@/screens/projects/ProjectPicker';
import { projectSettingsPath } from '@/screens/projects/projectSettings';
import { isHarnessInstallId, type HarnessInstallId } from '@slopus/happy-wire';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { harnessInstallSupported } from '@/app/harnessInstall';
import { readAgentVersions } from '@/app/agentVersions';
import { codexOutdatedNotice } from '@/app/agentAutoUpdate';
import { useHarnessInstall } from '@/app/useHarnessInstall';
import { useProjects } from '@/sync/projects';
import { suggestProjectFor } from '@/screens/projects/projectSuggestion';
import { newSessionProjectHint, projectHintText } from '@/screens/projects/newSessionProject';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bookmark, Check, Paperclip, X } from 'lucide-react';
import { attachmentKindAllowed, pendingAttachmentKinds } from '@/sync/attachmentCapabilities';
import { getFilesFromClipboard, getFilesFromDrop, MAX_ATTACHMENT_SOURCE_BYTES, useAttachments } from '@/screens/session/useAttachments';
import { ComposerAttachments } from '@/screens/session/ComposerAttachments';
import { useAllMachines, useLocalSetting, useSetting, useSettingMutable } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { isMachineOnline, pickDefaultMachineId } from '@/utils/machineUtils';
import { normalizeAgentKey, resolveNewSessionPermissionMode } from '@/sync/agentDefaults';
import type { RecentMachinePath } from '@/utils/quickChat';
import { newSessionTimingStart } from '@/app/newSessionTiming';
import { prefetchSessionDetail } from '@/app/prefetchSessionDetail';
import { pendingSessions } from '@/sync/pendingSessionsRuntime';
import { Button, Combobox, Spinner } from '@/ui';
import type { SelectOption } from '@/ui';
import { toast } from '@/ui/Toast';
import { useTranslation } from '@/i18n/useTranslation';
import { ConnectMachineLink, NoMachinesNotice } from './NoMachinesNotice';
import { claudeAuthNotice, hasClaudeAuthNotice } from './claudeAuthNotice';
import { useImeGuard } from '@/utils/ime';
import { Command } from '@/screens/onboarding/ConnectMachineGuide';
import {
  agentSetupInstruction,
  agentSearchedBeyondPath,
  agentUnavailableReason,
  agentsNeedingSetup,
  launchIssue,
  isAgentOffered,
  resolveAgentAvailability,
  SESSION_AGENTS,
  type SessionAgent,
} from '@/utils/agentAvailability';
import { EMPTY_WORKTREE_DRAFT, NewWorktreeFields, useWorktreeInfo, worktreeDraftReady, type WorktreeDraft } from './NewWorktreeFields';
import { worktreeCreate } from '@/sync/worktreeOps';
import { machineSupportsWorktrees } from '@/utils/worktree';
import { worktreeCopy, worktreeErrorText } from './worktreeCopy';
import './newsession.css';
import { DialogHead } from '@/ui/DialogHead';
import { SpawnAccountPicker } from '@/components/accounts/SpawnAccountPicker';
import { sessionAgentLabel } from '@/screens/session/sessionAgentLabel';
import { accountErrorText } from '@/components/accounts/accountText';
import { agentProfileSetDefault } from '@/sync/agentProfileOps';
import { machineHasAgentAccounts, dshHelpAccountLink, projectSpawnAccount, readMachineAgentProfiles, resolveSpawnAccount, spawnAgentProfileParam, type SpawnAccountChoice } from '@/sync/agentProfiles';
import { computeNewSessionDefaultsPlan } from '@/screens/session/newSessionDefaults';
import { accountSettingsHref } from '@/screens/session/sessionAccount';
import { machineLabel as machineDisplayName } from '@/utils/machineUtils';
import { useDialogBackdrop } from '@/ui/DialogBackdrop';

interface PathPreset {
  id: string;
  path: string;
  label?: string;
}

function machineLabel(m: any): string {
  return m?.metadata?.displayName || m?.metadata?.host || m?.id?.slice(0, 8) || 'machine';
}
function newId(): string {
  const c = (globalThis as any).crypto;
  return c?.randomUUID ? c.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
}

export function NewSessionModal({
  onClose,
  initialCommandDefault,
  initialLocation,
  initialProjectId,
  spawnedTaskId,
}: {
  onClose: () => void;
  initialLocation?: RecentMachinePath;
  initialProjectId?: string;
  /** Prefill for the initial-instruction field (Task Board dispatch passes
   *  the task description so it becomes the session's first message). */
  initialCommandDefault?: string;
  /** Task Board dispatch: the pending-session store attaches the new session
   *  to this task once the spawn succeeds (B-516 — it may land after this
   *  dialog and even the board are gone). */
  spawnedTaskId?: string;
}) {
  const navigate = useNavigate();
  const { t, lang } = useTranslation();
  const machines = useAllMachines({ includeOffline: true });
  const online = useMemo(() => machines.filter(isMachineOnline), [machines]);
  const [presets, setPresets] = useSettingMutable('sessionPathPresets');
  const list = (presets as PathPreset[] | undefined) ?? [];

  const defaultAgent = useSetting('newSessionAgent');
  const recents = useSetting('recentMachinePaths');
  const agentDefaultOverrides = useSetting('agentDefaultOverrides');
  const reviewFirst = useLocalSetting('newSessionReviewFirst');

  const pinnedMachine = useRef(Boolean(initialLocation?.machineId));
  const [machineId, setMachineId] = useState(initialLocation?.machineId ?? '');
  const [directory, setDirectory] = useState(initialLocation?.path ?? list[0]?.path ?? '');
  const [editingId, setEditingId] = useState<string | null>(initialLocation ? null : list[0]?.id ?? null);
  const [agent, setAgent] = useState<SessionAgent>(() => normalizeAgentKey(defaultAgent));
  // B-596: the not-installed agent whose install command is shown (its greyed button was selected).
  const [setupAgent, setSetupAgent] = useState<Exclude<SessionAgent, 'claude'> | null>(null);
  const [initialCommand, setInitialCommand] = useState(initialCommandDefault ?? '');
  // B-929: images / files sent with the first message (the dialog owns them until 创建).
  const firstFiles = useAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);
  // B-649: project picker. Until the user picks, it follows the folder: a path
  // inside a project folder pre-selects that project (visible, one click to
  // change to 无项目) — the dialog is an explicit choice, not a silent join.
  const projectsSnap = useProjects();
  const [pickedProject, setPickedProject] = useState<string | null | undefined>(initialProjectId);
  const liveProjects = projectsSnap.projects.filter((p) => !p.archivedAt);
  const ime = useImeGuard();

  // ── B-147: nothing derived from the stores may live in a useState initializer.
  // `useAllMachines` answers [] until the store is hydrated (storage.ts's
  // `!isDataReady` guard) and settings can be overwritten by a later server
  // sync, so every initializer below used to freeze at a pre-hydration value:
  // machineId at '' (→ the picker matches no option, `canCreate` false FOREVER,
  // Create permanently disabled on a cold start — the exact bug B-146 fixed in
  // the terminal dialog), and directory/agent at "no presets / default agent"
  // even after the real values arrived.
  //
  // Machine: re-derive on every change of the online set. Passing `machineId` as
  // preferred makes it idempotent once a live machine is selected (no setState
  // loop). A directory or an explicit machine selection stays on that machine.
  const onlineIds = useMemo(() => online.map((m) => m.id), [online]);
  useEffect(() => {
    if (pinnedMachine.current) return;
    // Prefer a compatible machine only when there is no live selection.
    // Never silently switch a user's agent, account, or pinned directory.
    const compatible = online.filter(m => resolveAgentAvailability(m.metadata, agent).available);
    const next = pickDefaultMachineId(onlineIds.includes(machineId) || !compatible.length ? onlineIds : compatible.map(m => m.id), machineId);
    if (next !== machineId) setMachineId(next);
  }, [onlineIds, online, machineId, initialLocation, agent]);

  // Directory + agent: adopt ONCE, and only while the user hasn't touched the
  // field. These are edited values, not a projection of the store — re-deriving
  // them on every store change would yank the path out from under someone
  // mid-type (which is why this is a latch, not the machine effect's pattern).
  const dirAdopted = useRef(Boolean(initialLocation));
  const firstPreset = list[0];
  useEffect(() => {
    if (dirAdopted.current) return;
    if (directory !== '') { dirAdopted.current = true; return; } // user typed / prefilled
    if (!firstPreset) return;                                    // presets not in yet
    dirAdopted.current = true;
    setDirectory(firstPreset.path);
    setEditingId(firstPreset.id);
  }, [firstPreset, directory]);

  const agentAdopted = useRef(false);
  useEffect(() => {
    if (agentAdopted.current) return;
    if (defaultAgent === undefined) return;   // setting hasn't landed yet
    agentAdopted.current = true;
    setAgent(normalizeAgentKey(defaultAgent));
  }, [defaultAgent]);

  const trimmed = directory.trim();

  // The daemon's spawn doesn't expand a leading ~, so resolve it here using the
  // selected machine's reported home dir. Avoids a bogus "create directory ~/…"
  // prompt for paths that actually exist.
  const selectedMachine = online.find((m) => m.id === machineId);
  // B-850c: the account the session starts on; an account belongs to one machine and agent.
  const suggestedProject = suggestProjectFor({ machineId, path: directory.trim() }, liveProjects);
  const projectHint = newSessionProjectHint(suggestedProject, pickedProject, liveProjects);
  const projectId = projectHint.kind === 'auto' || projectHint.kind === 'picked' ? projectHint.project.id : null;
  // B-850e: the project's account for this agent on this machine comes before the machine default (wire resolveLaunchAgentProfile).
  const projectAccounts = projectId ? liveProjects.find((p) => p.id === projectId)?.defaults.agentProfiles ?? null : null;
  const accountLaunch = { project: projectAccounts, machineId };
  const [accountChoice, setAccountChoice] = useState<SpawnAccountChoice>(undefined);
  useEffect(() => { setAccountChoice(undefined); }, [machineId, agent]);
  const profiles = readMachineAgentProfiles(selectedMachine);
  const resolution = resolveSpawnAccount(profiles, agent, accountChoice, Date.now(), accountLaunch);
  const accountBlocked = resolution.kind === 'blocked';
  const agentsToSetUp = agentsNeedingSetup(selectedMachine?.metadata);
  const oldNodeAgents = agentsToSetUp.filter((candidate) => agentUnavailableReason(candidate, selectedMachine?.metadata) === 'node-too-old');
  const missingAgents = agentsToSetUp.filter((candidate) => !oldNodeAgents.includes(candidate));
  // Derived, not stored: switching machines or the agent becoming available hides the row.
  const shownSetupAgent = setupAgent && agentsToSetUp.includes(setupAgent) ? setupAgent : null;
  const shownSetupInstruction = shownSetupAgent ? agentSetupInstruction(shownSetupAgent, selectedMachine?.metadata) : null;
  const outdatedAgents = useMemo(() => new Set(
    (readAgentVersions(selectedMachine?.daemonState)?.agents ?? []).filter((v) => v.status === 'update-available').map((v) => v.id),
  ), [selectedMachine?.daemonState]);
  const codexOutdated = useMemo(() => codexOutdatedNotice(selectedMachine?.daemonState), [selectedMachine?.daemonState]);
  const homeDir = (selectedMachine as any)?.metadata?.homeDir as string | undefined;
  const selectedAgentAvailability = resolveAgentAvailability(selectedMachine?.metadata, agent);
  // B-301: the daemon publishes its Claude login state, but until now only the
  // machine page read it — so the launcher would start a Claude session on a
  // machine whose login was dead and the user found out when the turn failed.
  // This warns; it deliberately does NOT block. The state can lag a login the
  // user just completed, and a launcher that refuses on stale evidence is worse
  // than one that says what it knows.
  // B-850c (wire v2): a session on an account does not use the machine login — no 「本机登录失效」 warning.
  const onAccount = resolution.kind === 'account';
  const selectedClaudeAuth = onAccount ? { kind: 'none' as const } : claudeAuthNotice(selectedMachine, agent);
  // B-586: 「在新 worktree 中」 — machine capability gate + the daemon's repo info.
  const worktreeSupported = machineSupportsWorktrees(selectedMachine);
  const [worktree, setWorktreeState] = useState<WorktreeDraft>(EMPTY_WORKTREE_DRAFT);
  const setWorktree = useCallback((next: WorktreeDraft) => setWorktreeState(next), []);
  const worktreeActive = worktree.enabled && worktreeSupported;
  const worktreeInfoState = useWorktreeInfo(machineId, resolveDir(trimmed), worktreeActive);
  const [creating, setCreating] = useState<'idle' | 'busy' | 'slow'>('idle');
  const [createError, setCreateError] = useState<string | null>(null);
  const [savingDefault, setSavingDefault] = useState(false);
  const canCreate = !!selectedMachine
    && trimmed.length > 0
    && selectedAgentAvailability.available
    && !accountBlocked
    && (!worktreeActive || worktreeDraftReady(worktree, worktreeInfoState))
    && creating === 'idle';

  const offersAccounts = machineHasAgentAccounts(profiles, agent);
  const keyMissing = agent === 'dsh' && profiles?.machineLoginKey?.dsh === false
    && resolution.kind === 'machine';
  const issue = selectedMachine && launchIssue(selectedMachine.metadata, agent, t);
  function resolveDir(p: string): string {
    if (!homeDir) return p;
    if (p === '~') return homeDir;
    if (p.startsWith('~/')) return `${homeDir.replace(/\/$/, '')}/${p.slice(2)}`;
    return p;
  }
  const matchesEditing = editingId != null && list.find((p) => p.id === editingId)?.path === trimmed;
  const resolvedPathForDefault = resolveDir(trimmed);
  const hasProjectAccountOverride = Boolean(projectSpawnAccount(agent, { project: projectAccounts, machineId }));
  const selectedMachineProfiles = useMemo(() => readMachineAgentProfiles(selectedMachine), [selectedMachine]);
  const defaultsPlan = useMemo(
    () => computeNewSessionDefaultsPlan({
      agent,
      machineId,
      path: resolvedPathForDefault,
      accountChoice,
      currentNewSessionAgent: defaultAgent,
      currentRecents: recents,
      machineProfiles: selectedMachineProfiles,
      machineOnline: Boolean(selectedMachine && isMachineOnline(selectedMachine)),
      hasProjectAccountOverride,
    }),
    [agent, machineId, resolvedPathForDefault, accountChoice, defaultAgent, recents, selectedMachineProfiles, selectedMachine, hasProjectAccountOverride],
  );

  async function saveCurrentAsDefault() {
    if (!defaultsPlan.hasChanges || savingDefault) return;
    if (Object.keys(defaultsPlan.settingsDelta).length > 0) {
      sync.applySettings(defaultsPlan.settingsDelta);
    }
    if (defaultsPlan.accountDefaultChange) {
      setSavingDefault(true);
      try {
        const res = await agentProfileSetDefault(
          defaultsPlan.accountDefaultChange.machineId,
          defaultsPlan.accountDefaultChange.agent,
          defaultsPlan.accountDefaultChange.accountId,
        );
        if (!res.ok) {
          toast.show(accountErrorText(res, t), 'error');
          return;
        }
        setAccountChoice(undefined);
      } finally {
        setSavingDefault(false);
      }
    }
    toast.show(t('pendingSession.savedAsDefault'), 'success');
  }

  function selectPreset(p: PathPreset) {
    if (machineId) pinnedMachine.current = true;
    setDirectory(p.path);
    setEditingId(p.id);
  }
  function savePreset() {
    if (!trimmed) return;
    if (editingId) {
      setPresets(list.map((p) => (p.id === editingId ? { ...p, path: trimmed } : p)) as any);
    } else {
      if (list.some((p) => p.path === trimmed)) return;
      const id = newId();
      setPresets([...list, { id, path: trimmed }] as any);
      setEditingId(id);
    }
  }
  function deletePreset(id: string) {
    setPresets(list.filter((p) => p.id !== id) as any);
    if (editingId === id) setEditingId(null);
  }

  // B-516: optimistic open. The pending page owns the spawn, a directory
  // creation approval, the first message (queued in its outbox) and failure;
  // recent-path memory and the Task Board mapping happen on success there.
  // Offline machines stay listed, disabled, so the picker says why they can't be
  // chosen; a remembered machine this account no longer lists keeps its old row.
  const offlineText = lang.startsWith('zh') ? '离线' : 'Offline';
  const machineOptions: SelectOption[] = [
    ...online.map((m) => ({
      value: m.id,
      label: machineLabel(m),
      meta: launchIssue(m.metadata, agent, t),
      ...(hasClaudeAuthNotice(claudeAuthNotice(m, agent)) ? { description: t('newSession.claudeAuthOptionSuffix') } : {}),
    })),
    ...machines.filter((m) => !isMachineOnline(m)).map((m) => ({ value: m.id, label: machineLabel(m), meta: offlineText, disabled: true })),
    ...(machineId && !machines.some((m) => m.id === machineId) ? [{ value: machineId, label: machineLabel(undefined), meta: offlineText, disabled: true }] : []),
  ];
  const attachKinds = pendingAttachmentKinds(agent);
  async function addFirstFiles(files: File[]) {
    if (files.length === 0) return;
    if (attachKinds.length === 0) { toast.show(t('newSession.filesUnsupported'), 'info'); return; }
    const allowed = files.filter((file) => attachmentKindAllowed(attachKinds, { mimeType: file.type, name: file.name }));
    const result = await firstFiles.addFiles(allowed);
    if (result.tooLarge.length > 0) toast.show(t('imageUpload.fileTooLargeMessage', { name: result.tooLarge[0].name, maxMb: MAX_ATTACHMENT_SOURCE_BYTES / 1024 / 1024 }), 'error');
    else if (allowed.length < files.length) toast.show(t('imageUpload.unsupportedFileMessage'), 'info');
  }
  async function onCreate() {
    if (!canCreate) return;
    // B-929: never start without the files the user picked.
    if (firstFiles.processing) return;
    if (firstFiles.attachments.some(file => !attachKinds.length || !attachmentKindAllowed(attachKinds, file))) { toast.show(t('newSession.filesUnsupported'), 'info'); return; }
    let path = resolveDir(trimmed);
    if (worktreeActive) {
      // The worktree must exist before the optimistic page spawns into it.
      setCreating('busy');
      setCreateError(null);
      const slow = setTimeout(() => setCreating((c) => (c === 'busy' ? 'slow' : c)), 200);
      const result = await worktreeCreate(machineId, { path, branch: worktree.branch.trim(), baseRef: worktree.baseRef, location: worktree.location.trim() });
      clearTimeout(slow);
      if (!result.ok) {
        const copy = worktreeCopy(lang);
        setCreateError(result.unsupported ? copy.unsupported : `${copy.createFailed}: ${worktreeErrorText(copy, result.error)}`);
        setCreating('idle');
        return;
      }
      path = result.data.worktreePath;
      // B-585: partial initialization is not fatal — the session still starts there.
      if (result.data.init.initError) toast.show(worktreeCopy(lang).initFailed(result.data.init.initError), 'error');
    }
    newSessionTimingStart('dialog');
    prefetchSessionDetail();
    const record = pendingSessions.create({
      machineId,
      path,
      agent,
      permissionMode: resolveNewSessionPermissionMode(agentDefaultOverrides, agent, reviewFirst),
      source: 'dialog',
      firstMessage: initialCommand,
      firstAttachments: firstFiles.take(),
      ...spawnAgentProfileParam(readMachineAgentProfiles(selectedMachine), agent, accountChoice),
      ...(spawnedTaskId ? { onSpawnedTask: { taskId: spawnedTaskId } } : {}),
      ...(projectId ? { onSpawnedProject: { projectId } } : {}),
    });
    onClose();
    navigate(`/session/${record.pendingId}`);
  }

  const [backdrop, markDirty] = useDialogBackdrop({
    className: "ns-backdrop vh-dialog-overlay",
    onClose,
    children: (
      <div className="ns-card vh-dialog vh-dialog--tall"
        data-vh-transient-draft={initialCommand || firstFiles.processing || firstFiles.attachments.length ? '' : undefined}
        role="dialog" aria-modal="true" aria-labelledby="ns-dialog-title" onClick={(e) => e.stopPropagation()}>
        <DialogHead title={t('newSessionModal.chatTitle')} titleId="ns-dialog-title" onClose={onClose} />

        {online.length === 0 ? (
          <NoMachinesNotice onClose={onClose} />
        ) : (
          <>
            <div className="ns-label-row">
              <label className="ns-label" id="ns-machine-label">{t('newSession.machine')}</label>
              <ConnectMachineLink onClose={onClose} />
            </div>
            <Combobox
              label={t('newSession.machine')}
              labelledBy="ns-machine-label"
              size="md"
              value={machineId}
              onChange={id => { pinnedMachine.current = true; setMachineId(id); }}
              options={machineOptions}
              leading={machineId ? <span className={`vh-dot ns-machine-dot vh-dot--${onlineIds.includes(machineId) ? 'connected' : 'offline'}`} aria-hidden="true" /> : undefined}
            />
            {selectedClaudeAuth.kind !== 'none' && (
              <div className="ns-machine-warn">
                {selectedClaudeAuth.kind === 'not-logged-in'
                  ? t('newSession.claudeAuthWarnNotLoggedIn')
                  : t('newSession.claudeAuthWarnUnhealthy')}{' '}
                <Link to={`/machine/${machineId}`} onClick={onClose}>
                  {t('session.chat.claudeAuthOpenMachine')}
                </Link>
              </div>
            )}

            <label className="ns-label">{t('newSession.directory')}</label>

            {list.length > 0 && (
              <div className="ns-presets">
                {list.map((p) => (
                  <span
                    key={p.id}
                    className={`ns-preset${editingId === p.id ? ' is-on' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => { markDirty(); selectPreset(p); }}
                  >
                    <span className="ns-preset-path">{p.label || p.path}</span>
                    <button
                      className="ns-preset-x vh-hit"
                      title={t('common.delete')}
                      onClick={(e) => {
                        e.stopPropagation();
                        deletePreset(p.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="ns-path-row">
              <input
                className="ns-input"
                value={directory}
                onChange={(e) => {
                  if (machineId) pinnedMachine.current = true;
                  setDirectory(e.target.value);
                  setEditingId(null); // typing a fresh path → save adds a new preset
                }}
                placeholder="~/code/project"
                autoFocus
              />
              <button
                className={`ns-save${matchesEditing ? ' is-saved' : ''}`}
                title={editingId ? t('newSession.updatePreset') : t('newSession.savePreset')}
                disabled={!trimmed}
                onClick={savePreset}
              >
                {matchesEditing ? <Check size={16} /> : <Bookmark size={16} />}
              </button>
            </div>

            <NewWorktreeFields
              lang={lang}
              supported={worktreeSupported}
              draft={worktree}
              onChange={setWorktree}
              info={worktreeInfoState}
            />
            {createError && <div className="nwt-error" role="alert">{createError}</div>}

            {/* B-757: 所属项目 sits under the folder it follows, with a line saying where the session lands. */}
            {projectsSnap.status === 'ready' && liveProjects.length > 0 && (
              <>
                <label className="ns-label" htmlFor="ns-project">{lang.startsWith('zh') ? '所属项目' : 'Project'}</label>
                <ProjectPicker id="ns-project" value={projectId ? { kind: 'existing', projectId } : { kind: 'none' }} onChange={(next) => setPickedProject(next.kind === 'existing' ? next.projectId : null)} projects={liveProjects} />
                <div className="ns-agent-help" data-testid="ns-project-hint" aria-live="polite">{projectHintText(projectHint, lang.startsWith('zh'))}</div>
              </>
            )}

            <label className="ns-label">{t('newSession.agent')}</label>
            <div className="ns-agents">
              {SESSION_AGENTS.filter((a) => a === agent || isAgentOffered(selectedMachine?.metadata, a)).map((a) => {
                const availability = resolveAgentAvailability(selectedMachine?.metadata, a);
                const unavailable = !availability.available;
                const suffix = a === 'claude'
                  ? t('newSessionModal.bundledStructured')
                  : unavailable
                    ? launchIssue(selectedMachine?.metadata, a, t)
                    // B-719: an installed but outdated harness says so (Update is on the machine page).
                    : outdatedAgents.has(a) ? t('harnessInstall.outdated') : null;
                const showingSetup = unavailable && shownSetupAgent === a;
                return (
                <button
                  key={a}
                  type="button"
                  className={`ns-agent${agent === a ? ' is-on' : ''}${unavailable ? ' is-disabled' : ''}${showingSetup ? ' is-setup' : ''}`}
                  aria-disabled={unavailable}
                  aria-expanded={unavailable ? showingSetup : undefined}
                  aria-controls={unavailable ? 'ns-agent-setup' : undefined}
                  title={unavailable
                    ? t('newSessionModal.agentUnavailableTitle', { agent: a })
                    : undefined}
                  onClick={() => {
                    // Not installed: selecting it reveals how to install it instead of choosing it.
                    if (!unavailable) { markDirty(); agentAdopted.current = true; setSetupAgent(null); setAgent(a); }
                    else if (a !== 'claude') setSetupAgent(showingSetup ? null : a);
                  }}
                >
                  <ProviderLogo harness={a} size={14} tone="brand" />
                  <span>{sessionAgentLabel(a, a)}</span>
                  {suffix && <span className="ns-agent-status">{suffix}</span>}
                </button>
                );
              })}
            </div>
            {/* B-850c: the account it starts on (Q3: an unusable one blocks 创建). */}
            {issue && <div className="ns-agent-help" role="status" data-testid="ns-machine-issue">{sessionAgentLabel(agent, agent)} · {issue}</div>}
            <SpawnAccountPicker machine={selectedMachine} machineName={selectedMachine ? machineDisplayName(selectedMachine) : ''} agent={agent}
              value={accountChoice} onChange={next => { pinnedMachine.current = true; setAccountChoice(next); }} labelId="ns-account-label" variant="dialog" project={projectAccounts}
              machineNameOf={(id) => { const m = online.find((x) => x.id === id); return m ? machineDisplayName(m) : id.slice(0, 8); }}
              onFix={() => { onClose(); navigate(accountSettingsHref(machineId)); }}
              {...(projectId ? { onSetProjectAccount: () => { onClose(); navigate(projectSettingsPath(projectId, 'accounts')); } } : {})} />
            <div className="ns-defaults-bar">
              <Button
                size="sm"
                variant="secondary"
                disabled={!defaultsPlan.hasChanges || savingDefault}
                loading={savingDefault}
                onClick={() => { void saveCurrentAsDefault(); }}
                data-testid="ns-save-default"
              >
                {defaultsPlan.hasChanges ? t('pendingSession.saveAsDefault') : <><Check size={13} aria-hidden /> {t('pendingSession.currentDefault')}</>}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { onClose(); navigate('/settings/models-accounts'); }}
                data-testid="ns-open-defaults"
              >
                {t('pendingSession.editAllDefaults')}
              </Button>
            </div>
            {/* B-894: Codex behind the registry and the machine will not update it by itself (「自动更新 agent」 off). */}
            {agent === 'codex' && selectedMachine && codexOutdated && (
              <CodexOutdatedNotice machineId={selectedMachine.id} daemonState={selectedMachine.daemonState} online={isMachineOnline(selectedMachine)}
                installed={codexOutdated.installed} canInstall={harnessInstallSupported(selectedMachine.metadata)} />
            )}
            {agent === 'claude' && (
              <div className="ns-agent-help">
                {t('newSessionModal.bundledClaudeHelp')}{' '}
                <Link to="/docs/configuration#section-claude-credentials">
                  {t('newSessionModal.claudeCredentialHelp')}
                </Link>
              </div>
            )}
            {/* B-952: what DeepSeek Harness does differently, said before the session starts. */}
            {agent === 'dsh' && (
              <div className="ns-agent-help" data-testid="ns-dsh-help">
                {t('newSessionModal.dshHelp')}{' '}
                {/* B-960b: with an account already added, link to manage it instead of asking to add one. */}
                {!offersAccounts || keyMissing ? null
                  : dshHelpAccountLink(profiles) === 'manage'
                  ? <Link to={accountSettingsHref(machineId)} onClick={() => onClose()} data-testid="ns-dsh-accounts-link">{t('newSessionModal.dshManageLink')}</Link>
                  : <>{t('newSessionModal.dshKeyNeeded')}{' '}<Link to={accountSettingsHref(machineId)} onClick={() => onClose()} data-testid="ns-dsh-accounts-link">{t('newSessionModal.dshKeyLink')}</Link></>}
              </div>
            )}
            {/* Antigravity CLI: works with the machine's Google account or a custom API account. */}
            {agent === 'agy' && (
              <div className="ns-agent-help" data-testid="ns-agy-help">
                {t('newSessionModal.agyHelp')}{' '}
                {offersAccounts ? <Link to={accountSettingsHref(machineId)} onClick={() => onClose()} data-testid="ns-agy-accounts-link">{t('newSessionModal.dshManageLink')}</Link>
                  : null}
              </div>
            )}
            {agentsToSetUp.length > 0 && (shownSetupAgent ? (
              <div className="ns-agent-setup" id="ns-agent-setup">
                {shownSetupInstruction?.kind === 'command' ? (
                  <>
                    {selectedMachine && isHarnessInstallId(shownSetupAgent) && harnessInstallSupported(selectedMachine.metadata) && (
                      // B-719: install it from here; the daemon only accepts the harness id.
                      <AgentSetupInstall key={`${selectedMachine.id}:${shownSetupAgent}`} machineId={selectedMachine.id} harness={shownSetupAgent} daemonState={selectedMachine.daemonState} online={isMachineOnline(selectedMachine)} />
                    )}
                    <div className="ns-agent-help">
                      {shownSetupAgent === 'pi'
                        ? t('newSessionModal.piInstallHelp')
                        : shownSetupAgent === 'dsh'
                          ? t('newSessionModal.dshInstallHelp')
                          : shownSetupAgent === 'agy'
                            ? t('newSessionModal.agyInstallHelp')
                            : t('newSessionModal.agentInstallHelp', { agent: shownSetupAgent })}
                    </div>
                    <Command value={shownSetupInstruction.command} />
                    {/* B-956: where the daemon looked, and what to do if it lives elsewhere. */}
                    {agentSearchedBeyondPath(shownSetupAgent, selectedMachine?.metadata) && (
                      <div className="ns-agent-help" data-testid="ns-agent-searched">{t('newSessionModal.agentSearchedNote')}</div>
                    )}
                  </>
                ) : shownSetupInstruction?.kind === 'node-upgrade' ? (
                  <div className="ns-agent-help" data-testid="ns-dsh-node">
                    {t('newSessionModal.dshNodeHelp', { node: shownSetupInstruction.nodeVersion ?? t('newSessionModal.dshNodeMissing'), minimum: shownSetupInstruction.minimum, path: shownSetupInstruction.path })}
                  </div>
                ) : (
                  <div className="ns-agent-help">{t('newSessionModal.openClawSetupHelp')}</div>
                )}
              </div>
            ) : (
              <div className="ns-agent-help">
                {/* B-954: dsh with a too-old node is installed — said apart from the missing ones. */}
                {[
                  missingAgents.length > 0 ? t('newSessionModal.agentSetupPrompt', { agents: missingAgents.join(', ') }) : null,
                  oldNodeAgents.length > 0 ? t('newSessionModal.agentNodePrompt', { agents: oldNodeAgents.join(', ') }) : null,
                ].filter(Boolean).join(lang.startsWith('zh') ? '' : ' ')}
              </div>
            ))}

            <div className="ns-label-row">
              <label className="ns-label" htmlFor="ns-initial">{t('newSession.initialCommand')}</label>
              {attachKinds.length > 0 && (
                <button type="button" className="ns-connect-link ns-attach" onClick={() => fileInputRef.current?.click()}>
                  <Paperclip size={13} aria-hidden />{t('newSession.addFiles')}
                </button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              accept={attachKinds.includes('*/*') ? undefined : 'image/jpeg,image/png,image/gif,image/webp'}
              onChange={(e) => { const files = e.target.files ? Array.from(e.target.files) : []; e.target.value = ''; void addFirstFiles(files); }}
            />
            <textarea
              id="ns-initial"
              className="ns-input ns-initial"
              value={initialCommand}
              onChange={(e) => setInitialCommand(e.target.value)}
              onPaste={(e) => {
                const files = getFilesFromClipboard(e.nativeEvent);
                if (files.length === 0) return;
                e.preventDefault();
                void addFirstFiles(files);
              }}
              onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); }}
              onDrop={(e) => {
                if (!Array.from(e.dataTransfer.types).includes('Files')) return;
                e.preventDefault();
                void addFirstFiles(getFilesFromDrop(e.nativeEvent));
              }}
              placeholder={t('newSession.initialCommandPlaceholder')}
              rows={2}
              onCompositionStart={ime.onCompositionStart}
              onCompositionEnd={ime.onCompositionEnd}
              onKeyDown={(e) => {
                // ⌘/Ctrl+Enter from the field = create, matching the send gesture.
                // IME guard: a composition-committing Enter must not create.
                if (ime.isGuarded(e)) return;
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void onCreate(); }
              }}
            />
            <ComposerAttachments attachments={firstFiles.attachments} onRemove={firstFiles.remove} />
            {agent === 'dsh' && firstFiles.attachments.length > 0 && <div className="ns-agent-help">{t('newSessionModal.attachmentsAfterStart')}</div>}
            {firstFiles.attachments.length > 0 && attachKinds.length === 0 && (
              <div className="ns-agent-help" role="status">{t('newSession.filesUnsupported')}</div>
            )}
          </>
        )}

        <div className="ns-actions vh-dialog-foot">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!canCreate || firstFiles.processing} aria-busy={creating !== 'idle' || undefined} onPointerDown={prefetchSessionDetail} onClick={() => { void onCreate(); }}>
            {creating === 'slow' ? <><Spinner size={13} /> {worktreeCopy(lang).creating}</> : t('common.create')}
          </Button>
        </div>
      </div>
    ),
  });
  return backdrop;
}

/** B-894: 「Codex vX 较旧 · 更新」 (the same B-719 install action). */
function CodexOutdatedNotice({ machineId, daemonState, online, installed, canInstall }: { machineId: string; daemonState: unknown; online: boolean; installed: string; canInstall: boolean }) {
  const { t } = useTranslation();
  const action = useHarnessInstall(machineId, 'codex', daemonState, online);
  return (
    <div className="ns-agent-help" role="status" data-testid="ns-codex-outdated">
      {t('newSessionModal.codexOutdated', { version: installed })}
      {canInstall && (
        <>
          {' · '}
          <Button variant="ghost" size="sm" loading={action.installing} disabled={action.disabled} onClick={() => void action.start()}>
            {t('harnessInstall.update')}
          </Button>
        </>
      )}
      {action.status && <div>{action.status}</div>}
    </div>
  );
}

/** B-719: 「这台机器还没装 X，点击安装」 inside the agent picker. */
function AgentSetupInstall({ machineId, harness, daemonState, online }: { machineId: string; harness: HarnessInstallId; daemonState: unknown; online: boolean }) {
  const { t } = useTranslation();
  const action = useHarnessInstall(machineId, harness, daemonState, online);
  return (
    <>
      <div>
        <Button variant="primary" loading={action.installing} disabled={action.disabled} onClick={() => void action.start()}>
          {t('harnessInstall.installOnMachine', { agent: harness })}
        </Button>
      </div>
      {action.status && <div className="ns-agent-help" role="status">{action.status}</div>}
    </>
  );
}
