/**
 * B-993: hold-to-talk for the main agent composer.
 *
 * Reuses the voice form's recorder (useHoldToTalk → recorderMachine, streaming
 * ASR with batch fallback, <500ms mis-tap discard, cancel on hide / mute).
 * Unlike the old /assistant form it NEVER sends: the transcript is handed to
 * `onTranscript`, which puts it in the composer for the owner to edit and send.
 * Nothing is played back (no replies read aloud), so the iOS playback unlock is
 * not needed; the optional start / stop cues prime their own context in the press.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import { Spinner, toast } from '@/ui';
import { useAuth } from '@/auth/AuthContext';
import { useTranslation } from '@/i18n/useTranslation';
import { useSetting } from '@/sync/storage';
import { mintVoiceStreamToken, transcribeAudio } from '@/sync/apiVoice';
import { useHoldToTalk } from '@/assistant/useHoldToTalk';
import { playEarcon, primeEarcons, vibrateSafe } from '@/assistant/earcons';
import { micErrorKind } from './mainAgentVoice';
import { mainAgentVoiceCopy } from './mainAgentVoiceCopy';
import './mainAgentVoice.css';

export function MainAgentVoiceButton({ onTranscript, disabled }: { onTranscript: (text: string) => void; disabled?: boolean }) {
    const { lang } = useTranslation();
    const copy = mainAgentVoiceCopy(lang);
    const { credentials } = useAuth();
    const language = useSetting('voiceAssistantLanguage');
    const pttSound = useSetting('voicePttSound');
    const soundRef = useRef(pttSound);
    soundRef.current = pttSound;
    const btnRef = useRef<HTMLButtonElement | null>(null);
    const [partial, setPartial] = useState<string | null>(null);

    const hold = useHoldToTalk({
        transcribe: async (b64, mime) => {
            if (!credentials) throw new Error('signed out');
            return transcribeAudio(credentials, b64, mime, language ?? undefined);
        },
        streaming: {
            mintToken: async () => {
                if (!credentials) return null;
                const res = await mintVoiceStreamToken(credentials, 'stt');
                return res.kind === 'ok' ? res.token : null;
            },
            onPartial: setPartial,
            languageCode: language,
        },
        onText: onTranscript,
        onRecordingStarted: () => {
            if (soundRef.current) playEarcon('start');
            vibrateSafe(30);
        },
        onLevel: (level) => btnRef.current?.style.setProperty('--ma-voice-level', level.toFixed(3)),
        onMicError: (error) => toast.error(micErrorKind(error) === 'denied' ? copy.micDenied : copy.micUnavailable),
        onNoText: (reason) => toast.show(reason === 'failed' ? copy.failed : copy.empty, reason === 'failed' ? 'error' : 'info'),
        disabled: disabled || !credentials,
    });

    // end cue: recording → transcribing = released; recording → idle = cancelled / mis-tap
    const prevRef = useRef(hold.state);
    useEffect(() => {
        const prev = prevRef.current;
        prevRef.current = hold.state;
        if (prev !== 'recording' || !soundRef.current) return;
        playEarcon(hold.state === 'transcribing' ? 'stop' : 'cancel');
    }, [hold.state]);

    const onPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
        if (soundRef.current) primeEarcons();
        hold.handlers.onPointerDown(e);
    }, [hold.handlers]);

    const caption = hold.state === 'transcribing' ? (partial || copy.transcribing)
        : hold.state === 'recording' ? (partial || copy.recording) : null;
    const label = hold.state === 'recording' ? copy.recording : hold.state === 'transcribing' ? copy.transcribing : copy.holdToTalk;

    return (
        <>
            {caption !== null && <div className="ma-voice-live" role="status" aria-live="polite" data-partial={!!partial}>{caption}</div>}
            <button
                ref={btnRef}
                type="button"
                className="ma-voice-btn"
                data-state={hold.state}
                disabled={disabled || !credentials || hold.state === 'transcribing'}
                aria-label={label}
                aria-pressed={hold.state === 'recording'}
                title={copy.holdToTalk}
                onPointerDown={onPointerDown}
                onPointerUp={hold.handlers.onPointerUp}
                onPointerCancel={hold.handlers.onPointerCancel}
                onContextMenu={hold.handlers.onContextMenu}
            >
                {hold.state === 'transcribing' ? <Spinner size={16} /> : <Mic size={18} aria-hidden />}
            </button>
        </>
    );
}
