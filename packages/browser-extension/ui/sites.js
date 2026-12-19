// One key per origin so two open management pages cannot overwrite unrelated rules.
const prefix = 'site:';
export function site(url) {
    try {
        const value = new URL(url);
        if (/^https?:$/.test(value.protocol) && !value.username && !value.password) return value.origin;
    } catch { /* invalid input */ }
    return null;
}
export async function rules() {
    const entries = await chrome.storage.local.get(null);
    const result = new Map();
    for (const [key, mode] of Object.entries(entries)) {
        if (!key.startsWith(prefix)) continue;
        const origin = key.slice(prefix.length);
        if (site(origin) === origin && (mode === 'allow' || mode === 'block')) result.set(origin, mode);
    }
    return result;
}
export async function setRule(origin, mode) {
    if (site(origin) !== origin) throw new Error('Invalid site');
    if (!mode) return chrome.storage.local.remove(prefix + origin);
    return chrome.storage.local.set({ [prefix + origin]: mode });
}
