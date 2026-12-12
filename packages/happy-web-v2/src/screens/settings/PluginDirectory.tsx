import { useState } from 'react';
import { Activity, Blocks, ChevronDown, ExternalLink, GitPullRequest, ShieldCheck } from 'lucide-react';
import { EXTERNAL_LINK, REPO_URL } from '@/app/attribution';
import { useTranslation } from '@/i18n/useTranslation';
import { CopyButton, ItemGroup, Summary } from '@/ui';
import { OFFICIAL_CATALOG } from '@slopus/happy-wire';
import type { PluginInstallView } from '@/plugins/pluginTypes';
import type { Machine } from '@/sync/storageTypes';
import { OfficialInstallation } from './OfficialInstallation';

const examples = [
  { id: 'github-pr-watch', key: 'github', icon: GitPullRequest },
  { id: 'gpu-job-monitor', key: 'gpu', icon: Activity },
  { id: 'deploy-approval-gate', key: 'deploy', icon: ShieldCheck },
  { id: 'hello-board', key: 'hello', icon: Blocks },
] as const;

export const officialPlugins = examples.map(item => ({ ...OFFICIAL_CATALOG[item.id].manifest, ...item }));

// Keep links and commands on the same reviewed source. Never interpolate
// names, publishers, URLs or commands from a user's registered manifests.
const ref = 'v0.2.262';
const folder = '$HOME/vh-examples-' + ref;
export const cloneExamples = `git clone --depth 1 --filter=blob:none --sparse --branch ${ref} ${REPO_URL}.git "${folder}" && git -C "${folder}" sparse-checkout set examples/plugins`;

export function PluginDirectory({ machines = [], installs = [], openInstall = () => {} }: {
  machines?: Machine[]; installs?: PluginInstallView[]; openInstall?: (install: PluginInstallView) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string>();
  return (
    <ItemGroup title={t('plugins.catalog.title')} settingId="plugins.catalog">
      {officialPlugins.map(({ id, key, icon: Icon }) => {
        const path = `examples/plugins/${id}`;
        const open = expanded === id;
        const steps = [
          { label: t('plugins.catalog.download'), command: cloneExamples },
          { label: t(`plugins.catalog.${key}.start`), command: `node "${folder}/${path}/server.mjs"` },
          { label: t('plugins.catalog.register'), command: `very-happy plugin add "${folder}/${path}/vh-plugin.json"` },
        ];
        return (
          <div key={id} className="plg-example" data-plugin={key}>
            <button type="button" className="vh-item is-interactive is-multiline"
              aria-expanded={open} aria-controls={open ? 'plg-' + id : undefined}
              onClick={event => {
                const row = event.currentTarget;
                setExpanded(open ? undefined : id);
                // Folding a long preceding example can lift this row above the viewport.
                if (!open) requestAnimationFrame(() => row.scrollIntoView?.({ block: 'nearest' }));
              }}>
              <span className="vh-item__left plg-symbol"><Icon size={19} aria-hidden /></span>
              <span className="vh-item__text">
                <span className="vh-item__title">{t(`plugins.catalog.${key}.name`)}</span>
                <span className="vh-item__subtitle">{t(`plugins.catalog.${key}.summary`)}</span>
              </span>
              <span className="vh-item__right">
                {installs.some(i => i.official && i.pluginId === id) && <span className="plg-installed">{t('plugins.listTitle')}</span>}
                <ChevronDown size={16} aria-hidden />
              </span>
            </button>
            {open && (
              <div className="plg-setup" id={'plg-' + id}>
                <a href={`${REPO_URL}/tree/${ref}/${path}`} {...EXTERNAL_LINK}>
                  {t('plugins.catalog.source')} <ExternalLink size={13} aria-hidden />
                </a>
                <OfficialInstallation id={id} machines={machines} installs={installs} openInstall={openInstall} />
                <details>
                  <Summary>{t('plugins.one.manual')}</Summary>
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
                </details>
              </div>
            )}
          </div>
        );
      })}
    </ItemGroup>
  );
}
