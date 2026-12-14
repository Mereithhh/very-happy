import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useState } from 'react';
import { orgReadOnlyMode, type OrgAgentHandoffMode, type OrgDiscoverableAgentView } from '@slopus/happy-wire';
import { Button, Segmented } from '@/ui';
import './botRequestOptions.css';

export function peersFirst(agents: readonly OrgDiscoverableAgentView[], accountId: string | null) {
    return [...agents].sort((a, b) => Number(a.ownerAccountId === accountId) - Number(b.ownerAccountId === accountId));
}

export function readOnlyWarning(bot: OrgDiscoverableAgentView | undefined, mode: OrgAgentHandoffMode, zh: boolean) {
    if (!bot || (mode !== 'ask' && bot.permissionTier !== 'readonly') || orgReadOnlyMode(bot.harness)) return null;
    return zh ? '这个 Bot 不支持只读提问，请选用 Claude Code 或 Codex 的 Bot。'
        : 'This bot cannot answer read-only questions. Choose a Claude Code or Codex bot.';
}

export function requestModeLabel(mode: OrgAgentHandoffMode, zh: boolean) {
    if (mode === 'room') return zh ? '群聊' : 'Room';
    return mode === 'ask' ? (zh ? '只读提问' : 'Ask only') : (zh ? '委派任务' : 'Delegate task');
}

export function BotRequestOptions({ zh, mode, onMode, facts, onFacts }: {
    zh: boolean;
    mode: OrgAgentHandoffMode;
    onMode: (value: OrgAgentHandoffMode) => void;
    facts: string;
    onFacts: (value: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const id = useId();
    // Anything beyond a read-only question stays visible until explicitly cleared.
    const changed = !!facts.trim() || mode !== 'ask';
    const expanded = open || changed;
    return <div className="bot-request-options">
        {changed ? <Button size="sm" variant="ghost" onClick={() => {
            onMode('ask');
            onFacts('');
            setOpen(false);
        }}>{zh ? '清除背景并恢复只读提问' : 'Clear context and return to ask only'}</Button>
            : <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => setOpen(!open)}>
                {zh ? '补充背景或委派任务' : 'Add context or delegate a task'}
                {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </Button>}
        {expanded && <>
            <Segmented<OrgAgentHandoffMode> label={zh ? '帮忙方式' : 'Request type'} value={mode} onChange={onMode}
                options={(['ask', 'delegate'] as const).map(value => ({ value, label: requestModeLabel(value, zh) }))} />
            <label className="vh-field__label" htmlFor={id}>{zh ? '给对方的背景（可选）' : 'Context to share (optional)'}</label>
            <div className="vh-input-wrap">
                <textarea id={id} className="vh-input" rows={2} value={facts} maxLength={4000}
                    placeholder={zh ? '只写可以分享的事实或路径' : 'Include only facts or paths you can share'}
                    onChange={e => onFacts(e.target.value)} />
            </div>
        </>}
    </div>;
}
