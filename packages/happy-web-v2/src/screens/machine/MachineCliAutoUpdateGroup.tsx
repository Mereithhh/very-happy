/**
 * B-1092 — the machine page's「CLI 自动更新」switch. Rendered only when this
 * daemon run advertises `daemonState.cliAutoUpdate` (old CLIs: nothing). Same
 * single-choice idiom as MachineAutoRestartGroup (Item + Check).
 */
import { useState } from 'react';
import { Check } from 'lucide-react';
import { ItemGroup, Item, toast } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { machineSetCliAutoUpdate } from '@/sync/ops';
import { readMachineCliAutoUpdate } from '@/app/machineAutoUpdate';
import type { Machine } from '@/sync/storageTypes';

export function MachineCliAutoUpdateGroup({ machine, online }: { machine: Machine; online: boolean }) {
    const { t } = useTranslation();
    const current = readMachineCliAutoUpdate(machine.daemonState);
    const [pending, setPending] = useState<boolean | null>(null);
    if (!current) return null;
    const choose = async (enabled: boolean) => {
        if (pending !== null || enabled === current.enabled) return;
        setPending(enabled);
        try {
            const result = await machineSetCliAutoUpdate(machine.id, enabled);
            if (result.ok) toast.success(t('autoLifecycle.cliSaved'));
            else toast.error(`${t('autoLifecycle.cliSaveFailed')}: ${result.error}`);
        } finally {
            setPending(null);
        }
    };
    return (
        <ItemGroup title={t('autoLifecycle.cliTitle')} footer={t('autoLifecycle.cliFooter')}>
            {[true, false].map((enabled) => (
                <Item
                    key={String(enabled)}
                    title={t(enabled ? 'autoLifecycle.cliOn' : 'autoLifecycle.cliOff')}
                    selected={current.enabled === enabled}
                    right={current.enabled === enabled ? <Check size={16} /> : undefined}
                    loading={pending === enabled}
                    disabled={!online || (pending !== null && pending !== enabled)}
                    onClick={() => void choose(enabled)}
                />
            ))}
        </ItemGroup>
    );
}
