// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createReducer, reducer } from '@/sync/reducer/reducer';
import { normalizeRawMessage, type NormalizedMessage } from '@/sync/typesRaw';
import type { Message } from '@/sync/typesMessage';
import { buildChatRows } from '../chatTurns';
import { ActivityMessages } from '../ActivityMessages';
import { MessageView } from '../MessageView';

const config = vi.hoisted(() => ({ modelFeedback: { enabled: true, scope: 'tagged' as 'tagged' | 'all' } }));
vi.mock('@/sync/apiModelFeedback', () => ({ useInstanceConfig: () => config, useModelFeedbackRating: () => null }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, lang: 'en' }) }));
vi.mock('../Markdown', () => ({ Markdown: ({ text, hideOptions }: { text: string; hideOptions?: boolean }) =>
    <span data-options={hideOptions ? undefined : 'active'}>{text}</span> }));

const user = (seq: number): NormalizedMessage => ({ role: 'user', id: 'u' + seq, seq, createdAt: seq, localId: null, isSidechain: false, content: { type: 'text', text: 'Question' } });
const envelope = (seq: number, turn: string, ev: Record<string, unknown>) => ({
    ...normalizeRawMessage(String(seq), null, seq, { role: 'session', content: { id: String(seq), time: seq, role: 'agent', turn, ev } } as never)!, seq,
});
const text = (seq: number, turn: string) => envelope(seq, turn, { t: 'text', text: 'Response ' + seq + '\n<options><option>Next</option></options>' });
const end = (seq: number, turn: string, ids?: string[], status = 'completed') =>
    envelope(seq, turn, { t: 'turn-end', status, ...(ids ? { modelRequestIds: ids } : {}) });

function transcript(...pages: NormalizedMessage[][]) {
    const state = createReducer(), byId = new Map<string, Message>();
    for (const page of pages) for (const message of reducer(state, page).messages) byId.set(message.id, message);
    return [...byId.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

function render(messages: Message[], live = false, holdFirst = false) {
    const rows = buildChatRows(messages, live, { keepTurnsOpen: holdFirst ? new Set([messages[0].id]) : undefined });
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(<>{rows.map(row => {
        if (row.type === 'activity') return <ActivityMessages key={row.key} messages={row.messages} answer={row.answer} sessionId="s" />;
        if (row.type !== 'message' || row.message.kind !== 'agent-text') return null;
        return <MessageView key={row.key} message={row.message} sessionId="s" showMeta={row.showMeta}
            showActions={row.showActions} optionsActive={row.optionsActive} />;
    })}</>);
    const buttons = (seq: number, selector = 'button.mf-thumb') => host.querySelectorAll('[data-message-seq="' + seq + '"] ' + selector).length;
    return { buttons, activeOptions: [...host.querySelectorAll('[data-options="active"]')].map(el => Number(el.closest('[data-message-seq]')?.getAttribute('data-message-seq'))) };
}

describe('rating completed root turns from their wire boundaries', () => {
    it.each(['tagged', 'all'] as const)('offers %s ratings on ordinary and held historical answers', scope => {
        config.modelFeedback.scope = scope;
        const messages = transcript([user(1), text(2, 'a'), text(3, 'a'), end(4, 'a', ['r-a']), user(5), text(6, 'b'), end(7, 'b')]);
        for (const held of [false, true]) {
            const { buttons, activeOptions } = render(messages, false, held);
            expect(buttons(3)).toBe(2);
            expect(buttons(6)).toBe(scope === 'all' ? 2 : 0);
            expect(buttons(2)).toBe(0);
            expect(activeOptions).toEqual([6]);
        }
    });

    it('an opener outside the loaded history does not make running progress rateable under all', () => {
        config.modelFeedback.scope = 'all';
        expect(render(transcript([text(2, 'a')]), true).buttons(2)).toBe(0);
        expect(render(transcript([text(2, 'a'), end(3, 'a', undefined, 'failed')])).buttons(2)).toBe(0);
        expect(render(transcript([end(3, 'a')], [text(2, 'a')])).buttons(2)).toBe(2);
    });

    it.each([false, true])('an autonomous successor keeps feedback on the earlier final (live=%s)', live => {
        config.modelFeedback.scope = 'tagged';
        const first = [user(1), text(2, 'a'), end(3, 'a', ['r-a']), text(4, 'b')];
        const messages = transcript(live ? first : [...first, end(5, 'b', ['r-b'])]);
        const { buttons } = render(messages, live);
        expect(buttons(2)).toBe(2);
        // While live, text(2) stays inside the open activity row (feedback-only); once finished, B-1086 keeps both trailing answers outside the fold with full actions.
        expect(buttons(2, 'button:not(.mf-thumb)')).toBe(live ? 0 : 2);
        expect(buttons(4)).toBe(live ? 0 : 2);
    });

    it('a later answer in backfill replaces a provisional earlier final, including untagged turns', () => {
        config.modelFeedback.scope = 'all';
        const messages = transcript([text(2,'a'), end(5,'a')], [text(4,'a')]);
        const { buttons } = render(messages);
        expect(buttons(2)).toBe(0);
        expect(buttons(4)).toBe(2);
    });
});
