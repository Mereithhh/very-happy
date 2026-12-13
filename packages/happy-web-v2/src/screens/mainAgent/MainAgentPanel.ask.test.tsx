// @vitest-environment happy-dom
/**
 * B-990: askMainAgent lands in the composer — never sent, below any unsent
 * text, also while the column is already open; with no main agent yet the
 * enable gate says the hand-over is kept, and it fills the composer once the
 * conversation starts.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { MainAgentState } from '@/assistant/mainAgent';

const sendMessage = vi.fn();
const sessionBuffer = vi.hoisted(() => ({ draft: '' }));
vi.mock('@/sync/storage', () => ({
    useSetting: () => null,
    storage: { getState: () => ({ updateSessionDraft: (id: string, text: string | null) => {
        if (id === 's1') sessionBuffer.draft = text ?? '';
    } }) },
    useSession: () => ({ id: 's1', thinking: false, agentState: null, draft: sessionBuffer.draft }),
    useSessionMessages: () => ({ messages: [], isLoaded: true }),
    useLocalSetting: () => null,
}));
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage: (...a: unknown[]) => sendMessage(...a) } }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: () => null }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null, enable: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
let mod: typeof import('@/assistant/mainAgentStore');
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
    mod = await import('@/assistant/mainAgentStore');
});
beforeEach(() => {
    sendMessage.mockClear();
    mod.useMainAgentStore.setState({ pendingDraft: null });
    sessionBuffer.draft = '';
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
});

const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'box' } }, offline: false } as unknown as MainAgentState;
const enable = { kind: 'enable', candidates: [{ id: 'm1', metadata: { host: 'box' } }], recommended: null } as unknown as MainAgentState;
const req = { prompt: '帮我看看', refs: [{ kind: 'session' as const, id: 's9' }] };

async function render(state: MainAgentState) {
    if (!host) {
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    }
    await act(async () => root!.render(<MemoryRouter><MainAgentPanel state={state} variant="dock" onClose={() => {}} /></MemoryRouter>));
    return host;
}

it('fills the composer of an already-open column, below the unsent text, and sends nothing', async () => {
    sessionBuffer.draft = 'my note';
    const h = await render(ready);
    await act(async () => { mod.askMainAgent(req, 'zh-Hans'); });
    expect(h.querySelector<HTMLTextAreaElement>('.ma-input')!.value).toBe('my note\n\n帮我看看\n\n引用：\n- 会话 session:s9');
    expect(mod.useMainAgentStore.getState().pendingDraft).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
});

it('not enabled: the gate says the hand-over is kept; enabling puts it in the composer', async () => {
    mod.askMainAgent(req, 'zh-Hans');
    const h = await render(enable);
    expect(h.querySelector('[data-testid="main-agent-held-draft"]')?.textContent).toContain('once the main agent is enabled it goes into the composer');
    expect(mod.useMainAgentStore.getState().pendingDraft?.send).toBe(false);
    await render(ready);
    expect(h.querySelector<HTMLTextAreaElement>('.ma-input')!.value).toBe('帮我看看\n\n引用：\n- 会话 session:s9');
    expect(sendMessage).not.toHaveBeenCalled();
});

it('⌘K (send: true) still sends at once', async () => {
    await render(ready);
    await act(async () => { mod.openMainAgent({ text: 'status?', send: true }); });
    expect(sendMessage).toHaveBeenCalledWith('s1', 'status?');
});
