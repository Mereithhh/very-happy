// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTextMessage, UserTextMessage } from '@/sync/typesMessage';
import { buildChatRows } from '../chatTurns';
import { ActivityMessages } from '../ActivityMessages';
import { MessageView } from '../MessageView';

const config = vi.hoisted(() => ({ modelFeedback: { enabled: true, scope: 'tagged' as 'tagged' | 'all' } }));
vi.mock('@/sync/apiModelFeedback', () => ({ useInstanceConfig: () => config, useModelFeedbackRating: () => null }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, lang: 'en' }) }));
vi.mock('../Markdown', () => ({ Markdown: ({ text, hideOptions }: { text: string; hideOptions?: boolean }) =>
    <span data-options={hideOptions ? undefined : 'active'}>{text}</span> }));

const user = (id: string, seq: number): UserTextMessage => ({ kind: 'user-text', id, createdAt: seq, seq, localId: null, text: id });
const text = (turnId: string, id: string, seq: number, ids?: string[]): AgentTextMessage => ({
    kind: 'agent-text', id, createdAt: seq, seq, localId: null, text: id + '\n<options><option>Next</option></options>',
    turnId, modelRequestIds: ids,
});

describe('rating the final answer of each turn', () => {
    it('keeps the historical final answer when the first user message is outside the loaded page', () => {
        const rows = buildChatRows([text('a', 'process', 2), text('a', 'final-a', 3), user('second user', 4), text('b', 'final-b', 5)], false);
        expect(rows.filter(row => row.type === 'message' && row.turnAnswer).map(row => row.key)).toEqual(['final-a', 'final-b']);
    });

    it.each(['tagged', 'all'] as const)('offers %s ratings on ordinary and held historical answers', scope => {
        config.modelFeedback.scope = scope;
        const a = text('a', 'final-a', 3, ['request-a']);
        const b = text('b', 'final-b', 5);
        const messages = [user('user-a', 1), text('a', 'working', 2), a, user('user-b', 4), b];
        for (const keepTurnsOpen of [new Set<string>(), new Set(['user-a'])]) {
            const rows = buildChatRows(messages, false, { keepTurnsOpen });
            const host = document.createElement('div');
            host.innerHTML = renderToStaticMarkup(<>{rows.map(row => {
                if (row.type === 'activity') return <ActivityMessages key={row.key} messages={row.messages} answer={row.answer} sessionId="s" />;
                if (row.type !== 'message' || row.message.kind !== 'agent-text') return null;
                return <MessageView key={row.key} message={row.message} sessionId="s" showMeta={row.showMeta}
                    turnAnswer={row.turnAnswer} showActions={row.showActions} optionsActive={row.optionsActive} />;
            })}</>);
            const buttons = (id: string) => host.querySelectorAll('[data-message-id="' + id + '"] button.mf-thumb').length;
            expect(buttons('final-a')).toBe(2);
            expect(buttons('final-b')).toBe(scope === 'all' ? 2 : 0);
            expect(buttons('working')).toBe(0);
            expect([...host.querySelectorAll('[data-options="active"]')].map(el => el.closest('[data-message-id]')?.getAttribute('data-message-id'))).toEqual(['final-b']);
        }
    });
});
