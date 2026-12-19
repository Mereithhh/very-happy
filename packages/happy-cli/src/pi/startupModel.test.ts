import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newerPiModel, piHasModelPin } from './startupModel';

describe('native Pi defaults', () => {
    it('uses only the current provider and family', () => {
        const options = ['a/gpt-6-sol', 'a/gpt-6.2-sol', 'b/gpt-7-sol', 'a/gpt-7-astra', 'a/custom'];
        expect(newerPiModel(options[0], options)).toBe('a/gpt-6.2-sol');
        expect(newerPiModel(options[1], options)).toBeNull();
        expect(newerPiModel('a/missing', options)).toBeNull();
        expect(newerPiModel('a/custom', options)).toBeNull();
        expect(newerPiModel('a/claude-sonnet-5', ['a/claude-sonnet-5', 'a/claude-opus-6'])).toBeNull();
        expect(newerPiModel('a/deepseek-v4-flash', ['a/deepseek-v4-flash', 'a/deepseek-flash'])).toBe('a/deepseek-flash');
    });
    it('preserves project and machine choices and unreadable settings', () => {
        const root = mkdtempSync(join(tmpdir(), 'vh-pi-defaults-'));
        const env = { PI_CODING_AGENT_DIR: root };
        try {
            expect(piHasModelPin(root, env)).toBe(false);
            mkdirSync(join(root, '.pi'));
            writeFileSync(join(root, '.pi/settings.json'), JSON.stringify({ defaultModel: 'chosen' }));
            expect(piHasModelPin(root, env)).toBe(true);
            writeFileSync(join(root, '.pi/settings.json'), '{}');
            writeFileSync(join(root, 'settings.json'), '{');
            expect(piHasModelPin(root, env)).toBe(true);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
