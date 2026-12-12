import { useState } from 'react';
import { Activity, Blocks, ChevronDown, ExternalLink, GitPullRequest, ShieldCheck } from 'lucide-react';
import { EXTERNAL_LINK, REPO_URL } from '@/app/attribution';
import { useTranslation } from '@/i18n/useTranslation';
import { CopyButton, ItemGroup } from '@/ui';
import type { PluginPermission } from '@/plugins/pluginTypes';
import { permissionTextKey } from '@/plugins/pluginReview';

const basic = ['sidebar', 'panel', 'decisions'] as const satisfies readonly PluginPermission[];
const withWidget = [...basic, 'session.widget'] as const;
export const officialPlugins = [
  { id: 'github-pr-watch', name: 'GitHub PR Watch', key: 'github', icon: GitPullRequest, permissions: withWidget },
  { id: 'gpu-job-monitor', name: 'GPU & Job Monitor', key: 'gpu', icon: Activity, permissions: basic },
  { id: 'deploy-approval-gate', name: 'Deploy Approval Gate', key: 'deploy', icon: ShieldCheck, permissions: basic },
  { id: 'hello-board', name: 'Hello Board', key: 'hello', icon: Blocks, permissions: withWidget },
] as const;

// Keep links and commands on the same reviewed source. Never interpolate
// names, publishers, URLs or commands from a user's registered manifests.
const ref = 'v0.2.259';
const folder = '$HOME/vh-examples-' + ref;
export const cloneExamples = `git clone --depth 1 --filter=blob:none --sparse --branch ${ref} ${REPO_URL}.git "${folder}" && git -C "${folder}" sparse-checkout set examples/plugins`;

export function PluginDirectory() {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string>();
  return (
    <ItemGroup title={t('plugins.catalog.title')} settingId="plugins.catalog">
      {officialPlugins.map(({ id, name, key, icon: Icon, permissions }) => {
        const path = `examples/plugins/${id}`;
        const open = expanded === id;
        const steps = [
          { label: t('plugins.catalog.download'), command: cloneExamples },
          { label: t(`plugins.catalog.${key}.start`), command: `node "${folder}/${path}/server.mjs"` },
          { label: t('plugins.catalog.register'), command: `very-happy plugin add "${folder}/${path}/vh-plugin.json"` },
        ];
        return (
          <div key={id} className="plg-example">
            <button type="button" className="vh-item is-interactive is-multiline"
              aria-expanded={open} aria-controls={open ? 'plg-' + id : undefined}
              onClick={event => {
                const row = event.currentTarget;
                setExpanded(open ? undefined : id);
                // Folding a long preceding example can lift this row above the viewport.
                if (!open) requestAnimationFrame(() => row.scrollIntoView?.({ block: 'nearest' }));
              }}>
              <span className="vh-item__left"><Icon size={18} aria-hidden /></span>
              <span className="vh-item__text">
                <span className="vh-item__title">{name}</span>
                <span className="vh-item__subtitle">{t(`plugins.catalog.${key}.summary`)}</span>
              </span>
              <span className="vh-item__right"><ChevronDown size={16} aria-hidden /></span>
            </button>
            {open && (
              <div className="plg-setup" id={'plg-' + id}>
                <a href={`${REPO_URL}/tree/${ref}/${path}`} {...EXTERNAL_LINK}>
                  {t('plugins.catalog.source')} <ExternalLink size={13} aria-hidden />
                </a>
                <p><strong>{t('plugins.catalog.access')}</strong><br />{permissions.map(p => t(`plugins.perm.${permissionTextKey(p)}.title`)).join(' · ')}</p>
                <p>{t('plugins.catalog.safety')}</p>
                <ol>
                  {steps.map(({ label, command }) => (
                    <li key={command}>
                      {label}
                      <div className="plg-command">
                        <code>{command}</code>
                        <CopyButton text={command} showLabel />
                      </div>
                    </li>
                  ))}
                  <li>{t('plugins.catalog.approve')}</li>
                </ol>
              </div>
            )}
          </div>
        );
      })}
    </ItemGroup>
  );
}
