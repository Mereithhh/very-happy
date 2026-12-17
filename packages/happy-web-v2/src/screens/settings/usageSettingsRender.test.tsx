// @vitest-environment happy-dom
/**
 * B-1084: Settings → Usage behavioral render test.
 * Verifies continuous timeline bars, partial-cost disclosure, friendly agent
 * names (with Pi attribution and terminal-mirror exclusion), normalized
 * non-overlapping token kinds, reasoning subset label, and billion formatting.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetUsageForPeriod = vi.fn();

vi.mock('@/sync/apiUsage', () => ({
    getUsageForPeriod: (...args: unknown[]) => mockGetUsageForPeriod(...args),
}));

vi.mock('@/ui/asciiField/AsciiField', () => ({
    AsciiField: () => null,
}));

const TEST_CREDENTIALS = { token: 'test-token', secret: 'test-secret' };
vi.mock('@/auth/AuthContext', () => ({
    useAuth: () => ({
        credentials: TEST_CREDENTIALS,
        isAuthenticated: true,
    }),
}));

import { storage } from '@/sync/storage';
import { ToastProvider } from '@/ui/Toast';
import { SettingsRoutes } from './SettingsRoutes';

describe('Settings → Usage (B-1084)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        mockGetUsageForPeriod.mockReset();
        storage.setState({ sessions: {}, machines: {} } as any);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    it('renders continuous 7-day timeline, friendly agents, partial-cost disclosure, and normalized token kinds', async () => {
        const now = Date.now();
        const ts = Math.floor(now / 1000) - 600;
        storage.setState({
            isDataReady: true,
            sessions: {
                s_claude: { id: 's_claude', createdAt: now - 3600_000, updatedAt: now, metadata: { flavor: 'claude' } },
                s_codex: { id: 's_codex', createdAt: now - 3600_000, updatedAt: now, metadata: { flavor: 'codex' } },
                s_agy: { id: 's_agy', createdAt: now - 3600_000, updatedAt: now, metadata: { flavor: 'agy' } },
                s_pi: { id: 's_pi', createdAt: now - 3600_000, updatedAt: now, metadata: { flavor: 'acp', capabilities: ['pi-session-v1'] } },
                s_term: { id: 's_term', createdAt: now - 3600_000, updatedAt: now, metadata: { flavor: 'terminal-mirror', terminalId: 't1' } },
            },
            machines: {},
        } as any);

        mockGetUsageForPeriod.mockResolvedValue({
            usage: [],
            reports: [
                {
                    key: 'claude-session',
                    sessionId: 's_claude',
                    timestamp: ts,
                    tokens: { total: 1_000_000_000, input: 10_000_000, output: 20_000_000, cache_read: 900_000_000, cache_creation: 70_000_000 },
                    cost: { total: 120.5, input: 100.5, output: 20 },
                },
                {
                    // Legacy Codex row where input included cache_read + cache_creation
                    key: 'usage:codex:session',
                    sessionId: 's_codex',
                    timestamp: ts,
                    tokens: { total: 500_000_000, input: 495_000_000, output: 5_000_000, cache_read: 450_000_000, cache_creation: 40_000_000, reasoning: 1_000_000 },
                    cost: { total: 0 },
                },
                {
                    key: 'usage:agy:session',
                    sessionId: 's_agy',
                    timestamp: ts,
                    tokens: { total: 300_000_000, input: 30_000_000, output: 10_000_000, cache_read: 260_000_000 },
                    cost: { total: 0 },
                },
                {
                    key: 'usage:acp:session',
                    sessionId: 's_pi',
                    timestamp: ts,
                    tokens: { total: 200_000_000, input: 10_000_000, output: 5_000_000, cache_read: 185_000_000 },
                    cost: { total: 12.25 },
                },
            ],
        });

        await act(async () => {
            root.render(
                <ToastProvider>
                    <MemoryRouter initialEntries={['/settings/usage']}>
                        <Routes>
                            <Route path="/settings/*" element={<SettingsRoutes />} />
                        </Routes>
                    </MemoryRouter>
                </ToastProvider>,
            );
            await Promise.resolve();
        });

        // Total tokens formatted in Billions (2.00B), not 2000.0M
        expect(container.textContent).toContain('2.00B');
        // Total cost sums Claude ($120.50) + Pi ($12.25) = $132.75 with partial disclosure
        expect(container.textContent).toContain('$132.75');
        expect(container.textContent).toContain('billed agents only');
        // Continuous 7-day timeline has 7 bar buttons
        const bars = container.querySelectorAll('.set-chart__bar');
        expect(bars).toHaveLength(7);
        // Clicking the active bar reveals the inline readout
        await act(async () => {
            (bars[6] as HTMLButtonElement).click();
        });
        expect(container.querySelector('.set-chart__readout')?.textContent).toContain('2.00B');
        // Friendly agent names rendered; terminal-mirror excluded from By Agent
        const agentNames = [...container.querySelectorAll('.set-usage-agent__name')].map((el) => el.textContent);
        expect(agentNames).toEqual(['Claude', 'Codex', 'Antigravity', 'Pi']);
        // Token kinds show normalized uncached input (10M + 5M + 30M + 10M = 55.0M) and reasoning subset label
        expect(container.textContent).toContain('Uncached input');
        expect(container.textContent).toContain('55.0M');
        expect(container.textContent).toContain('Reasoning');
        expect(container.textContent).toContain('included in output');
    });
});
