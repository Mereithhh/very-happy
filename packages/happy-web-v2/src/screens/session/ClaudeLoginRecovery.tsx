import { lazy, Suspense, useState } from 'react';
import { isSharedWithMe } from '@/app/sessionAccess';
import { composerGate } from '@/app/sessionRestoreRules';
import { isMirrorSession } from '@/assistant/assistantSession';
import { useTranslation } from '@/i18n/useTranslation';
import { storage, useMachine, useSession } from '@/sync/storage';
import { accountsForAgent, type AgentProfileSummary } from '@/sync/agentProfiles';
import { SwitchAccountDialog } from './AccountUnavailableBanner';
import { pendingSwitchFor, sessionAccountFacts, switchSessionAccount, useSessionAccount } from './sessionAccount';

const AddAccountDialog = lazy(async () => ({ default: (await import('@/components/accounts/AddAccountDialog')).AddAccountDialog }));

// Authentication errors in old transcripts survive a daemon upgrade. Act on
// the current owner and binding only; never sign into the machine on their behalf.
export function ClaudeLoginRecovery({ sessionId }: { sessionId: string }) {
    const { t } = useTranslation();
    const session = useSession(sessionId);
    const machine = useMachine(session?.metadata?.machineId ?? '');
    const { facts, restarting, openSettings, openMachine } = useSessionAccount(sessionId, machine);
    const [choice, setChoice] = useState<'add' | 'switch' | null>(null);
    if (!session || isSharedWithMe(session) || isMirrorSession(session) || session.archivedAt != null
        || session.thinking || composerGate(session) !== 'send' || restarting || !machine?.active
        || facts?.agent !== 'claude' || facts.profile !== null || !facts.capable || !facts.online
        || !facts.state?.kinds.includes('claude-api')) return null;
    const machineId = facts.machineId;
    const canSwitch = () => {
        const state = storage.getState();
        const latest = state.sessions[sessionId];
        const host = state.machines[machineId];
        const current = sessionAccountFacts(latest, host);
        return !!latest && !latest.thinking && !isSharedWithMe(latest) && !isMirrorSession(latest)
            && latest.archivedAt == null && composerGate(latest) === 'send' && !!host?.active
            && current?.machineId === machineId && current.agent === 'claude' && current.profile === null
            && current.capable && current.online && !!current.state?.kinds.includes('claude-api')
            && !pendingSwitchFor(sessionId, current.profile);
    };
    const offerSwitch = (target: AgentProfileSummary) => {
        if (canSwitch()) void switchSessionAccount({ sessionId, facts, target, working: false, canSwitch }, t);
    };
    return <span className="msg-event-restart" data-testid="claude-login-recovery">
        <button type="button" className="msg-event-restart-btn" onClick={() => setChoice('add')}>{t('session.chat.addClaudeApi')}</button>
        {accountsForAgent(facts.state, 'claude').length > 0 &&
            <button type="button" className="msg-event-restart-btn" onClick={() => setChoice('switch')}>{t('accounts.bannerSwitch')}</button>}
        {choice === 'add' && <Suspense fallback={null}>
            <AddAccountDialog key={machineId} open onOpenChange={open => { if (!open) setChoice(null); }}
                machineId={machineId} machineName={facts.machineName} kinds={['claude-api']}
                recovery={{ model: session.metadata?.currentModelCode || session.metadata?.stickyModel || undefined, onVerified: offerSwitch }} />
        </Suspense>}
        {choice === 'switch' && <SwitchAccountDialog sessionId={sessionId} facts={facts} onClose={() => setChoice(null)}
            openSettings={openSettings} openMachine={openMachine} canSwitch={canSwitch} />}
    </span>;
}
