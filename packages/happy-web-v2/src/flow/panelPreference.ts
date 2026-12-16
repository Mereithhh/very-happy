import { MMKV } from '@/storage/mmkv-web';

const prefs = new MMKV();
const key = (account: string) => 'flow-default-panel:' + account;

export function panelKey(installId: string, panelId: string) {
    return JSON.stringify([installId, panelId]);
}

export function readDefaultPanel(account: string): string {
    if (!account) return '';
    try {
        const pair: unknown = JSON.parse(prefs.getString(key(account)) ?? 'null');
        if (Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === 'string' && v))
            return panelKey(pair[0], pair[1]);
    } catch {
        // Corrupt or inaccessible local storage leaves the picker usable.
    }
    return '';
}

export function saveDefaultPanel(account: string, value: string) {
    if (!account) return false;
    try {
        if (value) prefs.set(key(account), value);
        else prefs.delete(key(account));
        return readDefaultPanel(account) === value;
    } catch {
        return false;
    }
}

export function preferredPanel<T extends { key: string; ready: boolean }>(
    choices: T[], preferred: string, selection: string | null,
) {
    // null follows the preference. An empty string explicitly opens the picker.
    return choices.find((c) => c.key === (selection ?? preferred) && (selection !== null || c.ready));
}
