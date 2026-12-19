/**
 * B-1092 — the machine page's one-click「自动更新与休眠保护」summary & action.
 * Shows whether every advertised automatic lifecycle rule (CLI auto-update,
 * session auto-restart, agent auto-update, idle hibernation) is off, and lets
 * the owner turn off all currently enabled ones in one click without hiding
 * the individual source switches below.
 */
import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Badge, Item, ItemGroup, toast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import {
    machineSetAgentAutoUpdate,
    machineSetAgentHibernation,
    machineSetAutoRestart,
    machineSetCliAutoUpdate,
} from '@/sync/ops';
import { readMachineAutoLifecycle } from '@/app/machineAutoUpdate';
import type { Machine } from '@/sync/storageTypes';

export function MachineManualModeGroup({ machine, online }: { machine: Machine; online: boolean }) {
    const { t } = useTranslation();
    const summary = readMachineAutoLifecycle(machine.daemonState);
    const [busy, setBusy] = useState(false);
    if (summary.supportedCount === 0) return null;

    const disableAll = async () => {
        if (busy || !online || summary.allOff) return;
        setBusy(true);
        try {
            const tasks: Array<Promise<{ ok: true } | { ok: false; error: string }>> = [];
            if (summary.cliAutoUpdate === true) tasks.push(machineSetCliAutoUpdate(machine.id, false));
            if (summary.autoRestart === true) tasks.push(machineSetAutoRestart(machine.id, false));
            if (summary.agentAutoUpdate === true) tasks.push(machineSetAgentAutoUpdate(machine.id, false));
            if (summary.hibernationIdleMs !== null && summary.hibernationIdleMs > 0) tasks.push(machineSetAgentHibernation(machine.id, 0));
            if (tasks.length === 0) return;
            const results = await Promise.all(tasks);
            const errors = results.flatMap((r) => (r.ok ? [] : [r.error]));
            if (errors.length === 0) toast.success(t('autoLifecycle.machineDisableAllDone'));
            else toast.error(t('autoLifecycle.machineDisableAllPartial', { error: errors.join('; ') }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ItemGroup title={t('autoLifecycle.machineTitle')} footer={t('autoLifecycle.machineFooter')}>
            <Item
                title={summary.allOff
                    ? t('autoLifecycle.machineStatusProtected')
                    : t('autoLifecycle.machineStatusActive', { count: summary.enabledCount })}
                right={
                    <Badge tone={summary.allOff ? 'live' : 'muted'}>
                        {summary.allOff ? t('autoLifecycle.machineBadgeProtected') : t('autoLifecycle.machineBadgeActive')}
                    </Badge>
                }
            />
            {!summary.allOff && (
                <Item
                    title={t('autoLifecycle.machineDisableAll')}
                    subtitle={t('autoLifecycle.machineDisableAllSubtitle')}
                    left={<ShieldCheck size={16} />}
                    loading={busy}
                    disabled={!online || busy}
                    onClick={() => void disableAll()}
                />
            )}
        </ItemGroup>
    );
}
