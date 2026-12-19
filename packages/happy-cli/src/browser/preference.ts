import axios from 'axios';
import { BROWSER_PREFERENCE, decodeBrowserPreference, type BrowserTarget } from '@slopus/happy-wire';

/** Read from the account that authenticated this wrapper, even without an open Web client. */
export async function readBrowserPreference(serverUrl: string, token: string, version: string): Promise<BrowserTarget | null> {
    const response = await axios.get(serverUrl + '/v1/kv/' + BROWSER_PREFERENCE, {
        headers: { Authorization: 'Bearer ' + token, 'X-Happy-Client': 'cli-coding-session/' + version },
        timeout: 5000, validateStatus: s => s === 200 || s === 404,
    });
    if (response.status === 404) return null;
    return decodeBrowserPreference(response.data.value).target;
}
