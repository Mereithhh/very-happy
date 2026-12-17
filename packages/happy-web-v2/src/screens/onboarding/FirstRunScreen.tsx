import { useEffect } from 'react';
import { Building2, ExternalLink } from 'lucide-react';
import { Button } from '@/ui';
import { Summary } from '@/ui/Summary';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '@/i18n/useTranslation';
import { ConnectMachineGuide } from './ConnectMachineGuide';
import './firstRun.css';
import { MachineWorkflowGuide, AgentSkillsGuide } from './CapabilityGuide';
import { TeamGettingStarted } from './TeamGettingStarted';
import { AutomationsGettingStarted } from './AutomationsGettingStarted';

export function FirstRunScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const orgs = useWorkspaceStore((s) => s.orgs);
  const loaded = useWorkspaceStore((s) => s.loaded);
  const canCreateOrg = useWorkspaceStore((s) => s.canCreateOrg);
  useEffect(() => {
    if (!loaded) void useWorkspaceStore.getState().loadOrgs();
  }, [loaded]);
  return (
    <main className="fr-page">
      <section className="fr-hero">
        <h1>{t('onboarding.title')}</h1>
        <p>{t('onboarding.intro')}</p>
        {(orgs.length > 0 || canCreateOrg) && (
          <Button className="fr-org" variant="secondary" leftIcon={<Building2 size={16} />}
            onClick={() => navigate(orgs.length === 1 ? `/org/${encodeURIComponent(orgs[0].slug)}` : '/orgs')}>
            {orgs.length === 1 ? t('onboarding.openOrg', { name: orgs[0].name }) : t('onboarding.orgSpaces')}
          </Button>
        )}
      </section>

      {/* B-296: the copyable command sequence lives in ConnectMachineGuide so
          this screen and /machine/connect cannot drift apart. */}
      <ConnectMachineGuide />

      <div className="fr-note">
        {t('onboarding.trustNote')}
      </div>
      <details className="fr-disclosure">
        <Summary>{t('onboarding.recoveryTitle')}</Summary>
        <ul>
          <li>{t('onboarding.recoverySameServer')}</li>
          <li>{t('onboarding.recoveryDaemon')}</li>
          <li>{t('onboarding.recoveryApproval')}</li>
        </ul>
      </details>
      <details className="fr-disclosure">
        <Summary>{t('onboarding.moreGuides')}</Summary>
        <div className="fr-guides">
          <p>{t('onboarding.agentChoice')}</p>
          <MachineWorkflowGuide />
          <TeamGettingStarted />
          <AutomationsGettingStarted />
          <AgentSkillsGuide />
        </div>
      </details>
      <div className="fr-actions">
        <Button variant="secondary" rightIcon={<ExternalLink size={14} />} onClick={() => navigate('/docs/quickstart')}>
          {t('onboarding.readQuickStart')}
        </Button>
        <Button variant="secondary" onClick={() => navigate('/docs/context')}>{t('onboarding.continueGuide')}</Button>
        <Button variant="secondary" onClick={() => navigate('/docs/troubleshooting')}>{t('onboarding.troubleshooting')}</Button>
      </div>
    </main>
  );
}
