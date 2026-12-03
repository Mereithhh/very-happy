import { describe, expect, it } from 'vitest';
import {
    AGY_AUTH_METHOD_API_KEY,
    AGY_LIVE_PERMISSION_CAPABILITY,
    AGY_LOGIN_COMMAND,
    agyAutoApproves,
    agyFailureHint,
    agySetupMessage,
    agySpawnRefusal,
} from './agyRunner';

describe('agyRunner', () => {
    it('exports stable capability and auth method constants', () => {
        expect(AGY_LIVE_PERMISSION_CAPABILITY).toBe('agy-live-permission-v1');
        expect(AGY_AUTH_METHOD_API_KEY).toBe('gemini-api-key');
    });

    it('auto-approves only in bypassPermissions or yolo mode', () => {
        expect(agyAutoApproves('bypassPermissions')).toBe(true);
        expect(agyAutoApproves('yolo')).toBe(true);
        expect(agyAutoApproves('default')).toBe(false);
        expect(agyAutoApproves(null)).toBe(false);
    });

    it('returns install guidance for missing binary', () => {
        expect(agyFailureHint('spawn agy ENOENT')).toBe(agySetupMessage());
        expect(agySpawnRefusal()).toContain('antigravity.google/docs/install');
    });

    it('distinguishes Google account login hints from custom API account hints on -32000', () => {
        const googleHint = agyFailureHint('JSON-RPC -32000: Authentication required', false);
        expect(googleHint).toContain(AGY_LOGIN_COMMAND);
        expect(googleHint).toContain('Google account');

        const apiHint = agyFailureHint('JSON-RPC -32000: Authentication required', true);
        expect(apiHint).toContain('custom API account');
        expect(apiHint).not.toContain(AGY_LOGIN_COMMAND);
    });

    it('returns null for unrelated errors', () => {
        expect(agyFailureHint('model overloaded')).toBeNull();
        expect(agyFailureHint(null)).toBeNull();
    });
});
