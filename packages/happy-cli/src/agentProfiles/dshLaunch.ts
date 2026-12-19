import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountModelNameOk, DSH_FLASH_ALIAS, dshApiModelId, latestFlashCode } from '@slopus/happy-wire';
import { DSH_API_KEY_ENV, DSH_BASE_URL_ENV } from '@/agent/acp/dshRunner';
import { dshMessagesRoot } from './checkAccount';
import { dshBaseUrlProblem, type DshWrapperAccount } from './dshAccount';
import { DSH_OFFICIAL_ROOT } from './store';

/** A gateway can expose snapshots missing from dsh's built-in catalog. Listing
 * is optional, uses the selected account only and never follows a redirect. */
export async function discoverFlash(root: string, key: string, request: typeof fetch = fetch): Promise<string> {
    try {
        const response = await request(dshMessagesRoot(root) + '/models', {
            signal: AbortSignal.timeout(3500), redirect: 'error',
            headers: { authorization: 'Bearer ' + key, 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        });
        if (response.ok) {
            const { data } = await response.json() as { data?: { id?: unknown }[] };
            if (Array.isArray(data)) {
                const codes = data.flatMap(item => typeof item?.id === 'string' && accountModelNameOk(item.id) ? [item.id] : []);
                return latestFlashCode(codes) ?? DSH_FLASH_ALIAS;
            }
        }
    } catch { /* A Messages-only gateway can still serve the rolling alias. */ }
    return DSH_FLASH_ALIAS;
}

/** New native logins follow Flash only from the legacy stock Flash default.
 * A different provider, a custom model, or a restored session keeps its choice. */
export function dshStartupModel(input: {
    requested?: string | null; bound?: string; account?: string; restored: boolean;
    current?: string; available: readonly string[];
}): string | null {
    const { requested, bound, account, restored, current, available } = input;
    if (requested && requested !== 'default' && requested !== 'latest') return requested;
    if (bound) return bound;
    // Resume can restore a different provider even with a new --patch.
    if (account && (!current || !dshApiModelId(current))) return account;
    if (restored || requested === 'default') return null;
    if (account) return account;
    if (requested !== 'latest' && (!current || dshApiModelId(current) !== 'deepseek-v4-flash')) return null;
    return latestFlashCode(available);
}

/** --patch belongs to this wrapper and is reused after child restarts.
 * The key is never serialized. A fresh reference prevents a saved machine
 * credential with higher precedence from being sent to an account gateway. */
export async function dshLaunch(account: DshWrapperAccount, taggedRoot?: string, request: typeof fetch = fetch, requested?: string) {
    const key = account.childEnv[DSH_API_KEY_ENV];
    if (!account.profile || account.unavailable) return null;
    const gateway = account.childEnv[DSH_BASE_URL_ENV];
    if (!key || (gateway && dshBaseUrlProblem(gateway))) throw new Error('Check this DeepSeek account’s key and Base URL.');
    const explicit = requested && requested !== 'default' && requested !== 'latest' ? dshApiModelId(requested) : undefined;
    if (explicit === null) throw new Error('The model must belong to the selected DeepSeek API account.');
    const model = explicit ?? account.boundModel ?? account.models?.[0] ?? (gateway ? await discoverFlash(gateway, key, request) : DSH_FLASH_ALIAS);
    const ids = [...new Set([model, ...(account.boundModel ? [account.boundModel] : []), ...account.models ?? []])];
    if (!ids.every(accountModelNameOk)) throw new Error('Invalid DeepSeek account model. Edit models in Settings → Models & accounts.');
    const apiKeyEnv = 'VH_DSH_KEY_' + randomBytes(12).toString('hex').toUpperCase();
    const baseURL = taggedRoot ?? gateway ?? DSH_OFFICIAL_ROOT;
    const patch = [
        { id: 'acp', config: { provider: 'deepseek-official', model } },
        { id: 'llm-deepseek', config: {
            apiKeyEnv, baseURL,
            // Leave the built-in Flash/Pro catalog (including image support)
            // intact for automatic official accounts.
            ...(ids.length === 1 && model === DSH_FLASH_ALIAS ? {} : { models: ids.map(id => ({ id, name: id })) }),
        } },
    ];
    const dir = mkdtempSync(join(tmpdir(), 'vh-dsh-'));
    const path = join(dir, 'account.yml');
    const close = () => rmSync(dir, { recursive: true, force: true });
    try {
        writeFileSync(path, JSON.stringify(patch), { mode: 0o600, flag: 'wx' });
    } catch (err) {
        close();
        throw err;
    }
    return { args: ['--patch', path], env: { [apiKeyEnv]: key, [DSH_BASE_URL_ENV]: baseURL }, model, close };
}
