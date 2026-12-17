import { useId } from 'react';
import { useNavigate } from 'react-router-dom';
import { MAIN_AGENT_ENGINES } from '@slopus/happy-wire';
import { mainEngineLabels, mainLaunchProblem, type MainAgentLaunch } from '@/assistant/mainAgentLaunch';
import { SpawnAccountPicker } from '@/components/accounts/SpawnAccountPicker';
import { useTranslation } from '@/i18n/useTranslation';
import { accountSettingsHref } from '@/screens/session/sessionAccount';
import type { Machine } from '@/sync/storageTypes';
import { Combobox } from '@/ui';
import { launchIssue, supportsAgentRoles } from '@/utils/agentAvailability';
import { machineLabel } from '@/utils/machineUtils';

export function MainEngineFields({ machine, value, change }: {
    machine: Machine; value: MainAgentLaunch; change: (launch: MainAgentLaunch) => void;
}) {
    const { lang, t } = useTranslation();
    const zh = lang.startsWith('zh');
    const navigate = useNavigate();
    const id = useId();
    const label = zh ? '执行器' : 'Agent';
    const problem = mainLaunchProblem(machine, value, zh);
    const options = MAIN_AGENT_ENGINES.map(engine => ({
        value: engine, label: mainEngineLabels[engine], meta: launchIssue(machine.metadata, engine, t),
    }));
    return (
        <div className="ma-engine-fields">
            <span id={id} className="ma-machine-meta">{label}</span>
            <Combobox label={label} labelledBy={id} variant="soft" size="md" searchable={false} value={value.engine} options={options}
                onChange={engine => { if (engine !== value.engine) change({ engine }); }} />
            {supportsAgentRoles(machine.metadata) && <SpawnAccountPicker machine={machine} machineName={machineLabel(machine)}
                agent={value.engine} value={value.agentProfileId} onChange={agentProfileId => change({ ...value, agentProfileId })}
                labelId={`${id}-account`} variant="dialog" onFix={() => navigate(accountSettingsHref(machine.id))} />}
            {problem && <span role="status" className="ma-gate-body tg-error">{problem}</span>}
        </div>
    );
}
