/**
 * Auto title generator (LLM bypass — does NOT depend on Claude calling the
 * Happy `change_title` MCP tool from inside the session).
 *
 * On the first user message of a session that has no summary yet, we spawn
 * a one-shot, cheap `claude -p --model haiku` against the already-authenticated
 * local Claude binary to produce a short title, then write it via the same
 * primitive the MCP handler uses: `sendClaudeSessionMessage({ type: 'summary',
 * summary, leafUuid })`. That stamps `metadata.summary.text`, which the app's
 * ChatHeaderView renders.
 *
 * Design contract:
 *  - At most one generation attempt per session (guarded by a flag).
 *  - Fire-and-forget: never blocks the session loop.
 *  - Failures are swallowed and only logged; empty/garbage output is dropped
 *    (better to have no title than a bad one).
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { TITLE_PROMPT_PREFIX } from './oneShotPrompts';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { logger } from '@/ui/logger';
import { projectPath } from '@/projectPath';
import type { ApiSessionClient } from '@/api/apiSession';
import { accountClaudeSettings } from '@/agentProfiles/wrapperAccount';
import { withTaggedBaseUrl } from '@/modelTagging/conversationBaseUrl';

const MAX_PROMPT_SAMPLE_CHARS = 500;
const MAX_TITLE_CHARS = 60;
const GENERATION_TIMEOUT_MS = 30_000;

type ClaudeVersionUtils = { findGlobalClaudeCliPath: () => { path: string; source: string } | null };

function loadClaudeVersionUtils(): ClaudeVersionUtils {
    const require = createRequire(import.meta.url);
    return require(resolve(join(projectPath(), 'scripts', 'claude_version_utils.cjs'))) as ClaudeVersionUtils;
}

/**
 * Resolve the local Claude CLI binary path via the shared cjs util
 * (HAPPY_CLAUDE_PATH → PATH → npm/bun global → homebrew → native installer),
 * falling back to `claude` on PATH when nothing is found.
 *
 * B-278: uses `findGlobalClaudeCliPath()`, which returns null on a miss. The
 * launcher-facing `getClaudeCliPath()` prints install help and calls
 * `process.exit(1)` instead — inside the wrapper that killed the whole session
 * for a missing title, and no try/catch can stop an exit.
 *
 * Exported for other LLM-bypass utilities (boardAnalyzer) that share the
 * same one-shot `claude -p --model haiku` contract.
 */
export function resolveClaudeBinary(loadUtils: () => ClaudeVersionUtils = loadClaudeVersionUtils): string {
    try {
        const found = loadUtils().findGlobalClaudeCliPath();
        if (found && typeof found.path === 'string' && found.path.length > 0) return found.path;
    } catch (error) {
        logger.debug('[titleGenerator] findGlobalClaudeCliPath failed; falling back to PATH', { error: String(error) });
    }
    // Fallback: spawn `claude` from PATH (or HAPPY_CLAUDE_PATH). The daemon has
    // ~/.local/bin on PATH, so this resolves even if the cjs util can't be required.
    return process.env.HAPPY_CLAUDE_PATH || 'claude';
}

/** Exported for the one-shot marker test only (oneShotPrompts.test.ts): the
 *  import picker hides transcripts whose prompt starts with
 *  `TITLE_PROMPT_PREFIX`, so the two must not drift apart. */
export function buildPrompt(firstUserMessage: string): string {
    const sample = firstUserMessage.slice(0, MAX_PROMPT_SAMPLE_CHARS);
    return `${TITLE_PROMPT_PREFIX} (match the message's language). Be concrete — name the actual task/subject. Do NOT output generic placeholders like "新对话"/"New chat"/"Conversation"/"Untitled". No quotes, no trailing punctuation. Reply with ONLY the title.\n\nMessage: "${sample}"`;
}

// Generic/placeholder titles we'd rather drop than display (they look identical
// to the app's default "new chat" label, making auto-titling seem broken).
const GENERIC_TITLES = new Set([
    'new chat', 'new conversation', 'conversation', 'chat', 'untitled', 'new session',
    '新对话', '新会话', '对话', '会话', '聊天', '未命名',
]);

/**
 * Strip quotes / newlines / wrapping markdown, collapse whitespace, drop a
 * trailing period, and clamp length. Returns null if nothing usable remains.
 */
function sanitizeTitle(raw: string): string | null {
    let title = raw.trim();
    if (!title) return null;
    // Take the first non-empty line only — models sometimes add a trailing
    // explanation line despite the instruction.
    const firstLine = title.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
    if (!firstLine) return null;
    title = firstLine;
    // Strip surrounding quotes / backticks.
    title = title.replace(/^["'`]+/, '').replace(/["'`]+$/, '').trim();
    // Drop a single trailing sentence-ending punctuation.
    title = title.replace(/[.。!?！？,，:：;；]+$/, '').trim();
    if (!title) return null;
    if (title.length > MAX_TITLE_CHARS) {
        title = title.slice(0, MAX_TITLE_CHARS).trim();
    }
    if (!title) return null;
    // Drop generic placeholders — better to leave the default than set a title
    // indistinguishable from "new chat".
    if (GENERIC_TITLES.has(title.toLowerCase().replace(/\s+/g, ' ').trim())) return null;
    return title;
}

/**
 * Run `claude -p --model haiku "<prompt>"` once and capture stdout.
 * Resolves to the raw stdout string, or null on any failure/timeout.
 *
 * Exported for other LLM-bypass utilities (boardAnalyzer) — same contract:
 * one-shot subprocess, 30s timeout, failures swallowed into null.
 */
/**
 * The one-shot needs no tools, MCP servers, hooks, skills or a saved
 * transcript. Without these flags every new session's title generation also
 * started the user's whole stdio MCP set (e.g. `npx … @latest` servers) and ran
 * their SessionStart/SessionEnd hooks, next to the session's own Claude start
 * (dev-sg 2026-09-30: 3 runs 6.3/7.6/6.8 s plain vs 4.8/5.7/6.2 s lean). Flags
 * exist since Claude Code 2.x; an unknown flag only makes this best-effort
 * call return null.
 */
export function oneShotArgs(accountSettings: Record<string, unknown> = {}): string[] {
    return [
        '-p',
        '--model', 'haiku',
        '--strict-mcp-config',
        '--settings', JSON.stringify({ ...accountSettings, disableAllHooks: true }),
        '--no-session-persistence',
        '--disable-slash-commands',
    ];
}
export const ONE_SHOT_ARGS: readonly string[] = oneShotArgs();

export function runClaudeOneShot(binary: string, prompt: string): Promise<string | null> {
    return new Promise((resolve) => {
        let settled = false;
        const done = (value: string | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        let child: ReturnType<typeof spawn>;
        try {
            // B-850a: the session's account settings (apiKeyHelper) ride along —
            // without them a one-shot in an API-account session inherited the
            // account's ANTHROPIC_BASE_URL but authenticated with the MACHINE
            // login, sending that token to the account's endpoint.
            child = spawn(binary, [...oneShotArgs(withTaggedBaseUrl(accountClaudeSettings(), 'other')), prompt], {
                stdio: ['ignore', 'pipe', 'ignore'],
                // HAPPY_MANAGED=1: this claude is run BY happy. The user-wide
                // terminal-mirror SessionStart hook exits on it, so a one-shot
                // spawned from inside a vh web terminal (VH_TERMINAL_ID
                // inherited — B-500's pi terminal bridge, or `very-happy` typed
                // in a terminal) never binds a mirror session to itself.
                env: { ...process.env, HAPPY_MANAGED: '1' },
            });
        } catch (error) {
            logger.debug('[titleGenerator] spawn failed', { error: String(error) });
            done(null);
            return;
        }

        const timer = setTimeout(() => {
            logger.debug('[titleGenerator] generation timed out, killing claude one-shot');
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            done(null);
        }, GENERATION_TIMEOUT_MS);

        let stdout = '';
        child.stdout?.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8');
        });
        child.on('error', (error) => {
            clearTimeout(timer);
            logger.debug('[titleGenerator] claude one-shot error', { error: String(error) });
            done(null);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                logger.debug(`[titleGenerator] claude one-shot exited with code ${code}`);
                done(null);
                return;
            }
            done(stdout);
        });
    });
}

/**
 * One-shot title for a user prompt: locate the local claude binary, run the
 * haiku one-shot, sanitize. Resolves null on any failure/garbage (callers keep
 * whatever title they had). Shared by the session TitleGenerator below and the
 * terminal bridge (`very-happy mcp --terminal-tools`), which titles a hand-run
 * pi's tab from the same prompt sample (B-500).
 */
export async function suggestTitleForPrompt(prompt: string): Promise<string | null> {
    const binary = resolveClaudeBinary();
    if (!binary) {
        logger.debug('[titleGenerator] no claude binary; skipping auto-title');
        return null;
    }
    const stdout = await runClaudeOneShot(binary, buildPrompt(prompt));
    if (stdout == null) return null;
    const title = sanitizeTitle(stdout);
    if (!title) logger.debug('[titleGenerator] empty/unusable title output; skipping');
    return title;
}

/**
 * Per-session auto-title hook. Construct once per session and call
 * `maybeGenerate(text)` on every observed user message — it self-gates so
 * only the first message of a title-less session actually triggers work.
 */
export class TitleGenerator {
    private triggered = false;

    constructor(private readonly session: ApiSessionClient, private readonly localOnly = false) { }

    /**
     * Fire-and-forget. Returns immediately. Safe to call on every user
     * message; only the first call on a session without an existing summary
     * does anything.
     */
    maybeGenerate(firstUserMessage: string | null | undefined): void {
        if (this.triggered) return;
        if (!firstUserMessage || firstUserMessage.trim().length === 0) return;
        // Already has a title (set previously, by MCP, or manually) — skip.
        if (this.session.getMetadata()?.summary?.text) {
            this.triggered = true;
            return;
        }
        this.triggered = true;

        // Detach from the caller's control flow entirely.
        void this.generate(firstUserMessage).catch((error) => {
            logger.debug('[titleGenerator] generation rejected', { error: String(error) });
        });
    }

    private async generate(firstUserMessage: string): Promise<void> {
        // Re-check: a title may have been set between the gate and now.
        if (this.session.getMetadata()?.summary?.text) {
            logger.debug('[titleGenerator] summary appeared before generation; skipping');
            return;
        }

        // Do not send a prompt to another provider just for a session label.
        const title = this.localOnly
            ? sanitizeTitle(firstUserMessage.split(/\r?\n/, 1)[0].replace(/\s+/g, ' '))
            : await suggestTitleForPrompt(firstUserMessage);
        if (!title) return;

        // Final guard against a race with MCP/manual title.
        if (this.session.getMetadata()?.summary?.text) {
            logger.debug('[titleGenerator] summary set during generation; not overwriting');
            return;
        }

        logger.debug('[titleGenerator] setting auto-title');
        this.session.sendClaudeSessionMessage({
            type: 'summary',
            summary: title,
            leafUuid: randomUUID(),
        });
    }
}
