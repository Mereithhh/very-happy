/**
 * Per-session API account resolver shared by Gemini CLI (`gemini-api`) and
 * Antigravity CLI (`agy-api`).
 *
 * - An unbound session (`null` / no binding) uses the machine login:
 *   - `agy`: Google account signed in via `agy` / `agy acp --login`
 *   - `gemini`: machine's `~/.gemini` OAuth login or env
 * - An active `gemini-api` / `agy-api` account injects `GEMINI_API_KEY` (and
 *   optional `GOOGLE_GEMINI_BASE_URL`) into the child process env ONLY — never
 *   logged, never written to metadata, never modifying global config files.
 *   For `agy-api`, it also returns `authMethodId: 'gemini-api-key'` so `agy acp`
 *   authenticates via API key per session while leaving the machine's Google
 *   login untouched.
 * - Owner Q3: a binding that cannot be honoured refuses turns and NEVER falls
 *   back to the machine login.
 */
import { readFileSync } from 'node:fs';
import type { SessionAgentProfile } from '@slopus/happy-wire';
import { AGY_AUTH_METHOD_API_KEY, GEMINI_API_KEY_ENV, GEMINI_BASE_URL_ENV } from '@/agent/acp/agyRunner';
import { GEMINI_MODEL_ENV } from '@/gemini/constants';
import { shouldRecordSpawnAccount, unavailableNotice } from './wrapperAccount';
import {
    accountSecretPath,
    expandHome,
    readAccounts,
    readSessionBindings,
    writeSessionBinding,
    type AccountsFile,
    type SessionAccountsFile,
} from './store';

export type GeminiFamilyAgent = 'gemini' | 'agy';

const EXPECTED_KIND: Record<GeminiFamilyAgent, 'gemini-api' | 'agy-api'> = {
    gemini: 'gemini-api',
    agy: 'agy-api',
};

export type GeminiAccountResolution =
    | { kind: 'machine' }
    | { kind: 'active'; id: string; profile: SessionAgentProfile; key: string; baseUrl?: string; model?: string; authMethodId?: string }
    | { kind: 'unavailable'; id: string; profile: SessionAgentProfile };

export type GeminiAccountDeps = {
    home: string;
    agent: GeminiFamilyAgent;
    accounts: AccountsFile;
    bindings: SessionAccountsFile;
    env: Record<string, string | undefined>;
    readSecret: (path: string) => string;
};

/** Pure (IO injected): resolve a `gemini` or `agy` session's account binding. */
export function resolveGeminiAccount(sessionId: string, deps: GeminiAccountDeps): GeminiAccountResolution {
    const binding = deps.bindings[sessionId];
    if (!binding || binding.account === null) return { kind: 'machine' };
    const id = binding.account;
    const record = deps.accounts.accounts[id];
    const unavailable = (label: string, kind: string, reason: string): GeminiAccountResolution => ({
        kind: 'unavailable',
        id,
        profile: { id, label, kind, status: 'unavailable', reason },
    });
    if (!record) return unavailable(id, 'unknown', 'missing');
    const { label, kind } = record;
    const expectedKind = EXPECTED_KIND[deps.agent];
    if (record.agent !== deps.agent || kind !== expectedKind) {
        return unavailable(label, kind, 'agent-mismatch');
    }
    if (record.check?.status === 'invalid' || record.check?.status === 'expired') {
        return unavailable(label, kind, 'invalid');
    }
    let key: string | undefined;
    try {
        if (record.key?.source === 'stored') key = deps.readSecret(accountSecretPath(deps.home, id));
        else if (record.key?.source === 'file') key = deps.readSecret(expandHome(record.key.path));
        else if (record.key?.source === 'env') key = deps.env[record.key.name];
    } catch {
        key = undefined;
    }
    key = key?.trim();
    if (!key) return unavailable(label, kind, 'missing-secret');
    const model = binding.model || record.models?.[0];
    return {
        kind: 'active',
        id,
        profile: { id, label, kind, status: 'active', ...(model ? { model } : {}) },
        key,
        ...(record.baseUrl ? { baseUrl: record.baseUrl } : {}),
        ...(model ? { model } : {}),
        authMethodId: AGY_AUTH_METHOD_API_KEY,
    };
}

export type GeminiWrapperAccount = {
    /** Written to `metadata.agentProfile`. */
    profile: SessionAgentProfile | null;
    /** Merged into the child process env ONLY (never the wrapper's own). */
    childEnv: Record<string, string>;
    /** ACP authenticate methodId (set to `gemini-api-key` for active `agy-api` accounts). */
    authMethodId?: string;
    /** Default model pinned on the binding or account's first model, if any. */
    defaultModel?: string;
    unavailable: boolean;
    notices: string[];
};

export const MACHINE_GEMINI_ACCOUNT: GeminiWrapperAccount = {
    profile: null,
    childEnv: {},
    unavailable: false,
    notices: [],
};

/** Pure: env variables an active `gemini-api` / `agy-api` account injects into the child process. */
export function geminiChildEnv(key: string, baseUrl?: string, model?: string): Record<string, string> {
    return {
        [GEMINI_API_KEY_ENV]: key,
        ...(baseUrl ? { [GEMINI_BASE_URL_ENV]: baseUrl } : {}),
        ...(model ? { [GEMINI_MODEL_ENV]: model } : {}),
    };
}

/** Pure: validate an optional custom Gemini / LLM Hub Base URL. */
export function geminiBaseUrlProblem(url: string): string | null {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return 'baseUrl must be an http(s) URL'; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'baseUrl must be an http(s) URL';
    if (parsed.username || parsed.password) return 'baseUrl must not contain credentials';
    if (parsed.search || parsed.hash) return 'baseUrl must not contain a query or fragment';
    return null;
}

export function loadGeminiWrapperAccount(
    happyHome: string,
    sessionId: string,
    spawnAccountId: string | undefined,
    agent: GeminiFamilyAgent,
    env: NodeJS.ProcessEnv = process.env,
): GeminiWrapperAccount {
    let bindings = readSessionBindings(happyHome);
    if (shouldRecordSpawnAccount(spawnAccountId, sessionId in bindings)) {
        writeSessionBinding(happyHome, sessionId, { account: spawnAccountId! });
        bindings = { ...bindings, [sessionId]: { account: spawnAccountId! } };
    }
    const resolution = resolveGeminiAccount(sessionId, {
        home: happyHome,
        agent,
        accounts: readAccounts(happyHome),
        bindings,
        env,
        readSecret: (path) => readFileSync(path, 'utf8'),
    });
    if (resolution.kind === 'machine') return MACHINE_GEMINI_ACCOUNT;
    if (resolution.kind === 'unavailable') {
        return {
            profile: resolution.profile,
            childEnv: {},
            unavailable: true,
            notices: [unavailableNotice(resolution.profile)],
        };
    }
    return {
        profile: resolution.profile,
        childEnv: geminiChildEnv(resolution.key, resolution.baseUrl, resolution.model),
        ...(resolution.authMethodId ? { authMethodId: resolution.authMethodId } : {}),
        ...(resolution.model ? { defaultModel: resolution.model } : {}),
        unavailable: false,
        notices: [],
    };
}
