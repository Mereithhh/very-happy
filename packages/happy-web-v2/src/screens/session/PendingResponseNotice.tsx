import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';
import type { Session } from '@/sync/storageTypes';
import type { Message } from '@/sync/typesMessage';
import { useTranslation } from '@/i18n/useTranslation';
import { Spinner, useToast } from '@/ui';
import { formatElapsed } from './format';
import {
    derivePendingResponse,
    findPendingResponseCandidate,
    PENDING_RESPONSE_MAX_AGE_MS,
} from './pendingResponse';
import './pendingResponse.css';

export function PendingResponseNotice({
    sessionId,
    session,
    chronological,
    sessionLive,
    hasLiveDraft,
}: {
    sessionId: string;
    session: Session | null | undefined;
    chronological: readonly Message[];
    sessionLive: boolean;
    hasLiveDraft: boolean;
}) {
    const { t } = useTranslation();
    const toast = useToast();
    const hasPendingPermission = Object.keys(session?.agentState?.requests ?? {}).length > 0;
    const backgroundTasks = session?.archivedAt != null
        ? 0
        : (session?.agentState?.backgroundTasks?.tasks?.length ?? 0);

    const candidate = useMemo(
        () => findPendingResponseCandidate(chronological, {
            sessionOnline: session?.presence === 'online',
            sessionArchived: session?.archivedAt != null,
            sessionLive,
            hasLiveDraft,
            hasPendingPermission,
        }),
        [chronological, session?.presence, session?.archivedAt, sessionLive, hasLiveDraft, hasPendingPermission],
    );

    const [now, setNow] = useState(() => Date.now());
    const [restarting, setRestarting] = useState(false);

    useEffect(() => {
        if (!candidate) {
            setRestarting(false);
            return;
        }
        const current = Date.now();
        setNow(current);
        if (current - candidate.startedAt >= PENDING_RESPONSE_MAX_AGE_MS) return;
        const timer = setInterval(() => setNow(Date.now()), 1_000);
        return () => clearInterval(timer);
    }, [candidate?.messageId, candidate?.startedAt]);

    const view = derivePendingResponse(candidate, { now, backgroundTasks });
    if (!view) return null;

    const canRestart = Boolean(session?.metadata?.machineId && session?.presence === 'online' && session?.archivedAt == null);
    const label = view.phase === 'waiting'
        ? (view.kind === 'compact' ? t('session.chat.pendingCompactWaiting') : t('session.chat.pendingPromptWaiting'))
        : view.kind === 'compact'
            ? (view.backgroundTasks > 0
                ? t('session.chat.pendingCompactSlowBackground', { count: view.backgroundTasks })
                : t('session.chat.pendingCompactSlow'))
            : (view.backgroundTasks > 0
                ? t('session.chat.pendingPromptSlowBackground', { count: view.backgroundTasks })
                : t('session.chat.pendingPromptSlow'));

    const onRestart = async () => {
        if (restarting) return;
        setRestarting(true);
        try {
            const { restartBrokenSession } = await import('@/app/sessionRestartAction');
            const ok = await restartBrokenSession(sessionId);
            if (!ok) {
                setRestarting(false);
                toast.error?.(t('session.chat.pendingRestartFailed'));
            }
        } catch {
            setRestarting(false);
            toast.error?.(t('session.chat.pendingRestartFailed'));
        }
    };

    return (
        <div
            className={`prn prn--${view.phase}`}
            role="status"
            aria-live="polite"
            data-testid="pending-response-notice"
            data-pending-kind={view.kind}
            data-pending-phase={view.phase}
        >
            {view.phase === 'waiting'
                ? <Spinner size={12} />
                : <AlertTriangle size={13} className="prn-icon" aria-hidden />}
            <span className="prn-label">{label}</span>
            <span className="prn-sep" aria-hidden>·</span>
            <span className="prn-elapsed">{formatElapsed(view.elapsedSeconds)}</span>
            {view.phase === 'slow' && canRestart && (
                <button
                    type="button"
                    className="prn-action"
                    disabled={restarting}
                    aria-busy={restarting}
                    onClick={() => void onRestart()}
                >
                    {restarting ? <Spinner size={11} /> : <RotateCw size={12} aria-hidden />}
                    <span>{restarting ? t('session.chat.pendingRestarting') : t('session.chat.pendingRestartAction')}</span>
                </button>
            )}
        </div>
    );
}
