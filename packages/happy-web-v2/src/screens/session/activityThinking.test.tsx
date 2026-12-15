// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { AgentTextMessage } from '@/sync/typesMessage';

// The session is working on another turn while a recent one is open for inspection.
vi.mock('@/sync/storage', async (load) => ({
    ...await load<typeof import('@/sync/storage')>(),
    useSessionThinking: () => true,
}));
let ActivityMessages: typeof import('./ActivityMessages').ActivityMessages;
let host: HTMLDivElement;
let root: Root;
beforeAll(async () => {
    ({ ActivityMessages } = await import('./ActivityMessages'));
});
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

function render(messages: AgentTextMessage[], stalled: boolean) {
    act(() => root.render(<MemoryRouter><ActivityMessages sessionId="s" messages={messages} stalled={stalled} /></MemoryRouter>));
    return Array.from(host.querySelectorAll('.msg-thinking-head'), el => el.getAttribute('aria-expanded'));
}
const thought = (id: string, createdAt = Date.now()): AgentTextMessage => ({
    kind: 'agent-text', id, localId: null, createdAt, isThinking: true, text: '*checking*',
});

it('does not reopen the last thought of a finished turn while another turn runs', () => {
    const messages = [thought('a')];
    expect(render(messages, true)).toEqual(['false']);
    expect(render(messages, false)).toEqual(['true']);
    expect(render(messages, true)).toEqual(['false']);
    act(() => host.querySelector<HTMLButtonElement>('.msg-thinking-head')!.click());
    expect(render(messages, true)).toEqual(['true']);
});

it('only auto-opens the last live thought when server timestamps tie', () => {
    const now = Date.now();
    expect(render([thought('a', now), thought('b', now)], false)).toEqual(['false', 'true']);
});
