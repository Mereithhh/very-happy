import { useEffect, useRef, useState } from 'react';
import { OFFICIAL_CATALOG, OFFICIAL_CATALOG_V1, isOfficialPluginId, officialManifest, pluginManifestHash, type OfficialPluginId } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { approvalGrants, knownPermissions, initialGrants, needsReview, toggleGrant } from '@/plugins/pluginModel';
import { permissionTextKey } from '@/plugins/pluginReview';
import type { PluginInstallView } from '@/plugins/pluginTypes';
import { apiSocket } from '@/sync/apiSocket';
import { OWNER_LOGIN_REQUIRED } from '@/sync/apiAttention';
import { installOfficialPlugin, PluginsApiError } from '@/sync/apiPlugins';
import { applyInstall, loadPluginInstalls } from '@/sync/pluginStore';
import type { Machine } from '@/sync/storageTypes';
import { Button, Checkbox, Combobox } from '@/ui';
import { isMachineOnline, machineLabel } from '@/utils/machineUtils';

type Props = {
  id: OfficialPluginId;
  machines: Machine[];
  installs: PluginInstallView[];
  openInstall: (install: PluginInstallView) => void;
};

const failures = ['port_busy', 'github_unavailable', 'incompatible', 'conflict', 'start_failed', 'unavailable', 'local_disabled'] as const;
type Failure = typeof failures[number];

async function daemon(machine: string, params: object): Promise<Failure | null> {
  try {
    const response = await apiSocket.machineRPC<{ ok?: boolean; error?: string }, object>(machine, 'plugin-official', params, { timeoutMs: 20000 });
    if (response?.ok === true) return null;
    return failures.find(error => response?.error === error) ?? 'unavailable';
  } catch { return 'unavailable'; }
}

export function OfficialInstallation({ id, machines, installs, openInstall }: Props) {
  const { t } = useTranslation();
  const { permissions } = OFFICIAL_CATALOG[id].manifest;
  const [grants, setGrants] = useState(() => initialGrants(permissions));
  const [repository, setRepository] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const online = machines.filter(isMachineOnline);
  const compatible = online.filter(m => m.metadata?.officialPluginsVersion);
  const [choice, setChoice] = useState('');
  // Once shown, keep the target stable if a different machine comes online.
  const machineId = choice || (compatible.length === 1 ? compatible[0].id : machines.length === 1 ? machines[0].id : '');
  useEffect(() => {
    if (machineId && !choice) setChoice(machineId);
  }, [machineId, choice]);
  const machine = machines.find(m => m.id === machineId);
  const installed = installs.find(i => i.machineId === machineId && i.pluginId === id);
  const github = id === 'github-pr-watch';
  const slug = repository.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/, '');
  const selection = { pluginId: id, ...(github ? { repository: slug } : {}) };
  const previous = machine?.metadata?.officialPluginsVersion === 1;
  const version = (previous ? OFFICIAL_CATALOG_V1 : OFFICIAL_CATALOG)[id].manifest.version;
  const manifest = officialManifest(selection, previous ? 1 : 2);
  const unsupported = machine?.legacyKey && grants.some(p => p === 'panel' || p === 'session.widget');
  const hint = !online.length ? t('plugins.one.connect')
    : machine && !isMachineOnline(machine) ? t('plugins.machineOffline')
    : !compatible.length || (machine && !machine.metadata?.officialPluginsVersion) ? t('plugins.one.upgrade')
    : unsupported ? t('plugins.one.legacy') : '';

  async function install() {
    if (!machine || !manifest || hint || submitting.current || !grants.length) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const manifestHash = pluginManifestHash(manifest);
      const problem = await daemon(machine.id, { op: 'check', selection, manifestHash });
      if (!live.current) return;
      if (problem) {
        if (problem === 'conflict') void loadPluginInstalls();
        setError(t(`plugins.one.${problem}`));
        return;
      }
      const next = await installOfficialPlugin({ ...selection, machineId: machine.id, manifestHash, grants: approvalGrants(permissions, grants) });
      applyInstall(next);
      if (live.current) openInstall(next);
    } catch (e) {
      const code = e instanceof PluginsApiError ? e.code : '';
      if (code === 'version_conflict') void loadPluginInstalls();
      setError(code === OWNER_LOGIN_REQUIRED ? t('plugins.review.loginRequired')
        : code === 'machine_unsupported' ? t('plugins.one.legacy')
        : code === 'panel_unavailable' ? t('plugins.one.panelUnavailable')
        : code === 'version_conflict' ? t('plugins.one.conflict')
        : code === 'manifest_changed' ? t('plugins.one.incompatible') : t('plugins.one.failed'));
    } finally { submitting.current = false; setBusy(false); }
  }

  return (
    <div className="plg-install">
      {machines.length > 0 && (
        <div>
          {t('plugins.one.machine')}
          <Combobox label={t('plugins.one.machine')} variant="soft" placeholder={t('plugins.one.choose')} value={machineId || null}
            disabled={busy} onChange={value => { setChoice(value); setError(''); }}
            options={machines.map(m => ({ value: m.id, label: machineLabel(m),
              meta: isMachineOnline(m) ? undefined : t('plugins.machineOffline') }))} />
        </div>
      )}
      {installed ? (
        <Button variant="secondary" onClick={() => openInstall(installed)}>
          {needsReview(installed) ? t('plugins.detail.reviewCta') : t('plugins.one.manage')}
        </Button>
      ) : <>
        {hint && <span role="status">{hint}</span>}
        {github && (!hint || unsupported) && <label>{t('plugins.one.repo')}
          <input value={repository} disabled={busy} placeholder="owner/repo" autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={e => { setRepository(e.target.value); setError(''); }} aria-invalid={!!repository && !manifest} />
          {repository && !manifest ? t('plugins.one.invalidRepo') : t('plugins.one.githubHint')}
        </label>}
        <fieldset disabled={busy}>
          <legend>{t('plugins.catalog.access')}</legend>
          <div className="plg-grants">
            {permissions.map(p => <Checkbox key={p} checked={grants.includes(p)} disabled={busy}
              onCheckedChange={checked => { setGrants(current => toggleGrant(current, p, checked, false)); setError(''); }}>
              {t(`plugins.perm.${permissionTextKey(p)}.title`)}
            </Checkbox>)}
          </div>
        </fieldset>
        {!grants.length && <span role="status">{t('plugins.one.selectGrant')}</span>}
        {id === 'deploy-approval-gate' && <span>{t('plugins.one.gate')}</span>}
        {previous && <span>{t('plugins.one.previous')}</span>}
        {!previous && id === 'gpu-job-monitor' && <span>{t('plugins.one.monitor')}</span>}
        <span>v{version} · {t('plugins.one.trust')}</span>
        {error && <span className="plg-alert" role="alert">{error}</span>}
        <Button variant="primary" disabled={busy || !manifest || !machine || !!hint || !grants.length}
          loading={busy} onClick={() => void install()}>{busy ? t('plugins.one.checking') : t('plugins.one.install')}</Button>
      </>}
    </div>
  );
}

export function useOfficialStatus(install?: PluginInstallView | null) {
  const { t } = useTranslation();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; error: Failure | null }>();
  const machine = install?.machineId;
  const id = install?.official && install.state === 'enabled' ? install.id : undefined;
  const key = [id, install?.official?.digest, attempt].join('/');
  useEffect(() => {
    if (!machine || !id) { setResult(undefined); return; }
    let active = true;
    void daemon(machine, { op: 'activate', installId: id }).then(error => {
      if (active) setResult({ key, error });
    });
    return () => { active = false; };
  }, [machine, id, key]);
  const pending = result?.key !== key;
  const error = result?.error;
  const ready = !id || (!pending && !error);
  const status = install?.official && (id || install.official.repository) && (
    <div className="set-note plg-health" role="status">
      {install.official.repository && <strong>{install.official.repository}</strong>}
      {id && (pending ? t('plugins.one.starting') : error
        ? <><span>{t(`plugins.one.${error}`)}</span><Button variant="secondary" size="sm" onClick={() => retry(n => n + 1)}>{t('plugins.retry')}</Button></>
        : t('plugins.one.running'))}
    </div>
  );
  return { status, ready };
}

export function OfficialUpgrade({ install, machine }: { install: PluginInstallView; machine: Machine | null }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState('');
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  if (!isOfficialPluginId(install.pluginId)) return null;
  const selection = { pluginId: install.pluginId, repository: install.official?.repository };
  const current = officialManifest(selection);
  const hint = !machine || !isMachineOnline(machine) ? t('plugins.machineOffline')
    : (machine.metadata?.officialPluginsVersion ?? 0) < 2 ? t('plugins.one.previous') : '';
  async function update() {
    if (!current || hint || submitting.current || !install.manifestHash) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const manifestHash = pluginManifestHash(current);
      const problem = await daemon(install.machineId, { op: 'check', selection, manifestHash, upgradeId: install.id });
      if (!live.current) return;
      if (problem) {
        if (problem === 'conflict') void loadPluginInstalls();
        setError(t(`plugins.one.${problem}`));
        return;
      }
      const next = await installOfficialPlugin({ ...selection, machineId: install.machineId, manifestHash,
        grants: knownPermissions(install.grants), upgrade: { installId: install.id, fromHash: install.manifestHash } });
      applyInstall(next);
    } catch (e) {
      const code = e instanceof PluginsApiError ? e.code : '';
      if (code === 'version_conflict') void loadPluginInstalls();
      setError(code === OWNER_LOGIN_REQUIRED ? t('plugins.review.loginRequired')
        : code === 'version_conflict' ? t('plugins.one.conflict') : t('plugins.one.failed'));
    } finally {
      submitting.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="plg-upgrade">
      <span>{hint || t('plugins.one.upgradeNote')}</span>
      <Button size="sm" variant="primary" disabled={!!hint || busy || !install.manifestHash}
        loading={busy} onClick={() => void update()}>{t('plugins.one.update')} · v{current?.version}</Button>
      {error && <span className="plg-alert" role="alert">{error}</span>}
    </div>
  );
}
