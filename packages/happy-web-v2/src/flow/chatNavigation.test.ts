// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { onChatDetachRequest, onChatFollowRequest } from '@/screens/session/chatFollowRequest';
import { restorePosition, selectRow } from './chatNavigation';

it('detaches before jumping or restoring above the viewport and follows again on G', async () => {
    document.body.innerHTML = `<div class="app-detail-primary"><div class="sd"><div class="sd-main">
        <div class="cl-scroll"><div class="cl-inner"><div data-message-id="first"></div></div></div>
    </div></div></div>`;
    const row = document.querySelector<HTMLElement>('[data-message-id]')!;
    const list = document.querySelector<HTMLElement>('.cl-scroll')!;
    const events: string[] = [];
    const detach = onChatDetachRequest('chat', () => events.push('detach'));
    const follow = onChatFollowRequest('chat', () => events.push('follow'));
    try {
        const rect = new DOMRect(0, -40, 80, 20);
        Object.defineProperty(row, 'getClientRects', { value: () => [rect] });
        row.getBoundingClientRect = () => rect;
        row.scrollIntoView = () => events.push('jump');
        selectRow('chat', 0, '', false);
        selectRow('chat', Infinity, '', false);
        expect(events).toEqual(['detach', 'jump', 'follow']);
        list.scrollTop = 100;
        const cancel = restorePosition('chat', { id: 'first', offset: 0, bottom: false });
        await vi.waitFor(() => expect(events.at(-1)).toBe('detach'));
        cancel();
        expect(list.scrollTop).toBe(60);
    } finally {
        detach();
        follow();
        document.body.innerHTML = '';
    }
});
