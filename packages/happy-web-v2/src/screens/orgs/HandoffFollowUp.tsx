import { useState } from 'react';
import type { OrgAgentHandoffView } from '@slopus/happy-wire';
import { codeQuery } from '@/screens/codeLookup/reference';
import { useCodeLookup } from '@/screens/codeLookup/CodeLookup';
import { apiOrgs } from '@/sync/apiOrgs';
import { Button, Input } from '@/ui';
import { Summary } from '@/ui/Summary';

// Only the last shared exchange, never the execution session, previous attachments or the caller's private context.
export function sharedExchange(question: string, answer: string, zh: boolean) {
    const header = zh ? '上一轮问答（仅供参考）\n问：' : 'Previous exchange (reference only)\nQ: ';
    const prefix = header + question + (zh ? '\n答：' : '\nA: ');
    const value = prefix + answer;
    if (value.length <= 4000) return value;
    return value.slice(0, 3999).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function HandoffFollowUp({ request: h, accountId, orgId, zh, stale, onSent }: {
    request: OrgAgentHandoffView; accountId: string | null; orgId: string; zh: boolean;
    stale: boolean; onSent: (id: string) => void;
}) {
    const [open, setOpen] = useState(false);
    if (!accountId || h.fromAccountId !== accountId || h.orgId !== orgId || h.linkedRoomId || h.mode === 'room'
        || h.status !== 'completed' || !h.resultSummary?.trim() || !h.toAgentId) return null;
    if (!open) return <Button size="sm" disabled={stale} onClick={() => setOpen(true)}>{zh ? '追问' : 'Follow up'}</Button>;
    return <FollowUpForm h={h} zh={zh} stale={stale} cancel={() => setOpen(false)} onSent={onSent} />;
}

function FollowUpForm({ h, zh, stale, cancel, onSent }: {
    h: OrgAgentHandoffView; zh: boolean; stale: boolean; cancel: () => void; onSent: (id: string) => void;
}) {
    const [question, setQuestion] = useState('');
    const [context, setContext] = useState(() => sharedExchange(h.intent, h.resultSummary!, zh));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const lookup = useCodeLookup(question + '\n' + context, zh, h.fromAccountId, JSON.stringify([h.orgId, h.id, h.toAgentId]), () => {
        if (codeQuery(question)) setQuestion('');
        if (codeQuery(context)) setContext('');
    });
    const disabled = busy || stale || lookup.intercept || !question.trim();
    const send = async () => {
        if (disabled) return;
        setBusy(true);
        setError('');
        try {
            const { handoff } = await apiOrgs.createHandoff(h.orgId, {
                toAgentId: h.toAgentId, teamId: h.teamId ?? null, mode: 'ask',
                intent: question.trim(), verifiedFacts: context.trim() || undefined,
            });
            cancel();
            onSent(handoff.id);
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '追问失败，请重试。' : 'Could not send. Try again.'));
            setBusy(false);
        }
    };
    return <div className="org-follow-up" data-vh-transient-draft={question || context !== sharedExchange(h.intent, h.resultSummary!, zh) ? '' : undefined}>
        <Input autoFocus maxLength={2000} disabled={busy} value={question} onChange={e => setQuestion(e.target.value)}
            onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
                if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busy) cancel();
            }}
            label={(zh ? '只读追问 @' : 'Ask a read-only follow-up to @') + h.toAgentHandle} />
        {lookup.panel}
        <details>
            <Summary>{zh ? '随问题发送的背景（可编辑或清空）' : 'Context to send (edit or clear)'}</Summary>
            <textarea className="vh-input" disabled={busy} rows={4} maxLength={4000} aria-label={zh ? '追问背景' : 'Follow-up context'}
                value={context} onChange={e => setContext(e.target.value)} />
        </details>
        <div className="org-faint">{zh ? '默认附上轮问答摘录，是否需要审批取决于当前权限。' : 'Includes the last exchange only. Current approval rules apply.'}</div>
        {error && <div role="alert">{error}</div>}
        <div className="org-actions">
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={cancel}>{zh ? '取消' : 'Cancel'}</Button>
            <Button type="button" onClick={() => void send()} size="sm" variant="primary" disabled={disabled} loading={busy}>{zh ? '发送追问' : 'Send follow-up'}</Button>
        </div>
    </div>;
}
