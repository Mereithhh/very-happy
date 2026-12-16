// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { previewMessages, previewScroll } from './preview';

const msg = (id: number, fields = {}) =>
    ({ id: String(id), kind: 'user-text', text: String(id), createdAt: id, ...fields }) as Message;

describe('quick panel conversation preview', () => {
    it('filters discarded input and thinking before taking the last 30 in reading order', () => {
        const events = [
            msg(36, { inputState: 'queued' }),
            msg(35, { inputState: 'canceled' }),
            msg(34, { kind: 'agent-text', isThinking: true }),
            msg(33, { inputState: 'canceled', cancelReason: 'aborted' }),
            msg(32, { kind: 'agent-text' }),
            ...Array.from({ length: 31 }, (_, i) => msg(31 - i)),
        ];
        const rows = previewMessages(events);
        expect(rows.map((m) => m.id)).toEqual(Array.from({ length: 30 }, (_, i) => String(i + 4)));
        expect(rows.at(-1)?.inputState).toBe('canceled');
    });
    it('scrolls only the preview and leaves unrelated keys alone', () => {
        const el = { scrollTop: 0, scrollHeight: 1500, clientHeight: 600 } as HTMLElement;
        let g = -Infinity;
        const press = (key: string, ctrlKey = false) => {
            const e = new KeyboardEvent('keydown', { key, ctrlKey, cancelable: true });
            g = previewScroll(el, e, g);
            return e.defaultPrevented;
        };
        expect(press('d')).toBe(false);
        expect(press('d', true)).toBe(true);
        expect(el.scrollTop).toBe(300);
        press(' ');
        expect(el.scrollTop).toBe(852);
        press('g');
        press('g');
        expect(el.scrollTop).toBe(0);
        press('G');
        expect(el.scrollTop).toBe(1500);
    });
});
