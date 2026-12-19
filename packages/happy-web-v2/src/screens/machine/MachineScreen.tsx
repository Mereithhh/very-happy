import { SpawnAccountPicker } from '@/components/accounts/SpawnAccountPicker';
import { machineHasAgentAccounts, readMachineAgentProfiles, resolveSpawnAccount, spawnAgentProfileParam, type SpawnAccountChoice } from '@/sync/agentProfiles';
import { accountSettingsHref } from '@/screens/session/sessionAccount';
import './machineLaunch.css';
import { SESSION_AGENTS, agentSetupInstruction, launchIssue, type SessionAgent } from '@/utils/agentAvailability';
import { sessionAgentLabel } from '@/screens/session/sessionAgentLabel';
import { Command } from '@/screens/onboarding/ConnectMachineGuide';
import { AgentVersionsGroup } from './AgentVersionsGroup';
import { useEffect, useMemo, useState } from 'react';
import { readUpdateRecovery, requestMachineUpdate, retryMachineUpdate } from '@/app/cliUpdateRecovery';
import { machineAutoUpdateSummary } from '@/app/machineAutoUpdate';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { revealSettingWhenReady } from '@/screens/settings/settingsReveal';
import { SETTING_QUERY_PARAM } from '@/screens/settings/settingsIndex';
import { Pencil, Play, Terminal, ChevronRight, History, MonitorPlay } from 'lucide-react';
import { machinePanelPath, parseWebPanels } from '@/sync/webPanels';
import { SettingsPage, SettingsHeader } from '@/screens/settings/SettingsLayout';
import {
  Combobox,
  EmptyState,
  Button,
  Input,
  ItemList,
  ItemGroup,
  Item,
  Badge,
  StatusDot,
  Spinner,
} from '@/ui';
import { Modal } from '@/modal';
import { useToast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { storage, useMachine, useAllSessions, useLocalSetting, useSetting } from '@/sync/storage';
import { isHiddenSession } from '@/assistant/assistantSession';
import { sync } from '@/sync/sync';
import {
  machineStopDaemon,
  machineDelete,
  machineUpdateMetadata,
  machineSpawnNewSession,
} from '@/sync/ops';
import { isMachineOnline } from '@/utils/machineUtils';
import { useImeGuard } from '@/utils/ime';
import { ImportHistoryModal, type ImportHistoryAgent } from '@/screens/sessions/ImportHistoryModal';
import { claudeHistorySupported, codexHistorySupported } from '@/sync/closedTerminals';
import { resolveAbsolutePath } from '@/utils/pathUtils';
import { getSessionName, formatPathRelativeToHome } from '@/utils/sessionUtils';
import { normalizeAgentKey, resolveNewSessionPermissionMode } from '@/sync/agentDefaults';
import { cliUpdateCommandForNotice, hasValidCliUpdatePolicy, machineCliUpdateNotice } from '@/app/cliUpdatePolicy';
import { claudeAuthTone, isClaudeAuthStale, isKnownClaudeAuthDiagnosis, readClaudeAuth } from '@/sync/claudeAuth';
import { machineClaudeAuthProbe, machineClaudeAuthRepair, machineClaudeAuthSetStore, type ClaudeAuthRpcResult } from '@/sync/ops';
import { MachineRateLimits } from './rateLimits/MachineRateLimits';
import { MachineHibernationGroup } from './MachineHibernationGroup';
import { MachineAutoRestartGroup } from './MachineAutoRestartGroup';
import { MachineAgentAutoUpdateGroup } from './MachineAgentAutoUpdateGroup';
import { MachineCliAutoUpdateGroup } from './MachineCliAutoUpdateGroup';
import { MachineManualModeGroup } from './MachineManualModeGroup';
import { MachineStaleSessionsGroup } from './MachineStaleSessionsGroup';

export function MachineScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const toast = useToast();
  const [updateRetryBusy, setUpdateRetryBusy] = useState(false);
  const [updateNowBusy, setUpdateNowBusy] = useState(false);
  const [updateStatusNow, setUpdateStatusNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setUpdateStatusNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // B-894b: `?setting=<id>` (the model picker's Codex 「更新」) → scroll to that group, same as settings search.
  const location = useLocation();
  const revealId = new URLSearchParams(location.search).get(SETTING_QUERY_PARAM);
  useEffect(() => (revealId ? revealSettingWhenReady(document, revealId, 4000) : undefined), [location.key, revealId]);
  const machine = useMachine(id ?? '');
  const webPanels = parseWebPanels(machine?.daemonState); // B-510
  const allSessions = useAllSessions();
  const preferredAgent = normalizeAgentKey(useSetting('newSessionAgent'));
  const [chosen, setChosen] = useState<{ id: string; agent: SessionAgent; account?: SpawnAccountChoice } | null>(null);
  const defaultAgent = chosen && chosen.id === id ? chosen.agent : preferredAgent;
  const launchProblem = launchIssue(machine?.metadata, defaultAgent, t);
  const profiles = readMachineAgentProfiles(machine);
  const accountChoice = chosen?.id === machine?.id ? chosen?.account : undefined;
  const accountBlocked = resolveSpawnAccount(profiles, defaultAgent, accountChoice).kind === 'blocked';
  const agentDefaultOverrides = useSetting('agentDefaultOverrides');
  const reviewFirst = useLocalSetting('newSessionReviewFirst');
  const permissionMode = resolveNewSessionPermissionMode(agentDefaultOverrides, defaultAgent, reviewFirst);

  const [pathInput, setPathInput] = useState('');
  const ime = useImeGuard();
  const [spawning, setSpawning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showImport, setShowImport] = useState<ImportHistoryAgent | null>(null);
  // B-678: every hook stays above the `if (!machine)` early return — a cold
  // load renders once before the machine arrives (React #310 otherwise).
  const [claudeAuthBusy, setClaudeAuthBusy] = useState<null | 'probe' | 'repair' | 'store'>(null);

  const online = machine ? isMachineOnline(machine) : false;
  const name = machine?.metadata?.displayName || machine?.metadata?.host || id || '';
  const homeDir = machine?.metadata?.homeDir;

  const machineSessions = useMemo(
    () =>
      allSessions
        // B-091/B-105: keep hidden sessions (assistant meta-session, terminal
        // mirrors) out of the machine's recent-sessions list too.
        .filter((s) => !isHiddenSession(s))
        .filter((s) => s.metadata?.machineId === id)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [allSessions, id],
  );

  if (!machine) {
    return (
      <EmptyState
        title={t('machine.machineGroup')}
        description={id}
        actions={<Button onClick={() => navigate('/')}>{t('machine.back')}</Button>}
      />
    );
  }

  async function rename() {
    if (!machine) return;
    const next = await Modal.prompt(t('common.rename'), undefined, {
      defaultValue: machine.metadata?.displayName ?? machine.metadata?.host ?? '',
      confirmText: t('common.save'),
    });
    if (next === null) return;
    const trimmed = next.trim();
    if (!machine.metadata) return;
    setRenaming(true);
    try {
      await machineUpdateMetadata(
        machine.id,
        { ...machine.metadata, displayName: trimmed || undefined },
        machine.metadataVersion,
      );
      await sync.refreshMachines();
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setRenaming(false);
    }
  }

  async function spawn() {
    if (!machine || !online || spawning || launchProblem || accountBlocked) return;
    const raw = pathInput.trim();
    if (!raw) return;
    setSpawning(true);
    try {
      const directory = resolveAbsolutePath(raw, homeDir);
      const account = spawnAgentProfileParam(profiles, defaultAgent, accountChoice);
      let result = await machineSpawnNewSession({ source: 'machine', machineId: machine.id, directory, agent: defaultAgent, permissionMode, ...account });
      if (result.type === 'requestToApproveDirectoryCreation') {
        const ok = await Modal.confirm(result.directory, undefined, {
          confirmText: t('common.create'),
        });
        if (!ok) {
          setSpawning(false);
          return;
        }
        result = await machineSpawnNewSession({
          source: 'machine',
          machineId: machine.id,
          directory,
          agent: defaultAgent,
          permissionMode,
          ...account,
          approvedNewDirectoryCreation: true,
        });
      }
      if (result.type === 'success') {
        storage.getState().updateSessionPermissionMode(result.sessionId, permissionMode);
        setPathInput('');
        navigate(`/session/${result.sessionId}`);
      } else if (result.type === 'error') {
        toast.error(result.errorMessage);
      }
    } finally {
      setSpawning(false);
    }
  }

  async function stopDaemon() {
    if (!machine) return;
    const ok = await Modal.confirm(t('machine.stopDaemon'), undefined, {
      confirmText: t('machine.stopDaemon'),
      destructive: true,
    });
    if (!ok) return;
    setStopping(true);
    try {
      const res = await machineStopDaemon(machine.id);
      toast.success(res.message || (t('common.success')));
      await sync.refreshMachines();
    } catch (e: any) {
      toast.error(e?.message || (t('common.error')));
    } finally {
      setStopping(false);
    }
  }

  async function del() {
    if (!machine) return;
    const ok = await Modal.confirm(
      t('machine.deleteConfirmTitle'),
      t('machine.deleteConfirmMessage'),
      { confirmText: t('machine.delete'), destructive: true },
    );
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await machineDelete(machine.id);
      if (res.success) {
        navigate('/settings/diagnostics');
      } else {
        toast.error(res.message || (t('machine.deleteFailed')));
      }
    } catch {
      toast.error(t('machine.deleteFailed'));
    } finally {
      setDeleting(false);
    }
  }

  const cli = machine.metadata?.cliAvailability;
  const daemon = machine.daemonState;
  // B-276: daemon-context Claude auth preflight (trust-gated on daemonPid).
  const claudeAuth = readClaudeAuth(machine);
  const claudeAuthMachineId = machine.id;
  const applyClaudeAuthResult = (result: ClaudeAuthRpcResult, successKey?: 'machine.claudeAuth.probed' | 'machine.claudeAuth.repaired' | 'machine.claudeAuth.storeSaved') => {
    if (!result.ok) {
      toast.error(result.unsupported ? t('machine.claudeAuth.unsupported') : `${t('machine.claudeAuth.failed')}: ${result.error}`);
      return;
    }
    if (successKey) toast.success(t(successKey));
  };
  async function claudeAuthProbe() {
    setClaudeAuthBusy('probe');
    try { applyClaudeAuthResult(await machineClaudeAuthProbe(claudeAuthMachineId), 'machine.claudeAuth.probed'); } finally { setClaudeAuthBusy(null); }
  }
  async function claudeAuthRepair() {
    const ok = await Modal.confirm(t('machine.claudeAuth.repairTitle'), t('machine.claudeAuth.repairMessage'), { confirmText: t('machine.claudeAuth.repairConfirm'), destructive: true });
    if (!ok) return;
    setClaudeAuthBusy('repair');
    try { applyClaudeAuthResult(await machineClaudeAuthRepair(claudeAuthMachineId, 'delete-empty-keychain-item'), 'machine.claudeAuth.repaired'); } finally { setClaudeAuthBusy(null); }
  }
  async function claudeAuthSetStore(store: 'auto' | 'file') {
    if (store === 'file') {
      const ok = await Modal.confirm(t('machine.claudeAuth.storeFileTitle'), t('machine.claudeAuth.storeFileMessage'), { confirmText: t('common.ok') });
      if (!ok) return;
    }
    setClaudeAuthBusy('store');
    try { applyClaudeAuthResult(await machineClaudeAuthSetStore(claudeAuthMachineId, store), 'machine.claudeAuth.storeSaved'); } finally { setClaudeAuthBusy(null); }
  }
  const cliUpdate = machineCliUpdateNotice(machine, updateStatusNow);
  const cliUpdateState = daemon?.cliUpdate;
  const cliUpdatePolicyKnown = hasValidCliUpdatePolicy(machine);
  // B-321: a new CLI is installed but refused to run, so the daemon is still on
  // the old code. Surfacing it is the whole point — this used to be a debug log
  // on a machine nobody was looking at. daemonState is untyped on the web, so
  // read it defensively rather than trusting the shape.
  // B-327: what the machine's auto-update last did. daemonState is untyped on
  // the web, so read defensively rather than trusting the shape.
  const updateRecovery = readUpdateRecovery(cliUpdateState, online, updateStatusNow);
  // B-718: on/off, running → target, last check, last completed update, Update now.
  const autoUpdate = machineAutoUpdateSummary(cliUpdateState, machine.metadata?.happyCliVersion, online);
  async function updateNow() {
    if (!machine || !autoUpdate.updateNowVersion || updateNowBusy) return;
    setUpdateNowBusy(true);
    try {
      await requestMachineUpdate(machine.id, autoUpdate.updateNowVersion);
      toast.success(t('cliUpdate.requestAccepted'));
    } catch { toast.error(t('cliUpdate.requestFailed')); }
    finally { setUpdateNowBusy(false); }
  }
  async function retryUpdate() {
    if (!machine || !updateRecovery.canRetry || !updateRecovery.version || updateRetryBusy) return;
    setUpdateRetryBusy(true);
    try {
      await retryMachineUpdate(machine.id, updateRecovery.version);
      toast.success(t('cliUpdate.retryAccepted'));
    } catch { toast.error(t('cliUpdate.retryFailed')); }
    finally { setUpdateRetryBusy(false); }
  }
  const rawHold = (cliUpdateState as { handoverHold?: unknown } | undefined)?.handoverHold;
  const handoverHold = rawHold && typeof rawHold === 'object' && typeof (rawHold as { reason?: unknown }).reason === 'string'
    ? (rawHold as { reason: string })
    : null;

  async function copyUpdateCommand() {
    const command = cliUpdate ? cliUpdateCommandForNotice(cliUpdate) : null;
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      toast.success(t('cliUpdate.copied'));
    } catch {
      toast.error(t('cliUpdate.copyFailed'));
    }
  }

  return (
    <SettingsPage>
        {/* B-728 (P2-04): the host line only when it says something the name doesn't */}
        <SettingsHeader title={name} subtitle={machine.metadata?.host && machine.metadata.host !== name ? machine.metadata.host : undefined} right={<>
            {claudeAuth && (
              <Badge tone={claudeAuthTone(claudeAuth)}>
                {claudeAuth.status === 'ok'
                  ? `Claude · ${claudeAuth.subscriptionType ?? claudeAuth.authMethod ?? 'ok'}`
                  : claudeAuth.status === 'unknown'
                    ? `Claude · ${claudeAuth.authMethod ?? t('machine.claudeAuth.unknown')}`
                    : t(`machine.claudeAuth.status.${claudeAuth.status}` as 'machine.claudeAuth.status.not-logged-in')}
              </Badge>
            )}
            <StatusDot status={online ? 'connected' : 'offline'} pulse={online} />
            <button type="button" className="set-icon-btn" onClick={rename} disabled={renaming} aria-busy={renaming} aria-label={t('common.rename')}>
              {renaming ? <Spinner size={14} /> : <Pencil size={16} />}
            </button>
        </>} />

        <ItemList>
          {online ? (
            <ItemGroup
              title={t('machine.launchNewSessionInDirectory')}
            >
              <div className="machine-launch-agent">
                <div className="machine-launch-field">
                  <span className="ns-label" id="machine-launch-label">{t('newSession.agent')}</span>
                  <Combobox label={t('newSession.agent')} labelledBy="machine-launch-label" size="md" searchable={false} value={defaultAgent}
                    options={SESSION_AGENTS.map(agent => {
                      const meta = launchIssue(machine.metadata, agent, t);
                      return { value: agent, label: sessionAgentLabel(agent, agent), meta, disabled: !!meta };
                    })}
                    onChange={(agent) => { if (agent !== defaultAgent) setChosen({ id: machine.id, agent }); }} />
                </div>
                {launchProblem ? <span role="status">{launchProblem}</span>
                  : (accountChoice !== undefined || machineHasAgentAccounts(profiles, defaultAgent)) && (
                    <div className="machine-launch-field">
                      <SpawnAccountPicker machine={machine} machineName={name} agent={defaultAgent}
                        value={accountChoice} labelId="machine-account-label" variant="dialog"
                        onChange={account => setChosen({ id: machine.id, agent: defaultAgent, account })}
                        onFix={() => navigate(accountSettingsHref(machine.id))} />
                    </div>
                  )}
              </div>
              <div style={{ display: 'flex', gap: 'var(--sp-2)', padding: 'var(--sp-3) var(--sp-3)' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    placeholder="~/code/project"
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    onCompositionStart={ime.onCompositionStart}
                    onCompositionEnd={ime.onCompositionEnd}
                    onKeyDown={(e) => {
                      // IME guard: committing a CJK composition must not spawn.
                      if (ime.isGuarded(e)) return;
                      if (e.key === 'Enter') spawn();
                    }}
                  />
                </div>
                <Button
                  variant="primary"
                  loading={spawning}
                  disabled={!!launchProblem || accountBlocked || pathInput.trim().length === 0}
                  onClick={spawn}
                  leftIcon={<Play size={14} />}
                >
                  {t('newSession.startSession')}
                </Button>
              </div>
              {claudeHistorySupported(machine.daemonState) && (
                <Item
                  title={t('machine.importClaudeHistory')}
                  subtitle={t('machine.importClaudeHistorySubtitle')}
                  left={<History size={16} />}
                  onClick={() => setShowImport('claude')}
                  right={<ChevronRight size={16} />}
                />
              )}
              {codexHistorySupported(machine.daemonState) && (
                <Item
                  title={t('machine.importCodexHistory')}
                  subtitle={t('machine.importCodexHistorySubtitle')}
                  left={<History size={16} />}
                  onClick={() => setShowImport('codex')}
                  right={<ChevronRight size={16} />}
                />
              )}
            </ItemGroup>
          ) : (
            <ItemGroup>
              <Item title={t('machine.offlineUnableToSpawn')} />
              <div className="set-note" style={{ padding: '0 var(--sp-3) var(--sp-3)', whiteSpace: 'pre-line' }}>
                {t('cliUpdate.offlineHelp')}
              </div>
            </ItemGroup>
          )}

          {webPanels.length > 0 && (
            <ItemGroup settingId="machine.webPanels" title={t('webPanels.machineSection')} footer={t('webPanels.machineFooter')}>
              {webPanels.map((p) => (
                <Item key={p.id} title={p.title} subtitle={new URL(p.url).origin} left={<MonitorPlay size={16} />} right={<ChevronRight size={16} />}
                  onClick={() => navigate(machinePanelPath(machine.id, p.id))} />
              ))}
            </ItemGroup>
          )}

          <AgentVersionsGroup daemon={machine.daemonState} online={online} now={updateStatusNow} machineId={machine.id} metadata={machine.metadata}/>
          <MachineAgentAutoUpdateGroup machine={machine} online={online} />

          <ItemGroup title={t('machine.daemon')}>
            <Item
              title={t('machine.status')}
              right={
                <Badge tone={online ? 'live' : 'muted'}>
                  {machine.metadata?.daemonLastKnownStatus ?? (online ? t('diagnostics.online') : t('diagnostics.offline'))}
                </Badge>
              }
            />
            {daemon?.pid != null && <Item title={t('machine.lastKnownPid')} detail={String(daemon.pid)} />}
            {daemon?.httpPort != null && (
              <Item title={t('machine.lastKnownHttpPort')} detail={String(daemon.httpPort)} />
            )}
            {daemon?.startTime && (
              <Item title={t('machine.startedAt')} detail={new Date(daemon.startTime).toLocaleString()} />
            )}
            {daemon?.startedWithCliVersion && (
              <Item title={t('machine.cliVersion')} detail={String(daemon.startedWithCliVersion)} />
            )}
            {cliUpdateState?.recommendedVersion && (
              <Item title={t('cliUpdate.recommended')} detail={String(cliUpdateState.recommendedVersion)} />
            )}
            {cliUpdateState?.minimumVersion && (
              <Item title={t('cliUpdate.minimum')} detail={String(cliUpdateState.minimumVersion)} />
            )}
            {cliUpdatePolicyKnown && (
              <Item
                title={t('cliUpdate.status')}
                right={
                  <Badge tone={cliUpdate?.severity === 'required' ? 'err' : cliUpdate ? 'warn' : 'live'}>
                    {cliUpdate?.severity === 'required'
                      ? t('cliUpdate.required')
                      : cliUpdate
                        ? t('cliUpdate.available')
                        : t('cliUpdate.current')}
                  </Badge>
                }
              />
            )}
            <Item
              title={t('cliUpdate.autoUpdate')}
              detail={`${t(`cliUpdate.recovery.${updateRecovery.state}` as 'cliUpdate.recovery.manual')}${updateRecovery.version ? ` · ${updateRecovery.version}` : ''}`}
              right={['installing', 'installed'].includes(updateRecovery.state)
                ? <Spinner size={16} />
                : autoUpdate.enabled !== null
                  ? <Badge tone="muted">{autoUpdate.enabled ? t('cliUpdate.autoUpdateOn') : t('cliUpdate.autoUpdateOff')}</Badge>
                  : undefined}
            />
            {autoUpdate.current && (
              <Item
                title={t('cliUpdate.versions')}
                detail={autoUpdate.target
                  ? t('cliUpdate.versionsTo', { current: autoUpdate.current, target: autoUpdate.target })
                  : t('cliUpdate.versionsCurrent', { current: autoUpdate.current })}
              />
            )}
            {autoUpdate.checkedAt !== null && (
              <Item title={t('cliUpdate.lastCheck')} detail={new Date(autoUpdate.checkedAt).toLocaleString()} />
            )}
            {autoUpdate.lastInstall && (
              <Item
                title={t('cliUpdate.lastInstall')}
                detail={t('cliUpdate.lastInstallDetail', {
                  from: autoUpdate.lastInstall.from, to: autoUpdate.lastInstall.to,
                  auto: autoUpdate.lastInstall.auto, at: new Date(autoUpdate.lastInstall.at).toLocaleString(),
                })}
              />
            )}
            {autoUpdate.updateNowVersion && (
              <Item
                title={t('cliUpdate.updateNowTo', { target: autoUpdate.updateNowVersion })}
                subtitle={t('cliUpdate.updateNowHelp')}
                onClick={() => void updateNow()}
                loading={updateNowBusy}
                right={<ChevronRight size={16} />}
              />
            )}
            {updateRecovery.canRetry && (
              <Item title={t('cliUpdate.retry')} subtitle={t('cliUpdate.retryHelp')}
                onClick={() => void retryUpdate()} loading={updateRetryBusy} right={<ChevronRight size={16} />} />
            )}
            {handoverHold && (
              <Item
                title={t('cliUpdate.handoverHeld')}
                detail={`${String(handoverHold.reason)} · ${t('cliUpdate.handoverHeldHelp')}`}
                right={<Badge tone="err">{t('cliUpdate.handoverHeldBadge')}</Badge>}
              />
            )}
            {cliUpdate && cliUpdate.delivery !== 'automatic' && (
              <Item
                title={t('cliUpdate.copyCommand')}
                subtitle={cliUpdateCommandForNotice(cliUpdate) ?? undefined}
                onClick={() => void copyUpdateCommand()}
                right={<ChevronRight size={16} />}
              />
            )}
            <Item title={t('machine.daemonStateVersion')} detail={String(machine.daemonStateVersion)} />
            {online && (
              <Item title={t('machine.stopDaemon')} destructive onClick={stopDaemon} loading={stopping} right={<ChevronRight size={16} />} />
            )}
          </ItemGroup>

          <MachineRateLimits machine={machine} />

          <MachineManualModeGroup machine={machine} online={online} />
          <MachineCliAutoUpdateGroup machine={machine} online={online} />
          <MachineHibernationGroup machine={machine} online={online} />
          <MachineAutoRestartGroup machine={machine} online={online} />
          <MachineStaleSessionsGroup machine={machine} online={online} />

          {claudeAuth && (
            <ItemGroup
              title={t('machine.claudeAuth.title')}
              footer={[
                `${t('machine.lastDetected')}: ${new Date(claudeAuth.checkedAt).toLocaleString()}${isClaudeAuthStale(claudeAuth) ? ` · ${t('machine.claudeAuth.stale')}` : ''}`,
                claudeAuth.detail ?? '',
              ].filter(Boolean).join('\n')}
            >
              <Item
                title={t('machine.claudeAuth.statusLabel')}
                right={
                  <Badge tone={claudeAuthTone(claudeAuth)}>
                    {claudeAuth.status === 'unknown'
                      ? (claudeAuth.authMethod ?? t('machine.claudeAuth.unknown'))
                      : t(`machine.claudeAuth.status.${claudeAuth.status}` as 'machine.claudeAuth.status.ok')}
                  </Badge>
                }
                detail={claudeAuth.status === 'ok' ? [claudeAuth.authMethod, claudeAuth.subscriptionType].filter(Boolean).join(' · ') : undefined}
              />
              {claudeAuth.diagnosis && (
                <Item
                  title={t('machine.claudeAuth.diagnosis')}
                  detail={isKnownClaudeAuthDiagnosis(claudeAuth.diagnosis)
                    ? t(`machine.claudeAuth.diagnosisText.${claudeAuth.diagnosis}` as 'machine.claudeAuth.diagnosisText.no-credentials')
                    : claudeAuth.detail ?? claudeAuth.diagnosis}
                />
              )}
              <Item title={t('machine.claudeAuth.lineage')} detail={`${claudeAuth.context.lineage} · ${claudeAuth.context.platform}`} />
              <Item
                title={t('machine.claudeAuth.store')}
                detail={t(`machine.claudeAuth.storeValue.${claudeAuth.context.credentialStore}` as 'machine.claudeAuth.storeValue.auto')}
                right={claudeAuth.context.platform === 'darwin' && online ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={claudeAuthBusy === 'store'}
                    onClick={() => void claudeAuthSetStore(claudeAuth.context.credentialStore === 'file' ? 'auto' : 'file')}
                  >
                    {claudeAuth.context.credentialStore === 'file' ? t('machine.claudeAuth.storeUseAuto') : t('machine.claudeAuth.storeUseFile')}
                  </Button>
                ) : undefined}
              />
              {online && (
                <Item title={t('machine.claudeAuth.probe')} onClick={() => void claudeAuthProbe()} loading={claudeAuthBusy === 'probe'} right={<ChevronRight size={16} />} />
              )}
              {online && claudeAuth.repairable === 'delete-empty-keychain-item' && (
                <Item title={t('machine.claudeAuth.repair')} destructive onClick={() => void claudeAuthRepair()} loading={claudeAuthBusy === 'repair'} right={<ChevronRight size={16} />} />
              )}
            </ItemGroup>
          )}

          {cli && (
            <ItemGroup
              title={t('machine.cliAvailability')}
              footer={`${t('machine.lastDetected')}: ${new Date(cli.detectedAt).toLocaleString()}`}
            >
              {SESSION_AGENTS.map((tool) => {
                const problem = launchIssue(machine.metadata, tool, t);
                const setup = tool !== 'claude' && cli[tool] === false ? agentSetupInstruction(tool, machine.metadata) : null;
                const label = sessionAgentLabel(tool, tool);
                return (
                  <Item
                    key={tool}
                    title={label}
                    subtitle={setup?.kind === 'node-upgrade'
                      ? t('newSessionModal.dshNodeHelp', { node: setup.nodeVersion ?? t('newSessionModal.dshNodeMissing'), minimum: setup.minimum, path: setup.path })
                      : setup?.kind === 'command' && (tool === 'dsh' || tool === 'agy')
                        ? <Command value={setup.command} />
                        : tool === 'dsh' && cli.dshNode ? `Node.js ${cli.dshNode}` : undefined}
                    right={<Badge tone={cli[tool] ? 'live' : 'muted'}>
                      {cli[tool] ? t('machine.cliInstalled') : tool === 'claude' ? t('newSessionModal.bundledStructured') : problem ?? t('machine.cliNotFound')}
                    </Badge>}
                  />
                );
              })}
            </ItemGroup>
          )}

          {machineSessions.length > 0 && (
            <ItemGroup title={t('machine.activeSessions', { count: machineSessions.length })}>
              {machineSessions.map((s) => (
                <Item
                  key={s.id}
                  title={getSessionName(s) || (t('machine.untitledSession'))}
                  detail={s.metadata?.path ? formatPathRelativeToHome(s.metadata.path, s.metadata.homeDir) : undefined}
                  left={<Terminal size={16} />}
                  right={<ChevronRight size={16} />}
                  onClick={() => navigate(`/session/${s.id}`)}
                />
              ))}
            </ItemGroup>
          )}

          <ItemGroup title={t('machine.machineGroup')}>
            <Item title={t('machine.host')} detail={machine.metadata?.host} />
            <Item title={t('machine.machineId')} detail={machine.id} />
            {machine.metadata?.username && <Item title={t('machine.username')} detail={machine.metadata.username} />}
            {machine.metadata?.homeDir && <Item title={t('machine.homeDirectory')} detail={machine.metadata.homeDir} />}
            <Item title={t('machine.platform')} detail={machine.metadata?.platform} />
            {machine.metadata?.arch && <Item title={t('machine.architecture')} detail={machine.metadata.arch} />}
            <Item
              title={t('machine.lastSeen')}
              detail={machine.activeAt ? new Date(machine.activeAt).toLocaleString() : (t('machine.never'))}
            />
            <Item title={t('machine.metadataVersion')} detail={String(machine.metadataVersion)} />
          </ItemGroup>

          <ItemGroup title={t('machine.dangerZone')} footer={t('machine.deleteFooter')}>
            <Item title={t('machine.delete')} destructive onClick={del} loading={deleting} />
          </ItemGroup>
        </ItemList>
      {showImport && <ImportHistoryModal initialAgent={showImport} initialMachineId={machine.id} onClose={() => setShowImport(null)} />}
    </SettingsPage>
  );
}
