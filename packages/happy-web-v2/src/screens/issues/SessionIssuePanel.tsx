import { ExternalLink, GitCompareArrows } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { IssueView } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { Button } from '@/ui';
import { assigneeText, dueText, issuePath, PriorityTag, StatusGlyph, useIssuesBase, useMachineNames } from './IssueParts';
import { columnOf } from './issuesModel';
import { useIssuesCopy } from './issuesCopy';
import './issues.css';

export function SessionIssuePanel({ issue, onChanges }: { issue?: IssueView; onChanges: () => void }) {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const names = useMachineNames();
    const copy = useIssuesCopy();
    const navigate = useNavigate();
    const base = useIssuesBase();
    if (!issue) return <p className="is-linked" role="status">{zh ? '暂无关联任务' : 'No linked issue available'}</p>;
    return <section className="is-linked" aria-label={issue.key}>
        <div className="is-linked-head">
            <span className="is-key mono">{issue.key}</span>
            <StatusGlyph status={issue.status} /> {copy.statuses[columnOf(issue.status)]}
            <PriorityTag priority={issue.priority} copy={copy} />
        </div>
        <h2>{issue.title}</h2>
        <div className="is-linked-head is-muted">
            <span>{copy.assignee} · {assigneeText(issue.assignee, copy, names)}</span>
            {issue.dueAt && <span>{dueText(issue.dueAt, lang)}</span>}
        </div>
        {issue.description && <p>{issue.description}</p>}
        <div className="is-linked-head">
            <Button size="sm" leftIcon={<GitCompareArrows size={14} />} onClick={onChanges}>{zh ? '查看更改' : 'Changes'}</Button>
            <Button size="sm" variant="ghost" leftIcon={<ExternalLink size={14} />} onClick={() => navigate(issuePath(base, issue.key))}>{zh ? '打开任务详情' : 'Open issue'}</Button>
        </div>
    </section>;
}
