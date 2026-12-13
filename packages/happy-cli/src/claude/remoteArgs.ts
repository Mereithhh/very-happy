/**
 * B-1015: Parse native Claude CLI flags for Remote (SDK) mode so flags passed to
 * `very-happy claude ...` are no longer silently dropped when running via SDK.
 *
 * Pure parsing helpers (with injectable fs/PATH lookups for deterministic unit tests).
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { normalizeClaudeMcpProfile, type ClaudeMcpProfile } from '@slopus/happy-wire';
import type { Options } from '@anthropic-ai/claude-agent-sdk';

export interface ParsedClaudeRemoteArgs {
    additionalDirectories: string[];
    agent?: string;
    agents?: Options['agents'];
    plugins: NonNullable<Options['plugins']>;
    betas: NonNullable<Options['betas']>;
    maxBudgetUsd?: number;
    fallbackModel?: string;
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    mcpProfile?: ClaudeMcpProfile;
    claudeExecutable?: string;
    extraArgs: Record<string, string | null>;
}

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function readOptionValue(args: readonly string[], index: number, flag: string): { value: string | undefined; advance: number } {
    const token = args[index];
    if (token === flag) {
        const next = args[index + 1];
        if (next !== undefined && !next.startsWith('-')) {
            return { value: next, advance: 1 };
        }
        return { value: undefined, advance: 0 };
    }
    if (token.startsWith(`${flag}=`)) {
        return { value: token.slice(flag.length + 1), advance: 0 };
    }
    return { value: undefined, advance: 0 };
}

function parseAgentsArg(
    raw: string,
    readFile: (path: string) => string,
    fileExists: (path: string) => boolean,
): Options['agents'] | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
        const jsonText = trimmed.startsWith('{') ? trimmed : (fileExists(trimmed) ? readFile(trimmed) : '');
        if (!jsonText) return undefined;
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Options['agents'];
        }
    } catch {
        // Malformed --agents input is ignored rather than crashing session start.
    }
    return undefined;
}

export function parseClaudeRemoteArgs(
    claudeArgs?: readonly string[],
    deps: {
        env?: Record<string, string | undefined>;
        readFile?: (path: string) => string;
        fileExists?: (path: string) => boolean;
    } = {},
): ParsedClaudeRemoteArgs {
    const env = deps.env ?? process.env;
    const readFile = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
    const fileExists = deps.fileExists ?? existsSync;

    const result: ParsedClaudeRemoteArgs = {
        additionalDirectories: [],
        plugins: [],
        betas: [],
        mcpProfile: normalizeClaudeMcpProfile(env.HAPPY_MCP_PROFILE),
        claudeExecutable: env.HAPPY_CLAUDE_EXECUTABLE?.trim() || undefined,
        extraArgs: {},
    };

    if (!claudeArgs || claudeArgs.length === 0) return result;

    for (let i = 0; i < claudeArgs.length; i++) {
        const arg = claudeArgs[i];

        if (arg === '--add-dir' || arg.startsWith('--add-dir=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--add-dir');
            if (value) result.additionalDirectories.push(value);
            i += advance;
            continue;
        }
        if (arg === '--agent' || arg.startsWith('--agent=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--agent');
            if (value) result.agent = value;
            i += advance;
            continue;
        }
        if (arg === '--agents' || arg.startsWith('--agents=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--agents');
            if (value) {
                const parsed = parseAgentsArg(value, readFile, fileExists);
                if (parsed) result.agents = parsed;
            }
            i += advance;
            continue;
        }
        if (arg === '--plugin-dir' || arg.startsWith('--plugin-dir=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--plugin-dir');
            if (value) result.plugins.push({ type: 'local', path: value });
            i += advance;
            continue;
        }
        if (arg === '--betas' || arg.startsWith('--betas=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--betas');
            if (value) {
                for (const item of value.split(',').map((s) => s.trim()).filter(Boolean)) {
                    result.betas.push(item as NonNullable<Options['betas']>[number]);
                }
            }
            i += advance;
            continue;
        }
        if (arg === '--max-budget-usd' || arg.startsWith('--max-budget-usd=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--max-budget-usd');
            if (value) {
                const num = Number(value);
                if (Number.isFinite(num) && num > 0) result.maxBudgetUsd = num;
            }
            i += advance;
            continue;
        }
        if (arg === '--fallback-model' || arg.startsWith('--fallback-model=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--fallback-model');
            if (value) result.fallbackModel = value;
            i += advance;
            continue;
        }
        if (arg === '--effort' || arg.startsWith('--effort=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--effort');
            if (value && VALID_EFFORTS.has(value)) {
                result.effort = value as ParsedClaudeRemoteArgs['effort'];
            }
            i += advance;
            continue;
        }
        if (arg === '--chrome') {
            result.extraArgs.chrome = null;
            continue;
        }
        if (arg === '--no-chrome') {
            result.extraArgs['no-chrome'] = null;
            continue;
        }
        if (arg === '--worktree' || arg === '-w' || arg.startsWith('--worktree=')) {
            if (arg.startsWith('--worktree=')) {
                const name = arg.slice('--worktree='.length).trim();
                result.extraArgs.worktree = name || null;
            } else {
                const next = claudeArgs[i + 1];
                if (next && !next.startsWith('-')) {
                    result.extraArgs.worktree = next;
                    i += 1;
                } else {
                    result.extraArgs.worktree = null;
                }
            }
            continue;
        }
        if (arg === '--mcp-profile' || arg.startsWith('--mcp-profile=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--mcp-profile');
            const normalized = normalizeClaudeMcpProfile(value);
            if (normalized) result.mcpProfile = normalized;
            i += advance;
            continue;
        }
        if (arg === '--native-clean') {
            result.mcpProfile = 'none';
            continue;
        }
        if (arg === '--claude-executable' || arg.startsWith('--claude-executable=')) {
            const { value, advance } = readOptionValue(claudeArgs, i, '--claude-executable');
            if (!value?.trim()) throw new Error('--claude-executable requires system, bundled, or an executable path');
            result.claudeExecutable = value;
            i += advance;
            continue;
        }
    }

    return result;
}

/**
 * Pure/injectable: resolve `pathToClaudeCodeExecutable` from flag/env.
 *
 * - undefined / 'bundled': return undefined (use SDK bundled Claude binary — safe default).
 * - 'system': resolve `claude` on PATH (fail explicitly if missing).
 * - explicit path: require an existing executable.
 */
export function resolveClaudeExecutable(
    spec: string | undefined,
    deps: {
        fileExists?: (path: string) => boolean;
        whichClaude?: () => string | undefined;
    } = {},
): string | undefined {
    const trimmed = spec?.trim();
    if (!trimmed || trimmed === 'bundled') return undefined;
    const fileExists = deps.fileExists ?? existsSync;
    const resolved = trimmed === 'system' ? (deps.whichClaude ?? defaultWhichClaude)() : trimmed;
    if (!resolved || !fileExists(resolved)) {
        throw new Error('Selected Claude Code executable is unavailable. Check --claude-executable or HAPPY_CLAUDE_EXECUTABLE.');
    }
    return resolved;
}

function defaultWhichClaude(): string | undefined {
    try {
        const cmd = process.platform === 'win32' ? 'where' : 'which';
        const out = execFileSync(cmd, ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        return out.split(/\r?\n/)[0]?.trim() || undefined;
    } catch {
        return undefined;
    }
}
