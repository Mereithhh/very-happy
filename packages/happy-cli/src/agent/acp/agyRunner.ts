/**
 * Antigravity CLI (`agy acp --process-per-session`) runner helpers.
 * Pure functions — install guidance, live permission capability, ACP auth
 * method id, failure hints, and tool-kind mapping.
 */

import { AGENT_SEARCH_LOCATIONS } from '@/utils/agentSearchLocations';

export const AGY_INSTALL_DOCS = 'https://antigravity.google/docs/install';
export const AGY_INSTALL_COMMAND = 'curl -fsSL https://antigravity.google/install.sh | sh';
export const AGY_LOGIN_COMMAND = 'agy acp --login';
export const GEMINI_API_KEY_ENV = 'GEMINI_API_KEY';
export const GEMINI_BASE_URL_ENV = 'GOOGLE_GEMINI_BASE_URL';

/** ACP auth method id advertised by `agy acp` when authenticating with GEMINI_API_KEY. */
export const AGY_AUTH_METHOD_API_KEY = 'gemini-api-key';

/**
 * Capability advertised by `agy` sessions: the wrapper handles live
 * `set-permission-mode` RPCs (including mid-turn / while an ask is waiting)
 * and publishes the active mode in `metadata.permissionMode`.
 */
export const AGY_LIVE_PERMISSION_CAPABILITY = 'agy-live-permission-v1';

/** Kept as the reason of an ask approved by switching an `agy` session to Auto-run. */
export const AGY_AUTO_APPROVED_REASON = 'Auto-approved: the session switched to Auto-run';

export function agySetupMessage(): string {
    return [
        'very-happy agy cannot start: Antigravity CLI (`agy`) is not installed (not found on PATH).',
        'Install it from:',
        '',
        `  ${AGY_INSTALL_DOCS}`,
        '',
        `Or run: ${AGY_INSTALL_COMMAND}`,
        'The daemon re-checks every 5 minutes, so the Web can start Antigravity on this machine without a daemon restart.',
    ].join('\n');
}

/** One-line daemon `/spawn-session` refusal when `agy` is not found on the machine. */
export function agySpawnRefusal(): string {
    return `Antigravity CLI is not available on this machine: \`agy\` was not found in ${AGENT_SEARCH_LOCATIONS}. Install it from ${AGY_INSTALL_DOCS} (e.g. \`${AGY_INSTALL_COMMAND}\`). It is picked up within 5 minutes, no daemon restart needed; if it lives somewhere else, add that dir to your login shell's PATH.`;
}

/**
 * In `bypassPermissions` / `yolo` mode, Very Happy auto-approves `agy` tool
 * permission requests; in any other mode, it asks the user.
 */
export function agyAutoApproves(mode: string | null | undefined): boolean {
    return mode === 'bypassPermissions' || mode === 'yolo';
}

/**
 * Human-readable fix for a known `agy` failure, or null to let the generic
 * ACP failure message stand.
 */
export function agyFailureHint(detail: string | undefined | null, hasApiAccount = false): string | null {
    if (!detail) return null;
    if (/ENOENT/.test(detail) && /\bagy\b/.test(detail)) return agySetupMessage();
    if (/-32000|Authentication required|auth_required|not authenticated|login required/i.test(detail)) {
        if (hasApiAccount) {
            return `Antigravity CLI rejected authentication for this custom API account. Check the account's API key and Base URL under Settings → Models & accounts (or test it with \`very-happy account test <id>\`).`;
        }
        return `Antigravity CLI is not signed in on this machine. Sign in with your Google account by running \`${AGY_LOGIN_COMMAND}\` on this machine, or add a custom API account under Settings → Models & accounts.`;
    }
    if (/HTTP 401|HTTP 403|\b401\b.*unauthori[sz]ed|API_KEY_INVALID|invalid.*api.?key/i.test(detail)) {
        return hasApiAccount
            ? `The API endpoint rejected the key (401/403). Check the Antigravity API account under Settings → Models & accounts.`
            : `Antigravity authentication was rejected (401/403). Re-authenticate with \`${AGY_LOGIN_COMMAND}\` or check ${GEMINI_API_KEY_ENV} on this machine.`;
    }
    return null;
}
