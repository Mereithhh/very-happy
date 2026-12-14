import { createHash } from 'node:crypto';
import { normalizeOrgTeamSettings } from '@slopus/happy-wire';
import { db } from '@/storage/db';

// Called only after Octokit verification. Never copy GitHub bodies, authors or private repository activity.
export async function recordGithubActivity(event: {
    type: 'pull_request' | 'issues'; url: string; action: string; updatedAt: string; private: boolean;
}) {
    if (event.private !== false || !['opened', 'closed', 'reopened', 'merged', 'synchronize', 'ready_for_review'].includes(event.action)) return;
    const pr = event.type === 'pull_request';
    const match = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/[1-9]\d*$/.exec(event.url);
    if (!match || (match[1] === 'pull') !== pr) return;
    const linked = await db.orgTeamIssue.findMany({
        where: { archivedAt: null, ...(pr ? { prUrl: event.url } : { githubIssueUrl: event.url }) },
        select: { id: true, team: { select: { settings: true, archivedAt: true } } },
    });
    for (const issue of linked) {
        if (issue.team.archivedAt || !normalizeOrgTeamSettings(issue.team.settings).githubActivity) continue;
        // Stable across redelivery even if the transport delivery id changes.
        const id = 'gh_' + createHash('sha256').update(JSON.stringify([issue.id, event.url, event.action, event.updatedAt])).digest('hex');
        await db.orgTeamIssueComment.upsert({
            where: { id }, update: {},
            create: {
                id, issueId: issue.id, kind: 'milestone', authorKind: 'system',
                body: 'GitHub · ' + event.action + ' · ' + event.url, metadata: { updatedAt: event.updatedAt },
            },
        });
    }
}
