import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planTermHeaderActions } from './termHeaderLayout';

const input = (patch: Partial<Parameters<typeof planTermHeaderActions>[0]> = {}) => ({
    compact: true,
    hasMirror: true,
    showSelect: true,
    showPresets: false,
    hasTmuxSession: true,
    ...patch,
});

describe('planTermHeaderActions', () => {
    it('keeps the structured-view toggle on the bar on the narrowest phone (B-105)', () => {
        const plan = planTermHeaderActions(input());
        expect(plan.inline).toEqual(['structured']);
        expect(plan.overflow).not.toContain('structured');
    });

    it('leaves exactly one collapsible trigger worth of chrome on compact', () => {
        // The regression this prevents: 6 rigid 30px buttons + gaps (~220px)
        // next to a 32px back button and a status chip on a 360-390px viewport.
        expect(planTermHeaderActions(input()).inline.length).toBeLessThanOrEqual(1);
    });

    it('collapses every secondary control, in a stable order', () => {
        expect(planTermHeaderActions(input()).overflow).toEqual(['notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp']);
    });

    it('does not collapse anything on a roomy viewport', () => {
        const plan = planTermHeaderActions(input({ compact: false }));
        expect(plan.overflow).toEqual([]);
        expect(plan.inline).toEqual(['structured', 'notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp']);
    });

    it('offers select-mode and the presets picker independently, as their own gates decide', () => {
        // A narrow DESKTOP window has both: single-pane (select) and a fine
        // pointer (presets). A phone has only select; a wide desktop only presets.
        const both = planTermHeaderActions(input({ compact: false, showSelect: true, showPresets: true }));
        expect(both.inline).toEqual(['structured', 'notes', 'select', 'presets', 'files', 'refit', 'immersive', 'tmuxHelp']);
        expect(planTermHeaderActions(input({ compact: false, showSelect: false, showPresets: true })).inline).not.toContain('select');
        expect(planTermHeaderActions(input({ compact: false, showSelect: true, showPresets: false })).inline).not.toContain('presets');
    });

    it('keeps the presets picker on the bar even when compact — it is a panel, not a menu item', () => {
        const plan = planTermHeaderActions(input({ showSelect: true, showPresets: true }));
        expect(plan.inline).toEqual(['structured', 'presets']);
        expect(plan.overflow).toEqual(['notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp']);
    });

    it('omits controls whose feature is absent, rather than showing a dead button', () => {
        const plan = planTermHeaderActions(input({ hasMirror: false, hasTmuxSession: false }));
        expect(plan.inline).toEqual([]);
        expect(plan.overflow).toEqual(['notes', 'select', 'files', 'refit', 'immersive']);
    });

    it('B-798 P2-13: an open terminal on a phone can be closed from ⋯ (last item); desktop bar untouched', () => {
        expect(planTermHeaderActions(input({ canClose: true })).overflow).toEqual(['notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp', 'close']);
        expect(planTermHeaderActions(input({ canClose: false })).overflow).not.toContain('close');
        const wide = planTermHeaderActions(input({ compact: false, canClose: true }));
        expect(wide.inline).not.toContain('close');
        expect(wide.overflow).toHaveLength(0);
    });

    it('B-878: share sits last on the desktop bar and before close in the phone ⋯', () => {
        expect(planTermHeaderActions(input({ compact: false, canShare: true })).inline).toEqual(['structured', 'notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp', 'share']);
        expect(planTermHeaderActions(input({ canShare: true, canClose: true })).overflow).toEqual(['notes', 'select', 'files', 'refit', 'immersive', 'tmuxHelp', 'share', 'close']);
        expect(planTermHeaderActions(input({ canShare: false })).overflow).not.toContain('share');
    });

    it('keeps CLI attach next to immersive and omits it for an invalid target', () => {
        for (const compact of [true, false]) {
            const key = compact ? 'overflow' : 'inline';
            expect(planTermHeaderActions(input({ compact, canAttachCli: true }))[key].join()).toContain('immersive,attachCli');
            expect(planTermHeaderActions(input({ compact }))[key]).not.toContain('attachCli');
        }
    });

    it('leaves no trigger at all when nothing collapsible exists', () => {
        // (not reachable today — notes/files/refit are unconditional — but the
        // caller renders the "⋯" only when overflow is non-empty)
        expect(planTermHeaderActions(input({ compact: false })).overflow).toHaveLength(0);
    });
});

describe('terminal page ⋯ 关闭终端 wiring (B-798 P2-13)', () => {
    const screen = readFileSync(new URL('./WebTerminalScreen.tsx', import.meta.url), 'utf8');
    it('offers close only with an open terminal id', () => {
        expect(screen).toContain('canClose: !!machineId && !!tid,');
    });
    it('closes through the shared confirm and leaves the page before the kill', () => {
        expect(screen).toContain("onSelect: () => void confirmCloseTerminal(machineId, tid, () => navigate('/'))");
    });
});
