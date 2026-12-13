import { Check, CornerUpLeft } from 'lucide-react';
import type { IssueView } from '@slopus/happy-wire';
import { acceptIssue } from '@/sync/issuesStore';
import { toast } from '@/ui';
import { confirmReturn } from './IssueDecisions';
import { useIssuesCopy } from './issuesCopy';

export function IssueReviewActions({ issue, busy, guard }: {
    issue: IssueView;
    busy: boolean;
    guard: (key: string, work: () => Promise<unknown>, success?: string) => Promise<void>;
}) {
    const copy = useIssuesCopy();
    if (issue.status !== 'in_review') return null;
    return (
        <div className="is-review-bar" data-testid="issue-review-bar">
            <span>{issue.key} · {copy.statuses.in_review}</span>
            <span className="is-dec-acts">
                <button type="button" className="is-primary" disabled={!!busy} onClick={() => void guard('done', () => acceptIssue(issue.id), copy.accepted)}><Check size={14} aria-hidden />{copy.accept}</button>
                <button type="button" className="is-soft" disabled={!!busy} onClick={() => void guard('ret', async () => { if (await confirmReturn(issue, copy)) toast.success(copy.rejected); })}><CornerUpLeft size={14} aria-hidden />{copy.reject}</button>
            </span>
        </div>
    );
}
