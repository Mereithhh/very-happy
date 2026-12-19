import { BROWSER_PREFERENCE, decodeBrowserPreference, encodeBrowserPreference, type BrowserPreference } from '@slopus/happy-wire';
import { getCurrentAuth } from '@/auth/AuthContext';
import { kvGet, kvMutate } from '@/sync/apiKv';

export type BrowserChoice = { preference: BrowserPreference; version: number };
function credentials() {
    const auth = getCurrentAuth()?.credentials;
    if (!auth) throw Error('Sign in to pair a browser');
    return auth;
}

// A machine-paired CLI has no account master key. Store only a non-secret
// pointer in account KV. The device independently verifies pairing.
export const browserPreferences = {
    async read(): Promise<BrowserChoice> {
        const item = await kvGet(credentials(), BROWSER_PREFERENCE);
        return item ? { preference: decodeBrowserPreference(item.value), version: item.version }
            : { preference: { enabled: false, target: null }, version: -1 };
    },
    async write(preference: BrowserPreference, version: number): Promise<BrowserChoice> {
        const result = await kvMutate(credentials(), [{ key: BROWSER_PREFERENCE,
            value: encodeBrowserPreference(preference), version }]);
        if (!result.success) throw Error('Browser settings changed elsewhere');
        return { preference, version: result.results[0].version };
    },
};
