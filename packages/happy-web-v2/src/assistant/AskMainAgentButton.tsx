/**
 * B-990 — the 「交给主 agent」 button every surface uses. The surface passes
 * its own class (so it sits in that surface's action row) and a builder; the
 * request is built at click time, so it reflects the latest data.
 */
import { Bot } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { askMainAgent } from './mainAgentStore';
import type { AskMainAgentRequest } from './askMainAgent';

export type AskMainAgentEntry = 'board' | 'run' | 'issue' | 'team' | 'notification' | 'file';

const LABELS: Record<'zh' | 'en', Record<AskMainAgentEntry, string>> = {
    zh: {
        board: '交给主 agent 处理',
        run: '让主 agent 查',
        issue: '交给主 agent 安排',
        team: '问主 agent 这个团队怎么样',
        notification: '问主 agent 这是怎么回事',
        file: '交给主 agent',
    },
    en: {
        board: 'Hand to main agent',
        run: 'Ask main agent why',
        issue: 'Let main agent plan it',
        team: 'Ask main agent about this team',
        notification: 'Ask main agent what this is',
        file: 'Hand to main agent',
    },
};

export function askMainAgentLabel(entry: AskMainAgentEntry, lang: string): string {
    return LABELS[lang.startsWith('zh') ? 'zh' : 'en'][entry];
}

export function AskMainAgentButton({ entry, build, className, iconOnly = false, iconSize = 13, onAsked }: {
    entry: AskMainAgentEntry;
    build: (lang: string) => AskMainAgentRequest;
    className?: string;
    /** a compact header: icon with the label as tooltip / accessible name */
    iconOnly?: boolean;
    iconSize?: number;
    onAsked?: () => void;
}) {
    const { lang } = useTranslation();
    const label = askMainAgentLabel(entry, lang);
    return (
        <button type="button" className={className} data-testid={`ask-main-agent-${entry}`}
            aria-label={iconOnly ? label : undefined} title={label}
            onClick={(e) => {
                e.stopPropagation();
                askMainAgent(build(lang), lang);
                onAsked?.();
            }}>
            <Bot size={iconSize} aria-hidden />{!iconOnly && <span>{label}</span>}
        </button>
    );
}
