/**
 * B-1021 「升级旧版会话…」 — every live session, on every machine, still running
 * an older CLI than its daemon, with ONE button that restarts the checked idle
 * ones in place (conversation kept). Opened from a 「旧版」 row's menu, so the
 * owner no longer has to visit each machine page (B-894) to find the batch.
 *
 * Rules are app/staleSessionsBatch.ts (same skips, team sessions unchecked,
 * daemon `ifIdle` refusal); the restart is restartIdleStaleSessions.
 */
import { useMemo, useState } from 'react';
import { create } from 'zustand';
import { Badge, Button, Checkbox, toast } from '@/ui';
import { Modal } from '@/modal';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, useAllSessions } from '@/sync/storage';
import { backgroundTaskCount, useHeartbeatLeaseBump } from '@/sync/heartbeatLease';
import { getSessionName } from '@/utils/sessionUtils';
import { machineLabel } from '@/utils/machineUtils';
import { readMachineAutoRestart } from '@/app/autoRestartPolicy';
import { crossMachineRestartIds, staleSessionsAcrossMachines, type StaleSessionSkip } from '@/app/staleSessionsBatch';
import { restartIdleStaleSessions, useSessionRestart } from '@/app/sessionRestartAction';
import { DialogBackdrop } from '@/ui/DialogBackdrop';
import { DialogHead } from '@/ui/DialogHead';
import '@/screens/sessions/newsession.css';
import '@/screens/projects/projects.css';

export const useStaleSessionsDialog = create<{ open: boolean; show: () => void; hide: () => void }>((set) => ({
    open: false,
    show: () => set({ open: true }),
    hide: () => set({ open: false }),
}));

const SKIP_KEY: Record<StaleSessionSkip, 'staleSessions.skipTurnActive' | 'staleSessions.skipPendingRequest' | 'staleSessions.skipBackgroundTasks' | 'staleSessions.skipRestarting' | 'staleSessions.skipProtected'> = {
    'turn-active': 'staleSessions.skipTurnActive',
    'pending-request': 'staleSessions.skipPendingRequest',
    'background-tasks': 'staleSessions.skipBackgroundTasks',
    restarting: 'staleSessions.skipRestarting',
    protected: 'staleSessions.skipProtected',
};

export function StaleSessionsDialog() {
    const open = useStaleSessionsDialog((s) => s.open);
    const hide = useStaleSessionsDialog((s) => s.hide);
    if (!open) return null;
    return <StaleSessionsDialogBody onClose={hide} />;
}

function StaleSessionsDialogBody({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const machines = useAllMachines();
    const sessions = useAllSessions();
    const leaseBump = useHeartbeatLeaseBump((s) => s.bump);
    const restartStates = useSessionRestart((s) => s.states);
    const groups = useMemo(() => staleSessionsAcrossMachines(machines, sessions, {
        backgroundTasks: (id) => backgroundTaskCount(id),
        autoRestart: (m) => readMachineAutoRestart(m.daemonState),
        restarting: (id) => { const st = restartStates[id]; return !!st && st.phase !== 'failed'; },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [machines, sessions, restartStates, leaseBump]);
    const [choices, setChoices] = useState<Record<string, boolean>>({});
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [skipped, setSkipped] = useState<Record<string, StaleSessionSkip>>({});
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const selected = new Set(groups.flatMap((g) => g.entries.filter((e) => choices[e.id] ?? e.defaultSelected).map((e) => e.id)));
    const ids = crossMachineRestartIds(groups, selected);

    const run = async () => {
        if (ids.length === 0 || running) return;
        const ok = await Modal.confirm(t('staleSessions.confirmTitle', { count: ids.length }), t('staleSessions.confirmBody'), {
            confirmText: t('staleSessions.confirmAction'),
        });
        if (!ok) return;
        setRunning(true);
        try {
            const outcomes = await restartIdleStaleSessions(ids, { onProgress: (done, total) => setProgress({ done, total }) });
            const restarted = outcomes.filter((o) => o.result === 'restarted').length;
            const nowSkipped = Object.fromEntries(outcomes.flatMap((o) => o.result === 'skipped' ? [[o.id, o.reason]] : []));
            const failed = outcomes.filter((o) => o.result === 'failed').length;
            setSkipped(nowSkipped);
            const summary = t('staleSessions.done', { restarted, skipped: Object.keys(nowSkipped).length, failed });
            if (failed > 0) toast.error(summary); else toast.success(summary);
        } finally {
            setRunning(false);
            setProgress(null);
        }
    };

    return (
        <DialogBackdrop className="ns-backdrop vh-dialog-overlay" onClose={onClose}>
            <div className="ns-card vh-dialog" role="dialog" aria-modal="true" aria-labelledby="ssd-title" data-testid="stale-sessions-dialog" onClick={(e) => e.stopPropagation()}>
                <DialogHead title={t('staleSessions.allTitle')} titleId="ssd-title" description={t('staleSessions.allDescription')} onClose={onClose} />
                {groups.length === 0 ? (
                    <p className="pj-muted mtp-note">{t('staleSessions.allEmpty')}</p>
                ) : groups.map((g) => (
                    <div key={g.machine.id}>
                        <div className="ns-label">{`${machineLabel(g.machine)} · ${g.entries.length}`}</div>
                        {g.block === 'needs-cli-upgrade' && <p className="pj-muted mtp-note">{t('staleSessions.needsCliUpgrade')}</p>}
                        <div className="mtp-list">
                            {g.entries.map((e) => {
                                const session = byId.get(e.id);
                                const skip = e.skip ?? skipped[e.id] ?? null;
                                const name = session ? getSessionName(session) : e.id.slice(0, 8);
                                const note = [
                                    t('staleSessions.versions', { from: e.notice.sessionVersion, to: e.notice.machineVersion }),
                                    e.team ? t('staleSessions.team') : '',
                                    skip ? t(SKIP_KEY[skip]) : '',
                                ].filter(Boolean).join(' · ');
                                return (
                                    <Checkbox
                                        key={e.id}
                                        className="mtp-item"
                                        checked={!g.block && e.skip === null && selected.has(e.id)}
                                        disabled={g.block !== null || e.skip !== null || running}
                                        aria-label={t('staleSessions.select', { name })}
                                        onCheckedChange={(checked) => setChoices((c) => ({ ...c, [e.id]: checked }))}
                                    >
                                        <span>{name}</span>
                                        <span className="pj-muted">{` · ${note}`}</span>
                                        {skip && <> <Badge dot={false} tone="muted">{t('staleSessions.skipped')}</Badge></>}
                                    </Checkbox>
                                );
                            })}
                        </div>
                    </div>
                ))}
                <p className="pj-muted mtp-note">{t('staleSessions.footer')}</p>
                <div className="ns-actions vh-dialog-foot">
                    <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
                    <Button variant="primary" loading={running && !progress} disabled={ids.length === 0 || running} onClick={() => void run()}>
                        {progress ? t('staleSessions.progress', progress) : t('staleSessions.restartIdle', { count: ids.length })}
                    </Button>
                </div>
            </div>
        </DialogBackdrop>
    );
}
