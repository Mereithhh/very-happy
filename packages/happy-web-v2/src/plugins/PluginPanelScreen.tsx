/**
 * B-974d (DESIGN B-973 §1 E2, §4.1, §4.2, §4.4): `/plugins/:installId/:panelId`
 * — a plugin panel. Desktop: in the main area; phone: full screen.
 *
 * - Host bar 「插件 · 名字 · 机器」 with 在新窗口打开 and 停用; the title the
 *   panel sets with `host.setTitle` is shown beside it, never instead of it.
 * - The iframe loads `https://<install origin>/__vh/enter?t=<one-time ticket>`
 *   from `POST …/frame-ticket`; a ticket URL on any other origin is refused.
 *   sandbox / allow / referrerpolicy exactly as §4.1.
 * - The postMessage bridge (pluginBridge.ts) checks source + origin and the
 *   CURRENT grant on every call; the iframe is torn down as soon as the
 *   install stops being live or `panel` is revoked.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ExternalLink, PowerOff, RefreshCw, X } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { useTheme } from '@/ui/theme';
import { Button, Spinner, toast } from '@/ui';
import { Modal } from '@/modal';
import { hasOfficialUpdate, pluginTitle } from './pluginModel';
import { BackButton } from '@/app/BackButton';
import { useMachine, storage } from '@/sync/storage';
import { isMachineOnline, machineLabel } from '@/utils/machineUtils';
import { createFrameTicket, disablePluginInstall, PluginsApiError } from '@/sync/apiPlugins';
import { applyInstall, getPluginInstall, requestBadgeRefresh, usePluginInstall, usePluginStore } from '@/sync/pluginStore';
import { PluginBridge, type FlowRequest, type BridgeMessageEvent } from './pluginBridge';
import { canOpenPanel } from './pluginModel';
import { pluginPanelPath } from './pluginRoutes';
import { hasGrant } from './pluginTypes';
import { PluginIcon } from './PluginIcon';
import { LegacyCredentialsNotice } from './LegacyCredentialsNotice';
import { PLUGIN_FRAME_ALLOW, PLUGIN_FRAME_REFERRER_POLICY, PLUGIN_FRAME_SANDBOX, ticketUrlAllowed, withPathFragment } from './pluginFrame';
import './pluginSurfaces.css';

type Phase = { kind: 'loading' } | { kind: 'ready'; url: string } | { kind: 'error'; code: string };

export interface FlowFrame {
  installId:string;
  panelId:string;
  active:boolean;
  request:{group:string};
  command:(p:FlowRequest)=>unknown;
  changePanel:()=>void;
  close:()=>void;
}
export function PluginPanelScreen({flow}: {flow?:FlowFrame} = {}) {
  const route = useParams();
  const {installId = '', panelId = ''} = flow ?? route;
  const flowRef=useRef(flow);
  flowRef.current=flow;
  const [search] = useSearchParams();
  const path = flow ? null : search.get('path');
  const framePath = flow ? '#flow' : path;
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const { resolved: theme } = useTheme();
  const availability = usePluginStore((s) => s.availability);
  const install = usePluginInstall(installId);
  const machine = useMachine(install?.machineId ?? '');
  const online = !!machine && isMachineOnline(machine);
  const panel = install?.panels.find((p) => p.id === panelId) ?? null;
  const openable = canOpenPanel(install, panelId);
  // B-974e: a machine signed in with legacy credentials has no data key; the
  // server cannot relay its panel (502 machine_unsupported). Say so up front
  // instead of loading an iframe that can only show the error body.
  const legacyMachine = !!machine?.legacyKey;
  const origin = install?.origin ?? null;
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [frameTitle, setFrameTitle] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [disabling, setDisabling] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  // One ticket per (install, panel, path, reload). Never reuse: tickets are one-time.
  useEffect(() => {
    setFrameTitle(null);
    if (!openable || !origin || !online || legacyMachine) return;
    let live = true;
    setPhase({ kind: 'loading' });
    createFrameTicket(installId, panelId, path)
      .then(({ url }) => {
        if (!live) return;
        if (!ticketUrlAllowed(url, origin)) setPhase({ kind: 'error', code: 'origin_mismatch' });
        else setPhase({ kind: 'ready', url: withPathFragment(url, framePath) });
      })
      .catch((e) => live && setPhase({ kind: 'error', code: e instanceof PluginsApiError ? e.code : 'network' }));
    return () => {
      live = false;
    };
  }, [installId, panelId, path, framePath, openable, origin, online, legacyMachine, generation]);

  const isMobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 700px)').matches;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const bridge = useMemo(() => {
    if (!origin) return null;
    return new PluginBridge({
      origin,
      panelId,
      frameWindow: () => frameRef.current?.contentWindow ?? null,
      host: {
        getInstall: () => getPluginInstall(installId),
        flow: (params) => flowRef.current?.active
          ? flowRef.current.command(params) : {error:{code:'unknown_method'}},
        theme: () => themeRef.current,
        locale: () => lang,
        mobile: () => isMobile,
        setTitle: (title) => setFrameTitle(title),
        navigatePanel: (pid, p) => navigate(pluginPanelPath(installId, pid, p)),
        isSessionOnMachine: (sid, mid) => storage.getState().sessions[sid]?.metadata?.machineId === mid,
        navigateSession: (sid) => {
          flowRef.current?.close();
          navigate('/session/'+encodeURIComponent(sid));
        },
        confirmExternal: (url) => Modal.confirm(t('plugins.panel.externalTitle'), `${t('plugins.panel.externalBody', { name: getPluginInstall(installId)?.name ?? '' })}\n\n${url}`, { confirmText: t('plugins.panel.open') }),
        openExternal: (url) => {
          window.open(url, '_blank', 'noopener,noreferrer');
        },
        refreshBadge: () => requestBadgeRefresh(),
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin, installId, panelId, generation, lang]);

  useEffect(() => {
    if (!bridge) return;
    const onMessage = (event: MessageEvent) => {
      if (flowRef.current && !flowRef.current.active) return;
      void bridge.handle(event as unknown as BridgeMessageEvent);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [bridge]);

  useEffect(() => {
    bridge?.notifyTheme(theme);
  }, [bridge, theme]);

  const lastRequest = useRef<FlowFrame['request'] | undefined>(undefined);
  useLayoutEffect(() => {
    if (!flow || phase.kind !== 'ready' || !origin) return;
    const frame = frameRef.current;
    if (!frame) return;
    if (!flow.active) {
      if (document.activeElement === frame) frame.blur();
      frame.contentWindow?.postMessage({vh:1, event:'host.flowPause', params:{}}, origin);
      return;
    }
    // Coming back from a preview should not reset a group changed within the panel.
    const params = lastRequest.current === flow.request ? {group:'resume'} : flow.request;
    lastRequest.current = flow.request;
    frame.contentWindow?.focus();
    frame.contentWindow?.postMessage({vh:1, event:'host.flowResume', params}, origin);
  }, [flow?.active, flow?.request, phase, origin]);

  const openWindow = useCallback(async () => {
    try {
      // A fresh one-time ticket for the new window; this frame keeps its own session.
      const { url } = await createFrameTicket(installId, panelId, path);
      if (origin && ticketUrlAllowed(url, origin)) window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      toast.error(t('plugins.panel.failed', { code: e instanceof PluginsApiError ? e.code : 'network' }));
    }
  }, [installId, panelId, path, origin, t]);

  const disable = useCallback(async () => {
    if (!install) return;
    const ok = await Modal.confirm(t('plugins.detail.disableConfirmTitle', { name: install.name }), t('plugins.detail.disableSubtitle'), { confirmText: t('plugins.panel.disable'), destructive: true });
    if (!ok) return;
    setDisabling(true);
    try {
      applyInstall(await disablePluginInstall(install.id));
    } catch (e) {
      toast.error(t('plugins.review.failed', { code: e instanceof PluginsApiError ? e.code : 'network' }));
    } finally {
      setDisabling(false);
    }
  }, [install, t]);

  let blocked: string | null = null;
  if (availability === 'unavailable') blocked = t('plugins.unavailable');
  else if (availability === 'unknown') blocked = null;
  else if (!install || !panel) blocked = t('plugins.panel.notFound');
  else if (!hasGrant(install, 'panel') && (install.state === 'enabled' || install.state === 'update_pending')) blocked = t('plugins.panel.noPermission');
  else if (!openable && install.state !== 'enabled' && install.state !== 'update_pending') blocked = t('plugins.panel.disabled');
  else if (!origin) blocked = t('plugins.panel.noHost');
  const legacy = !blocked && !!install && (legacyMachine || (phase.kind === 'error' && phase.code === 'machine_unsupported'));
  if (!blocked && !legacy && !online) blocked = t('plugins.panel.offline');

  const live = !blocked && !legacy && availability === 'available';
  const machineName = machine ? machineLabel(machine) : t('plugins.unknownMachine');

  return (
    <div className="plg-panel">
      <div className="plg-panel-bar">
        {flow ? (
          <button type="button" className="flow-change" onClick={flow.changePanel}>
            {lang.startsWith('zh') ? '更换面板' : 'Change panel'}
          </button>
        ) : <BackButton />}
        <span className="plg-panel-source">
          {install && <PluginIcon icon={install.icon} size={15} />}
          <span className="plg-panel-source-text">
            <span className="plg-panel-kind">{t('plugins.panel.hostLabel')}</span>
            <span aria-hidden> · </span>
            <span className="plg-panel-name">{install ? pluginTitle(t, install) : installId}</span>
            <span aria-hidden> · </span>
            <span className="plg-panel-machine">{machineName}</span>
          </span>
          {frameTitle && <span className="plg-panel-title" title={frameTitle}>{frameTitle}</span>}
        </span>
        {live && (
          <>
            <button type="button" className="plg-panel-btn" onClick={() => setGeneration((g) => g + 1)} aria-label={t('webPanels.reload')} title={t('webPanels.reload')}>
              <RefreshCw size={15} />
            </button>
            <button type="button" className="plg-panel-btn" onClick={() => void openWindow()} aria-label={t('plugins.panel.openWindow')} title={t('plugins.panel.openWindow')}>
              <ExternalLink size={15} />
            </button>
          </>
        )}
        {flow && (
          <button type="button" className="plg-panel-btn" onClick={flow.close} aria-label={t('common.close')} title={t('common.close')}>
            <X size={17} />
          </button>
        )}
        {!flow && install && (install.state === 'enabled' || install.state === 'update_pending') && (
          <Button size="sm" variant="ghost" leftIcon={<PowerOff size={14} />} loading={disabling} onClick={() => void disable()}>
            {t('plugins.panel.disable')}
          </Button>
        )}
      </div>
      {install && hasOfficialUpdate(install) && (
        <div className="plg-upgrade">
          <span>{t('plugins.one.available')}</span>
          <Button size="sm" variant="secondary" onClick={() => navigate(`/settings/plugins/${encodeURIComponent(install.id)}`)}>
            {t('plugins.one.update')}
          </Button>
        </div>
      )}
      {legacy && install ? (
        <div className="plg-panel-empty plg-panel-empty--legacy">
          <LegacyCredentialsNotice install={install} machineName={machine ? machineLabel(machine) : null} />
        </div>
      ) : blocked ? (
        <div className="plg-panel-empty" role="status">
          <p>{blocked}</p>
          {install && (
            <Button size="sm" variant="secondary" onClick={() => navigate(`/settings/plugins/${encodeURIComponent(install.id)}`)}>
              {t('plugins.title')}
            </Button>
          )}
        </div>
      ) : !live || phase.kind === 'loading' ? (
        <div className="plg-panel-empty" role="status">
          <Spinner size={16} />
          <p>{t('plugins.panel.loading')}</p>
        </div>
      ) : phase.kind === 'error' ? (
        <div className="plg-panel-empty" role="alert">
          <p>{t('plugins.panel.failed', { code: phase.code })}</p>
          <Button size="sm" variant="secondary" onClick={() => setGeneration((g) => g + 1)}>
            {t('plugins.retry')}
          </Button>
        </div>
      ) : (
        <iframe
          key={`${phase.url}:${generation}`}
          ref={frameRef}
          className="plg-panel-frame"
          src={phase.url}
          onLoad={(e) => {
            if (!flowRef.current || !origin) return;
            if (flowRef.current.active) e.currentTarget.contentWindow?.focus();
            else e.currentTarget.contentWindow?.postMessage({vh:1, event:'host.flowPause', params:{}}, origin);
          }}
          title={`${install?.name ?? ''} · ${panel?.title ?? panelId}`}
          sandbox={PLUGIN_FRAME_SANDBOX}
          allow={PLUGIN_FRAME_ALLOW}
          referrerPolicy={PLUGIN_FRAME_REFERRER_POLICY}
        />
      )}
    </div>
  );
}

export default PluginPanelScreen;
