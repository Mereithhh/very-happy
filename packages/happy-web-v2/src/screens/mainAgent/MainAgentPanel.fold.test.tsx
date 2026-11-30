// @vitest-environment happy-dom
/**
 * B-987b: the panel folds a no-op wake-up whose turn only called read-only tools (real `mcp__happy__*` names,
 * as the CLI sends them), and keeps any turn with a write, an unknown MCP tool or Bash open.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { MainAgentState } from '@/assistant/mainAgent';
import { NOOP_REPLY, WAKE_ONE } from '@/screens/session/systemPromptFixtures';

const t0 = 1_800_000_000_000;
const wake = (id: string, t: number) => ({ kind: 'user-text', id, localId: `automation-wake-report-${id}`, meta: { sentFrom: 'automation' }, text: WAKE_ONE, createdAt: t });
const reply = (id: string, t: number) => ({ kind: 'agent-text', id, text: NOOP_REPLY, createdAt: t });
const tool = (id: string, t: number, name: string) => ({ kind: 'tool-call', id, localId: null, createdAt: t, children: [], tool: { name, state: 'completed', input: { sessionId: 'x' }, result: '{}', createdAt: t, startedAt: t, completedAt: t, description: null } });
const owner = (id: string, t: number) => ({ kind: 'user-text', id, localId: `u-${id}`, meta: { sentFrom: 'web' }, text: '你好', createdAt: t });
const messages = [
    wake('w1', t0), tool('t1', t0 + 1, 'mcp__happy__session_read'), tool('t1b', t0 + 1.5, 'mcp__happy__owner_board_list'), tool('t1c', t0 + 1.7, 'Read'), reply('a1', t0 + 2),
    wake('w2', t0 + 3), tool('t2', t0 + 4, 'mcp__happy__session_read'), reply('a2', t0 + 5),
    owner('u1', t0 + 6),
    wake('w3', t0 + 7), tool('t3', t0 + 8, 'mcp__happy__owner_board_post'), reply('a3', t0 + 9),
    wake('w4', t0 + 10), tool('t4', t0 + 11, 'mcp__happy__journal_append'), reply('a4', t0 + 12),
    wake('w5', t0 + 13), tool('t5', t0 + 14, 'mcp__slack__conversations_add_message'), reply('a5', t0 + 15),
    wake('w6', t0 + 16), tool('t6', t0 + 17, 'Bash'), reply('a6', t0 + 18),
    owner('u2', t0 + 19),
];
vi.mock('@/sync/storage', () => ({
    useSession: () => ({ id: 's1', thinking: false, agentState: null }),
    useSessionMessages: () => ({ messages, isLoaded: true }),
    useLocalSetting: () => null,
}));
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage: vi.fn() } }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <span className="md">{text}</span> }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null, enable: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
});
let host: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove(); host = null; root = null;
});
const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'box' } }, offline: false } as unknown as MainAgentState;

it('read-only wake-ups fold into one counted row; write / journal / third-party / Bash turns stay open', async () => {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter><MainAgentPanel state={ready} variant="dock" onClose={() => {}} /></MemoryRouter>));
    const folds = host.querySelectorAll('.ma-log .sp-fold');
    expect(folds).toHaveLength(1);
    expect(folds[0].getAttribute('data-count')).toBe('2');
    // The four turns with actions keep their replies and individual wake-up disclosures.
    expect(host.querySelectorAll('.ma-log .sp-compact')).toHaveLength(4);
    expect(host.querySelectorAll('.ma-msg[data-role=assistant]')).toHaveLength(4);
    expect(host.querySelector('.ma-log .ma-tool')).toBeNull();
    expect(folds[0].textContent).not.toContain(NOOP_REPLY);
});
