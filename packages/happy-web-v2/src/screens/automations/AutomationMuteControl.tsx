/**
 * B-989 「失败时不叫主 agent（7 天 / 一直）」 — the automation detail page (`variant="section"`, a
 * segmented choice) and the wake card's 自动化运行失败 line (`variant="inline"`, two small actions or the
 * mute in force + 恢复). Writes `vh.main-agent-config.v1`.mutedAutomations (assistant/mainAgentMutes).
 */
import { useEffect, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { useTranslation } from '@/i18n/useTranslation';
import { Segmented, toast } from '@/ui';
import { loadMainAgentConfig, useMainAgentStore } from '@/assistant/mainAgentStore';
import { currentMute, muteCopy, saveAutomationMute, type MuteChoice } from '@/assistant/mainAgentMutes';

function useMute(automationId: string) {
    const { credentials } = useAuth();
    const configStatus = useMainAgentStore((s) => s.configStatus);
    const configRaw = useMainAgentStore((s) => s.configRaw);
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (credentials && configStatus === 'idle') void loadMainAgentConfig(credentials); }, [credentials, configStatus]);
    const mute = currentMute(configRaw, automationId, Date.now());
    const choice: MuteChoice = !mute ? 'off' : mute.until === null ? 'forever' : 'week';
    const set = async (next: MuteChoice, copy: ReturnType<typeof muteCopy>) => {
        if (!credentials || busy) return;
        setBusy(true);
        try {
            if (await saveAutomationMute(credentials, automationId, next)) toast.success(copy.saved);
            else toast.error(copy.failed);
        } catch { toast.error(copy.failed); } finally { setBusy(false); }
    };
    return { mute, choice, busy, ready: configStatus === 'ready' && !!credentials, set };
}

export function AutomationMuteControl({ automationId, variant }: { automationId: string; variant: 'section' | 'inline' }) {
    const { lang } = useTranslation();
    const copy = muteCopy(lang);
    const { mute, choice, busy, ready, set } = useMute(automationId);
    const when = mute?.until ? new Date(mute.until).toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

    if (variant === 'inline') {
        return (
            <span className="sp-mute" data-testid="automation-mute-inline" data-muted={mute ? 'true' : undefined}>
                {mute ? <>
                    <span className="sp-mute-state">{mute.until === null ? copy.mutedForever : copy.mutedUntil(when)}</span>
                    <button type="button" className="sp-mute-btn" disabled={!ready || busy} onClick={() => void set('off', copy)}>{copy.unmute}</button>
                </> : <>
                    <span className="sp-mute-state">{copy.label}</span>
                    <button type="button" className="sp-mute-btn" disabled={!ready || busy} onClick={() => void set('week', copy)}>{copy.week}</button>
                    <button type="button" className="sp-mute-btn" disabled={!ready || busy} onClick={() => void set('forever', copy)}>{copy.forever}</button>
                </>}
            </span>
        );
    }
    return (
        <section className="au-section" data-testid="automation-mute">
            <h2 className="au-section-title">{copy.label}</h2>
            <Segmented label={copy.label} value={choice} disabled={!ready || busy}
                options={[{ value: 'off', label: copy.off }, { value: 'week', label: copy.week }, { value: 'forever', label: copy.forever }]}
                onChange={(next) => void set(next, copy)} />
            <p className="au-muted au-section-empty">{mute ? (mute.until === null ? copy.mutedForever : copy.mutedUntil(when)) : copy.hint}</p>
        </section>
    );
}
