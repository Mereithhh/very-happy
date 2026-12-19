import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { dshLaunch, dshStartupModel, discoverFlash } from './dshLaunch';
import { MACHINE_DSH_ACCOUNT, type DshWrapperAccount } from './dshAccount';

const key = 'test-fixture-only';
const root = 'https://gateway.example.com';
const account: DshWrapperAccount = {
    profile: { id: 'test', label: 'Test', kind: 'dsh-api', status: 'active' },
    childEnv: { DEEPSEEK_API_KEY: key }, notices: [], unavailable: false,
};

describe('DeepSeek ACP launch', () => {
    it('never takes over a machine login or unavailable account', async () => {
        expect(await dshLaunch(MACHINE_DSH_ACCOUNT)).toBeNull();
        expect(await dshLaunch({ ...account, unavailable: true })).toBeNull();
    });

    it('keeps the key out of the overlay, args and metadata and removes the private file', async () => {
        const request = vi.fn();
        const overlay = (await dshLaunch(account, undefined, request))!;
        const path = overlay.args[1];
        try {
            expect(request).not.toHaveBeenCalled();
            expect(overlay.args[0]).toBe('--patch');
            const content = readFileSync(path, 'utf8');
            expect(content + JSON.stringify(overlay.args)).not.toContain(key);
            if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
            const [acp, llm] = JSON.parse(content);
            expect(acp.config.model).toBe('deepseek-flash');
            expect(llm.config.baseURL).toBe('https://api.deepseek.com/anthropic');
            expect(llm.config.apiKeyEnv).not.toBe('DEEPSEEK_API_KEY');
            expect(overlay.env[llm.config.apiKeyEnv]).toBe(key);
        } finally { overlay.close(); }
        expect(existsSync(path)).toBe(false);
    });

    it('discovers only the selected gateway, never redirects, and respects explicit pins', async () => {
        const data = ['deepseek-v4-flash', 'deepseek-v4-1-flash-1214', 'deepseek-v4-pro'].map(id => ({ id }));
        const request = vi.fn(async () => Response.json({ data }));
        const gateway = { ...account, childEnv: { ...account.childEnv, DEEPSEEK_BASE_URL: root } };
        const overlay = (await dshLaunch(gateway, undefined, request))!;
        try {
            expect(request).toHaveBeenCalledWith(root + '/v1/models', expect.objectContaining({ redirect: 'error' }));
            expect(overlay.model).toBe(data[1].id);
        } finally { overlay.close(); }
        const pinned = (await dshLaunch({ ...gateway, boundModel: 'chosen', models: ['other'] }, undefined, request))!;
        try {
            expect(request).toHaveBeenCalledTimes(1);
            expect(pinned.model).toBe('chosen');
        } finally { pinned.close(); }
        expect(await discoverFlash(root, key, async () => { throw Error('offline'); })).toBe('deepseek-flash');
    });

    it('preserves a custom native model or restored session and uses the actual ACP option', () => {
        const latest = JSON.stringify(['deepseek-official', 'deepseek-flash']);
        const native = { current: 'deepseek-v4-flash', restored: false, available: [latest] };
        expect(dshStartupModel(native)).toBe(latest);
        expect(dshStartupModel({ ...native, current: 'custom' })).toBeNull();
        expect(dshStartupModel({ ...native, restored: true, account: 'new' })).toBeNull();
        expect(dshStartupModel({ ...native, current: JSON.stringify(['other', 'deepseek-flash']), restored: true, account: 'new' })).toBe('new');
        expect(dshStartupModel({ ...native, bound: 'fixed', account: 'new' })).toBe('fixed');
        expect(dshStartupModel({ ...native, requested: 'chosen', account: 'new' })).toBe('chosen');
    });
});
