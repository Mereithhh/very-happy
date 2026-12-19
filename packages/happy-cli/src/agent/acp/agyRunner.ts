/**
 * Antigravity CLI (`agy acp --process-per-session`) runner helpers.
 * Pure functions — install guidance, live permission capability, ACP auth
 * method id, failure hints, and tool-kind mapping.
 */

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { resolveLatestModel, type AgyPermissionMode } from '@slopus/happy-wire';
import { AGENT_SEARCH_LOCATIONS } from '@/utils/agentSearchLocations';

export const AGY_INSTALL_DOCS = 'https://antigravity.google/docs/install';
export const AGY_INSTALL_COMMAND = 'curl -fsSL https://antigravity.google/install.sh | sh';
export const AGY_LOGIN_COMMAND = 'agy acp --login';
export const GEMINI_API_KEY_ENV = 'GEMINI_API_KEY';
export const GEMINI_BASE_URL_ENV = 'GOOGLE_GEMINI_BASE_URL';

/** ACP auth method id advertised by `agy acp` when authenticating with GEMINI_API_KEY. */
export const AGY_AUTH_METHOD_API_KEY = 'gemini-api-key';

function readFlagValue(args: readonly string[], names: readonly string[]): string | null {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (!arg) continue;
        for (const name of names) {
            if (arg === name) {
                const next = args[i + 1];
                if (typeof next === 'string' && next.trim()) return next.trim();
            } else if (arg.startsWith(`${name}=`)) {
                const value = arg.slice(name.length + 1).trim();
                if (value) return value;
            }
        }
    }
    return null;
}

/**
 * Resolve `<appDataDir>/cache/acp-auth-state.json` used by `agy acp` to persist
 * the last `authenticate` method across worker processes.
 */
export function resolveAgyAuthStateCachePath(
    env: NodeJS.ProcessEnv = process.env,
    args: readonly string[] = [],
    fallbackHome: string = homedir(),
): string {
    const home = env.HOME?.trim() || env.USERPROFILE?.trim() || fallbackHome;
    const rawGeminiDir = readFlagValue(args, ['--gemini-dir', '--gemini_dir']) ?? '.gemini';
    const geminiDir = isAbsolute(rawGeminiDir) ? rawGeminiDir : join(home, rawGeminiDir);
    const rawAppDataDir = readFlagValue(args, ['--app-data-dir', '--app_data_dir']) ?? 'antigravity-cli';
    const appDataDir = isAbsolute(rawAppDataDir) ? rawAppDataDir : join(geminiDir, rawAppDataDir);
    return join(appDataDir, 'cache', 'acp-auth-state.json');
}

function readCachedAgyAuthMethodId(cachePath: string): { raw: string; methodId: string | null } | null {
    try {
        if (!existsSync(cachePath)) return null;
        const raw = readFileSync(cachePath, 'utf8');
        const parsed = JSON.parse(raw) as { methodId?: unknown } | null;
        return {
            raw,
            methodId: typeof parsed?.methodId === 'string' ? parsed.methodId : null,
        };
    } catch {
        return null;
    }
}

/**
 * B-1062: `agy acp` persists `{"methodId":"gemini-api-key"}` in its global
 * `cache/acp-auth-state.json` after an API-key session authenticates. A later
 * machine-login session (no `GEMINI_API_KEY`) then fails silent sign-in with
 * `-32000 Authentication required` instead of using the machine's OAuth token.
 * Remove the cache file only when it pins `gemini-api-key`; keep OAuth/ADC choices untouched.
 */
export function clearStaleAgyApiKeyAuthCache(cachePath: string): boolean {
    const cached = readCachedAgyAuthMethodId(cachePath);
    if (!cached || cached.methodId !== AGY_AUTH_METHOD_API_KEY) return false;
    try {
        unlinkSync(cachePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * B-1062: Snapshot a non-API-key `acp-auth-state.json` before an `agy-api`
 * session calls `authenticate({ methodId: "gemini-api-key" })`, and return an
 * idempotent cleanup that restores the prior machine auth state (or clears the
 * `gemini-api-key` pin if none existed) once the worker has booted.
 */
export function snapshotAgyAuthStateCacheForApiKey(cachePath: string): () => void {
    const prior = readCachedAgyAuthMethodId(cachePath);
    const preserveRaw = prior && prior.methodId !== AGY_AUTH_METHOD_API_KEY ? prior.raw : null;
    let restored = false;
    return () => {
        if (restored) return;
        restored = true;
        if (preserveRaw !== null) {
            try {
                mkdirSync(dirname(cachePath), { recursive: true });
                writeFileSync(cachePath, preserveRaw, { mode: 0o600 });
            } catch { /* best-effort cache restore */ }
            return;
        }
        clearStaleAgyApiKeyAuthCache(cachePath);
    };
}

/**
 * Capability advertised by `agy` sessions: the wrapper handles live
 * `set-permission-mode` RPCs (including mid-turn / while an ask is waiting)
 * and publishes the active mode in `metadata.permissionMode`.
 */
export const AGY_LIVE_PERMISSION_CAPABILITY = 'agy-live-permission-v1';

/** Default Antigravity model and thinking level when neither CLI/account nor user specifies otherwise. */
export const AGY_DEFAULT_MODEL = 'gemini-4-neon';
export const AGY_DEFAULT_EFFORT = 'high';

/** Resolve the startup ACP model id for `agy`: explicit request > bound API account model > loaded session > `gemini-4-neon` (when available). */
export function resolveAgyStartupModel(input: {
    requestedModel?: string | null;
    accountDefaultModel?: string | null;
    availableModelCodes?: readonly string[];
    preserveLoadedConfig?: boolean;
}): string | null {
    const requested = input.requestedModel?.trim();
    if (requested && requested !== 'default' && requested !== 'latest') {
        return requested;
    }
    const account = input.accountDefaultModel?.trim();
    if (account) {
        return account;
    }
    if (requested === 'default' || input.preserveLoadedConfig) {
        return null;
    }
    const available = input.availableModelCodes ?? [];
    if (available.length === 0) return AGY_DEFAULT_MODEL;
    return resolveLatestModel(null, 'agy', {
        kind: 'session', catalog: available.map(code => ({ code })),
    }).model;
}

/** Resolve the startup ACP `thought_level` for `agy`: explicit request > loaded session > `high` (when supported by current model). */
export function resolveAgyStartupEffort(input: {
    currentEffort?: string | null;
    availableThoughtCodes?: readonly string[];
    preserveLoadedConfig?: boolean;
}): string | null {
    const available = input.availableThoughtCodes ?? [];
    const requested = input.currentEffort?.trim();
    if (requested) {
        return available.length === 0 || available.includes(requested) ? requested : null;
    }
    if (input.currentEffort === null || input.preserveLoadedConfig) {
        return null;
    }
    if (available.includes(AGY_DEFAULT_EFFORT)) {
        return AGY_DEFAULT_EFFORT;
    }
    return null;
}

/**
 * Newer `agy` splits legacy combined model+thinking IDs (e.g. `gemini-4-neon-xhigh`)
 * into separate `model` (`gemini-4-neon`) and `thought_level` (`xhigh`) config options.
 * When `requestedModel` is not directly advertised in `availableModels`, resolve a
 * `<model>-<thought>` alias against the live catalogs so model confirmation succeeds
 * and the implied thinking level is applied.
 */
export function splitAgyModelEffortAlias(
    requestedModel: string,
    availableModels: ReadonlyArray<{ code: string }>,
    availableThoughts: ReadonlyArray<{ code: string }>,
): { model: string; thought: string } | null {
    const requested = requestedModel.trim().toLowerCase();
    if (!requested || availableModels.length === 0 || availableThoughts.length === 0) return null;
    if (availableModels.some((m) => m.code.trim().toLowerCase() === requested)) return null;
    const sortedModels = [...availableModels].sort((a, b) => b.code.length - a.code.length);
    for (const model of sortedModels) {
        const prefix = `${model.code.trim().toLowerCase()}-`;
        if (!requested.startsWith(prefix)) continue;
        const suffix = requested.slice(prefix.length);
        if (!suffix) continue;
        const thought = availableThoughts.find((t) => t.code.trim().toLowerCase() === suffix);
        if (thought) return { model: model.code, thought: thought.code };
    }
    return null;
}

/** B-1035: whether a live `agy` turn should be steered immediately by prioritising the message and cancelling the active ACP prompt. */
export function shouldSteerAgyTurn(input: {
    agentName: string;
    delivery?: string;
    fromPeer: boolean;
    thinking: boolean;
}): boolean {
    return (input.agentName === 'agy' || input.agentName === 'dsh') && input.delivery === 'steer' && !input.fromPeer && input.thinking;
}

/** Kept as the reason of an ask approved by switching an `agy` session to Auto-run. */
export const AGY_AUTO_APPROVED_REASON = 'Auto-approved: the session switched to Auto-run';

export type AgyNativeAcpMode = 'default' | 'plan' | 'accept-edits' | 'auto';

const AGY_TOOL_NAME_RE = /^[a-z][a-z0-9_.:-]{0,127}$/i;

/**
 * Normalize a permission mode string for Antigravity CLI (`agy`):
 * accepts VH canonical modes (`default`, `plan`, `acceptEdits`, `auto`,
 * `bypassPermissions`) plus CLI/ACP aliases (`accept-edits`, `yolo`).
 */
export function normalizeAgyPermissionMode(value: unknown): AgyPermissionMode | null {
    if (typeof value !== 'string') return null;
    switch (value) {
        case 'default':
        case 'plan':
        case 'auto':
        case 'bypassPermissions':
            return value;
        case 'acceptEdits':
        case 'accept-edits':
            return 'acceptEdits';
        case 'yolo':
            return 'bypassPermissions';
        default:
            return null;
    }
}

/**
 * Map a canonical VH permission mode to the native `agy acp` modeId.
 * `bypassPermissions` runs ACP in `default` (no forced sandbox) while the
 * wrapper's `GenericAcpPermissionHandler` auto-approves every tool ask.
 */
export function agyAcpModeFor(mode: AgyPermissionMode): AgyNativeAcpMode {
    switch (mode) {
        case 'plan': return 'plan';
        case 'acceptEdits': return 'accept-edits';
        case 'auto': return 'auto';
        case 'bypassPermissions':
        case 'default':
            return 'default';
    }
}

/** Extract the Antigravity tool identifier from an ACP `tool_call` update. */
export function agyToolNameFromUpdate(update: { name?: unknown; title?: unknown }): string | undefined {
    if (typeof update.name === 'string' && AGY_TOOL_NAME_RE.test(update.name.trim())) {
        return update.name.trim();
    }
    if (typeof update.title === 'string') {
        const trimmed = update.title.trim();
        const runMatch = /^Run\s+([a-z][a-z0-9_.:-]{0,127})$/i.exec(trimmed);
        if (runMatch) return runMatch[1];
        if (AGY_TOOL_NAME_RE.test(trimmed)) return trimmed;
    }
    return undefined;
}

/** Map an Antigravity tool name to a semantic ACP kind when `agy` emits `other`. */
export function agyToolKind(toolName: string | undefined): string | undefined {
    switch (toolName) {
        case 'read_file':
        case 'view_file':
        case 'view_file_outline':
        case 'view_code_item':
            return 'read';
        case 'edit_file':
        case 'write_file':
        case 'replace_file_content':
        case 'multi_replace_file_content':
            return 'edit';
        case 'run_command':
        case 'send_command_input':
            return 'execute';
        case 'grep_search':
        case 'find_by_name':
        case 'list_dir':
        case 'search_web':
            return 'search';
        default:
            return undefined;
    }
}

function clipOneLine(text: string, max = 120): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * B-1030: map Antigravity orchestration tool calls (`invoke_subagent`,
 * `run_workflow`, `swarm` add) to native Very Happy sub-agent card metadata so
 * `SubagentDock` and `SessionWorkspacePanel` track them like Claude/pi subagents.
 */
export function agySubagentLabel(args: Record<string, unknown>): { description: string; subagentType?: string } | null {
    const tool = typeof args.agyTool === 'string' ? args.agyTool : undefined;
    if (!tool) return null;
    const raw = (args.rawInput && typeof args.rawInput === 'object' ? args.rawInput : {}) as Record<string, unknown>;

    if (tool === 'invoke_subagent') {
        const role = typeof raw.Role === 'string' && raw.Role.trim() ? raw.Role.trim() : undefined;
        const prompt = typeof raw.Prompt === 'string' && raw.Prompt.trim() ? raw.Prompt.trim() : undefined;
        const typeName = typeof raw.TypeName === 'string' && raw.TypeName.trim() ? raw.TypeName.trim() : undefined;
        const model = typeof raw.Model === 'string' && raw.Model.trim() && raw.Model.trim() !== 'inherit' ? raw.Model.trim() : undefined;
        const subagentType = typeName && model ? `${typeName} · ${model}` : (typeName ?? model);
        return {
            description: clipOneLine(role ?? prompt ?? 'sub-agent'),
            ...(subagentType ? { subagentType } : {}),
        };
    }

    if (tool === 'run_workflow') {
        const desc = typeof raw.Description === 'string' && raw.Description.trim() ? raw.Description.trim() : undefined;
        const scriptPath = typeof raw.ScriptPath === 'string' && raw.ScriptPath.trim() ? raw.ScriptPath.trim() : undefined;
        return {
            description: clipOneLine(desc ?? scriptPath ?? 'workflow'),
            subagentType: 'workflow',
        };
    }

    if (tool === 'swarm' && raw.action === 'add') {
        const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined;
        const brief = typeof raw.brief === 'string' && raw.brief.trim() ? raw.brief.trim() : undefined;
        const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
        return {
            description: clipOneLine(brief ?? title ?? name ?? 'swarm worker'),
            subagentType: name ? `swarm:${name}` : 'swarm',
        };
    }

    return null;
}

export interface AgyToolPresentation {
    name: string;
    title: string;
    description: string;
    args: Record<string, unknown>;
}

function mapAgyStepStatus(status: unknown): 'completed' | 'in_progress' | 'pending' {
    if (status === 'done' || status === 'completed') return 'completed';
    if (status === 'in_progress') return 'in_progress';
    return 'pending';
}

/**
 * B-1030: project Antigravity ACP tool calls onto Very Happy's native tool
 * views (`TodoWrite` checklist for `update_steps`, Read/Edit/Write/Bash/Grep/
 * WebSearch for core tools, concise focus labels for `update_focus`). Pure.
 */
export function agyToolPresentation(args: Record<string, unknown>): AgyToolPresentation | null {
    const tool = typeof args.agyTool === 'string' ? args.agyTool : undefined;
    if (!tool) return null;
    const raw = (args.rawInput && typeof args.rawInput === 'object' ? args.rawInput : {}) as Record<string, unknown>;

    if (tool === 'update_steps' && Array.isArray(raw.steps)) {
        const todos = raw.steps
            .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).title === 'string')
            .map((item) => {
                const title = String(item.title).trim();
                const status = mapAgyStepStatus(item.status);
                const suffix = item.status === 'skipped' ? ' (skipped)' : item.status === 'failed' ? ' (failed)' : '';
                return { content: `${title}${suffix}`, status, activeForm: title };
            });
        if (todos.length > 0) {
            return {
                name: 'TodoWrite',
                title: 'TodoWrite',
                description: 'Updating steps',
                args: { ...args, todos },
            };
        }
    }

    if (tool === 'update_focus' && typeof raw.focus === 'string' && raw.focus.trim()) {
        const focus = clipOneLine(raw.focus, 140);
        return { name: 'update_focus', title: focus, description: focus, args };
    }

    if (tool === 'read_file' && typeof raw.Path === 'string') {
        const startLine = typeof raw.StartLine === 'number' ? raw.StartLine : undefined;
        const endLine = typeof raw.EndLine === 'number' ? raw.EndLine : undefined;
        return {
            name: 'Read',
            title: 'Read',
            description: `Reading ${raw.Path}`,
            args: {
                ...args,
                file_path: raw.Path,
                ...(startLine !== undefined ? { offset: startLine } : {}),
                ...(startLine !== undefined && endLine !== undefined && endLine >= startLine ? { limit: endLine - startLine + 1 } : {}),
            },
        };
    }

    if (tool === 'write_file' && typeof raw.Path === 'string') {
        return {
            name: 'Write',
            title: 'Write',
            description: `Writing ${raw.Path}`,
            args: {
                ...args,
                file_path: raw.Path,
                ...(typeof raw.Content === 'string' ? { content: raw.Content } : {}),
            },
        };
    }

    if (tool === 'edit_file' && typeof raw.Path === 'string') {
        return {
            name: 'Edit',
            title: 'Edit',
            description: `Editing ${raw.Path}`,
            args: {
                ...args,
                file_path: raw.Path,
                ...(typeof raw.Target === 'string' ? { old_string: raw.Target } : {}),
                ...(typeof raw.Replacement === 'string' ? { new_string: raw.Replacement } : {}),
            },
        };
    }

    if (tool === 'run_command' && typeof raw.CommandLine === 'string') {
        const summary = typeof raw.toolSummary === 'string' && raw.toolSummary.trim() ? raw.toolSummary.trim() : undefined;
        return {
            name: 'Bash',
            title: summary ?? 'Bash',
            description: summary ?? clipOneLine(raw.CommandLine, 120),
            args: {
                ...args,
                command: raw.CommandLine,
                ...(summary ? { description: summary } : {}),
            },
        };
    }

    if (tool === 'grep_search' && typeof raw.Query === 'string') {
        return {
            name: 'Grep',
            title: 'Grep',
            description: `Searching ${raw.Query}`,
            args: {
                ...args,
                pattern: raw.Query,
                ...(typeof raw.SearchPath === 'string' ? { path: raw.SearchPath } : {}),
            },
        };
    }

    if (tool === 'search_web' && typeof raw.query === 'string') {
        return {
            name: 'WebSearch',
            title: 'WebSearch',
            description: `Searching web: ${clipOneLine(raw.query, 80)}`,
            args: { ...args, query: raw.query },
        };
    }

    return {
        name: tool,
        title: tool,
        description: `Running ${tool}`,
        args,
    };
}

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
 * B-1066: Antigravity (`agy acp`) does not retry transient Google ESF HTTP 404
 * responses (`NOT_FOUND (code 404): Requested entity was not found.`), and
 * streams terminal turn errors as plain `agent_message_chunk` text followed by
 * `stopReason: "end_turn"` instead of a JSON-RPC error.
 */
export const AGY_TRANSIENT_404_MAX_RETRIES = 2;
export const AGY_TRANSIENT_404_BACKOFF_MS = [1000, 2500] as const;
export const AGY_TRANSIENT_404_CONTINUE_PROMPT = 'Continue from where you left off and complete the request above. Do not repeat tool calls that already completed.';

export interface AgyStreamedError {
    /** True only for bare transient `NOT_FOUND (code 404): Requested entity was not found.` */
    transientNotFound: boolean;
    /** Error detail with the leading `⚠ ` marker removed. */
    detail: string;
    /** Original chunk text so the backend can flush it verbatim if normal output follows. */
    raw: string;
}

const AGY_TRANSIENT_NOT_FOUND_RE = /^⚠\s*NOT_FOUND\s*\(code\s*404\):\s*Requested entity was not found\.?(?:\s*\n+\s*Error ID:\s*\S+)?$/;
const AGY_STRUCTURED_STREAMED_ERROR_RE = /^⚠\s*[A-Z][A-Z0-9_]+\s*\(code\s*(?:4\d\d|5\d\d)\):\s*\S[\s\S]*$/;
const AGY_GENERIC_TERMINATED_ERROR_RE = /^⚠\s*Agent execution terminated due to error\.?(?:\s*\n+\s*Error ID:\s*\S+)?$/;

/**
 * Recognize a terminal `agy acp` error chunk emitted via `agent_message_chunk`.
 * Returns null for ordinary model output (including prose mentioning `⚠`).
 */
export function classifyAgyStreamedError(text: string): AgyStreamedError | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith('⚠')) return null;
    if (trimmed.length > 500 || trimmed.split('\n').length > 3) return null;

    if (AGY_TRANSIENT_NOT_FOUND_RE.test(trimmed)) {
        return {
            transientNotFound: true,
            detail: trimmed.replace(/^⚠\s*/, ''),
            raw: text,
        };
    }

    if (AGY_STRUCTURED_STREAMED_ERROR_RE.test(trimmed) || AGY_GENERIC_TERMINATED_ERROR_RE.test(trimmed)) {
        return {
            transientNotFound: false,
            detail: trimmed.replace(/^⚠\s*/, ''),
            raw: text,
        };
    }

    return null;
}

export function shouldRetryAgyTransientNotFound(input: {
    attempt: number;
    maxRetries?: number;
    cancelled: boolean;
    exiting: boolean;
    backendGone: boolean;
    hasCustomApiAccount: boolean;
    sessionHasAnswered: boolean;
    turnHadActivity: boolean;
    modelAdvertised: boolean;
}): boolean {
    const maxRetries = input.maxRetries ?? AGY_TRANSIENT_404_MAX_RETRIES;
    if (input.cancelled || input.exiting || input.backendGone) return false;
    if (input.attempt >= maxRetries) return false;
    if (input.sessionHasAnswered || input.turnHadActivity) return true;
    // Machine OAuth login hits transient first-call ESF 404s on advertised models;
    // custom `agy-api` accounts fail fast before a first successful answer so bad
    // Base URLs / unknown model names surface immediately.
    return !input.hasCustomApiAccount && input.modelAdvertised;
}

/**
 * Prompt sent on automatic recovery after a transient `agy` 404.
 * `agy` already persisted the user's input (and any completed tool steps) into
 * its conversation DB before the failed request, so resuming with a concise
 * continuation avoids duplicating the original prompt or re-running side-effecting
 * tools. Only an unstarted slash command is replayed verbatim.
 */
export function agyTransientNotFoundRetryPrompt(input: {
    originalPrompt: string;
    slashCommand: boolean;
    turnHadActivity: boolean;
}): string {
    if (input.slashCommand && !input.turnHadActivity) {
        return input.originalPrompt;
    }
    return AGY_TRANSIENT_404_CONTINUE_PROMPT;
}

/** Abortable delay helper for transient `agy` 404 retry backoff. Returns false when aborted. */
export function waitForRetryBackoff(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(true);
        }, ms);
        timer.unref?.();
        signal?.addEventListener('abort', onAbort, { once: true });
    });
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
    if (/NOT_FOUND\s*\(code\s*404\):\s*Requested entity was not found/i.test(detail)) {
        return hasApiAccount
            ? `The custom Antigravity API endpoint returned 404 (Requested entity was not found). Check the account Base URL and model name under Settings → Models & accounts, or send "continue" if this was a transient upstream error.`
            : `Google Antigravity returned a transient 404 (Requested entity was not found) after automatic retries. Send "continue" in this session to resume.`;
    }
    return null;
}
