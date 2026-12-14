import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    AGY_AUTH_METHOD_API_KEY,
    AGY_LIVE_PERMISSION_CAPABILITY,
    AGY_LOGIN_COMMAND,
    agyAutoApproves,
    agyFailureHint,
    agySetupMessage,
    agySpawnRefusal,
    clearStaleAgyApiKeyAuthCache,
    resolveAgyAuthStateCachePath,
    snapshotAgyAuthStateCacheForApiKey,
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

    it('resolves acp-auth-state.json under default and overridden gemini/app-data dirs', () => {
        expect(resolveAgyAuthStateCachePath({ HOME: '/home/ubuntu' }, ['acp', '--process-per-session']))
            .toBe(join('/home/ubuntu', '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json'));
        expect(resolveAgyAuthStateCachePath({ HOME: '/home/ubuntu' }, ['acp', '--gemini-dir=/srv/g', '--app-data-dir', 'custom-agy']))
            .toBe(join('/srv/g', 'custom-agy', 'cache', 'acp-auth-state.json'));
    });

    it('clears stale gemini-api-key cache pins while preserving machine OAuth/ADC choices', () => {
        const home = mkdtempSync(join(tmpdir(), 'agy-auth-cache-'));
        try {
            const cachePath = resolveAgyAuthStateCachePath({ HOME: home });
            mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });

            writeFileSync(cachePath, JSON.stringify({ methodId: 'oauth-personal' }));
            expect(clearStaleAgyApiKeyAuthCache(cachePath)).toBe(false);
            expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toEqual({ methodId: 'oauth-personal' });

            writeFileSync(cachePath, JSON.stringify({ methodId: 'gemini-api-key' }));
            expect(clearStaleAgyApiKeyAuthCache(cachePath)).toBe(true);
            expect(existsSync(cachePath)).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('restores prior machine OAuth state (or removes temporary API-key pin) after an agy-api session boots', () => {
        const home = mkdtempSync(join(tmpdir(), 'agy-auth-snap-'));
        try {
            const cachePath = resolveAgyAuthStateCachePath({ HOME: home });
            mkdirSync(join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });

            // Case 1: machine previously had oauth-personal
            writeFileSync(cachePath, '{"methodId":"oauth-personal"}');
            const restoreOauth = snapshotAgyAuthStateCacheForApiKey(cachePath);
            writeFileSync(cachePath, '{"methodId":"gemini-api-key"}');
            restoreOauth();
            expect(readFileSync(cachePath, 'utf8')).toBe('{"methodId":"oauth-personal"}');

            // Case 2: machine had no cache file (or already had stale gemini-api-key)
            rmSync(cachePath, { force: true });
            const restoreEmpty = snapshotAgyAuthStateCacheForApiKey(cachePath);
            writeFileSync(cachePath, '{"methodId":"gemini-api-key"}');
            restoreEmpty();
            expect(existsSync(cachePath)).toBe(false);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
