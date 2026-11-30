/** C-143: the session-info line that says why this session's answers have no 👍/👎 (null = nothing to say). */
import { useMemo } from 'react';
import { useSession, useSessionMessages } from '@/sync/storage';
import { useInstanceConfig } from '@/sync/apiModelFeedback';
import { useTranslation } from '@/i18n/useTranslation';
import { countTaggedAnswers, modelFeedbackOffReason } from './modelFeedbackPolicy';
import { modelFeedbackCopy } from './modelFeedbackCopy';

export function useModelFeedbackOffText(sessionId: string): { label: string; text: string } | null {
    const config = useInstanceConfig();
    const session = useSession(sessionId);
    const { messages } = useSessionMessages(sessionId);
    const { lang } = useTranslation();
    const answers = useMemo(() => countTaggedAnswers(messages as any), [messages]);
    const reason = modelFeedbackOffReason(config, session?.metadata?.modelTagging, answers);
    if (!reason) return null;
    const copy = modelFeedbackCopy(lang);
    return { label: copy.offLabel, text: copy.off[reason] };
}
