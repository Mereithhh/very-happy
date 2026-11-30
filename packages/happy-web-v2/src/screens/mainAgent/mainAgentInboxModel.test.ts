// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';
import { mainAgentWaitingCount } from '@/assistant/mainAgentEntries';
import { buildMainAgentInbox } from './mainAgentInboxModel';

function card(id: string, sessionId: string, patch: Partial<AttentionItem> = {}): AttentionItem {
    return {
        id, sessionId, title: id, kind: 'report', source: 'agent', state: 'open', needsOwner: false,
        teamId: null, projectId: null, key: null, bodyMd: null, options: null, links: null, anchor: null,
        firstReply: null, replyToId: null, inferred: false, ownerChoice: null, ownerNote: null, resolvedBy: null,
        resolveNote: null, repostCount: 0, createdAt: 1, updatedAt: 1, resolvedAt: null, pushedAt: null, version: 1,
        ...patch,
    };
}

it('lists the same waiting items the sidebar counts, including in-progress and inferred items', () => {
    const bySession = {
        main: [
            card('decision', 'main', { kind: 'decision', needsOwner: true, updatedAt: 30 }),
            card('status', 'main'),
            card('closed', 'main', { needsOwner: true, state: 'resolved' }),
        ],
        other: [
            card('working', 'other', { needsOwner: true, state: 'in_progress', updatedAt: 20 }),
            card('draft', 'other', { needsOwner: true, inferred: true, updatedAt: 40 }),
            card('info', 'other'),
        ],
    };
    const items = buildMainAgentInbox(bySession, 'main');
    expect(items.waiting.map((it) => it.id)).toEqual(['draft', 'decision', 'working']);
    expect(items.reports.map((it) => it.id)).toEqual(['status']);
    expect(items.closedReports.map((it) => it.id)).toEqual(['closed']);
    expect(items.waiting).toHaveLength(mainAgentWaitingCount(bySession));
    expect(buildMainAgentInbox(null, 'main')).toEqual({ waiting: [], reports: [], closedReports: [] });
    expect(buildMainAgentInbox(bySession, null).waiting).toEqual(items.waiting);
});

it('uses the latest 20 main agent reports and decisions across states, excluding other sources and kinds', () => {
    const main = Array.from({ length: 22 }, (_, i) => card(`item-${i}`, 'main', {
        createdAt: i,
        updatedAt: i === 0 ? 1000 : i,
        kind: i % 2 ? 'report' : 'decision',
        state: i < 5 ? 'resolved' : 'open',
    }));
    const items = buildMainAgentInbox({
        main: [
            ...main,
            card('owner-post', 'main', { source: 'owner', createdAt: 500 }),
            card('blocked', 'main', { kind: 'blocked', createdAt: 500 }),
        ],
        other: [card('another-session', 'other', { createdAt: 500 })],
    }, 'main');
    expect(items.reports.map((it) => it.id)).toEqual(main.slice(5).reverse().map((it) => it.id));
    expect(items.closedReports.map((it) => it.id)).toEqual(['item-4', 'item-3', 'item-2']);
});
