import { nativeApproval } from './nativeApproval';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApiSessionClient } from '@/api/apiSession';
import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { assistantHome } from './bootstrap';
import { MAIN_AGENT_PROVENANCE_SYSTEM_PROMPT, mainAgentPromptText } from './turnOrigin';
import { registerSystemCardRunner, systemCardPromptText } from './systemCardChoice';

/**
 * B-916c: build the main agent runtime. Gate 1 always holds its defaults; a
 * failure anywhere else leaves gate 2 failing closed (no board → non-none
 * dispatches are refused).
 */
export async function prepareMainAgentForSession(session: ApiSessionClient, credentials: Credentials, engine = 'claude') {
    const [{ prepareMainAgent, attentionDispatchBoard, accountCardLang, MAIN_AGENT_GATES_CAPABILITY, MAIN_AGENT_SAFETY_CAPABILITY }, { setAssistantExtraDenied, setAssistantBuiltinsAllowed, assistantBuiltinsAllowedBy }, { sharedAttentionClient }, { runClaudeOneShot, resolveClaudeBinary }, { sessionWebUrl }, { httpKvIo }] = await Promise.all([
        import('@/assistant/gates/setup'),
        import('@/assistant/dispatcherTools'),
        import('@/attention/client'),
        import('@/claude/utils/titleGenerator'),
        import('@/commands/sessionMessage'),
        import('@/assistant/mainAgentPointer'),
    ]);
    const log = (line: string) => logger.debug(line);
    const binary = engine === 'claude' ? resolveClaudeBinary() : null;
    // B-922: a KV that throws (not 404) reads as the strict preset, so read through the throwing client.
    const kv = httpKvIo(configuration.serverUrl, () => credentials.token);
    const runtime = await prepareMainAgent({
        kvGet: (key) => kv.get(key),
        kv,
        board: attentionDispatchBoard(sharedAttentionClient(), () => session.sessionId),
        classify: !binary || process.env.HAPPY_MAIN_AGENT_CLASSIFIER === 'off' ? null : (prompt) => runClaudeOneShot(binary, prompt),
        approvalLink: (boardItemId) => `${sessionWebUrl(session.sessionId)}?panel=board （决策 ${boardItemId}）`,
        lang: await accountCardLang(),
        log,
    });
    setAssistantExtraDenied(runtime.denylist.sdkDisallowed);
    setAssistantBuiltinsAllowed(assistantBuiltinsAllowedBy(runtime.safety.policy));
    try {
        session.updateMetadata((metadata) => ({ ...metadata, capabilities: [...new Set([...(metadata.capabilities ?? []), MAIN_AGENT_GATES_CAPABILITY, MAIN_AGENT_SAFETY_CAPABILITY])] }));
    } catch (error) {
        logger.debug('[START] main agent capability publish failed:', error);
    }
    logger.debug(`[START] Main agent gates on: ${runtime.denylist.patterns.length} deny patterns, ${runtime.extraDirectories.length} skill root(s), safety ${runtime.safety.safety.preset}${runtime.safety.failedClosed ? " (fail-closed)" : ""}`);
    return runtime;
}

export function isManagedEngine(engine: string, env: NodeJS.ProcessEnv = process.env): boolean {
    return (engine === 'codex' || engine === 'agy' || engine === 'dsh')
        && env.HAPPY_MAIN_AGENT_ENGINE === engine && env.HAPPY_SESSION_VARIANT === 'assistant'
        && !env.VH_TEAM_SCOPE_FILE && !env.VH_ORG_AGENT_ID && !env.VH_ISSUE_ID && !env.HAPPY_FORKED_FROM_SESSION_ID;
}

export async function prepareManagedEngine(session: ApiSessionClient, credentials: Credentials, engine: string) {
    const runtime = await prepareMainAgentForSession(session, credentials, engine);
    registerSystemCardRunner('gates', runtime.boardChoice);
    // Non-Claude runners do not read the account's existing CLAUDE.md charter.
    const charter = readFileSync(join(assistantHome(), 'CLAUDE.md'), 'utf8').slice(0, 32_000);
    const protectedTools = async (name: string, raw: unknown) => {
        const request = nativeApproval(name, raw);
        if (!request) return 'deny';
        const { tool, input } = request;
        const result = await runtime.preToolUse({
            hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: assistantHome(),
        });
        return 'hookSpecificOutput' in result ? result.hookSpecificOutput.permissionDecision : undefined;
    };
    const prompt = async (text: string, localId?: string | null, meta?: { sentFrom?: unknown } | null) => {
        const card = await systemCardPromptText(localId ?? undefined, line => logger.debug(line));
        const content = card ?? mainAgentPromptText(true, text, localId, meta);
        return [charter, MAIN_AGENT_PROVENANCE_SYSTEM_PROMPT, content].join('\n\n');
    };
    return { ...runtime, protectedTools, prompt };
}
