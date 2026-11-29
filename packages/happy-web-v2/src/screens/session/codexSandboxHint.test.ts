import { describe, expect, it } from 'vitest';
import { showCodexSandboxHint } from './codexSandboxHint';

const base = { flavor: 'codex', reportedMode: 'safe-yolo', localMode: undefined, tool: 'CodexBash' };

describe('showCodexSandboxHint', () => {
    it('explains a Codex command request in safe-yolo', () => {
        expect(showCodexSandboxHint(base)).toBe(true);
        expect(showCodexSandboxHint({ ...base, tool: 'CodexPatch' })).toBe(true);
    });
    it('only for Codex sessions', () => {
        expect(showCodexSandboxHint({ ...base, flavor: 'claude' })).toBe(false);
        expect(showCodexSandboxHint({ ...base, flavor: undefined })).toBe(false);
    });
    it('only in safe-yolo — other modes ask for other reasons', () => {
        for (const mode of ['default', 'read-only', 'yolo']) {
            expect(showCodexSandboxHint({ ...base, reportedMode: mode })).toBe(false);
        }
    });
    it('the CLI-reported mode wins over the device-local choice', () => {
        expect(showCodexSandboxHint({ ...base, reportedMode: 'default', localMode: 'safe-yolo' })).toBe(false);
        expect(showCodexSandboxHint({ ...base, reportedMode: undefined, localMode: 'safe-yolo' })).toBe(true);
    });
    it('not for non-command requests', () => {
        expect(showCodexSandboxHint({ ...base, tool: 'AskUserQuestion' })).toBe(false);
    });
});
