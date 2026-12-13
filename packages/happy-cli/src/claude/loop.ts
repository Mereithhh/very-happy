import { ApiSessionClient } from "@/api/apiSession"
import { MessageQueue2 } from "@/utils/MessageQueue2"
import { logger } from "@/ui/logger"
import { Session } from "./session"
// B-512: the local launcher (claudeLocal → sandbox runtime) is imported only
// when local mode actually runs; daemon-spawned remote sessions never load it.
import type { LauncherResult } from "./claudeLocalLauncher"
import { claudeRemoteLauncher } from "./claudeRemoteLauncher"
import { ApiClient } from "@/lib"
import type { JsRuntime } from "./runClaude"
import type { SandboxConfig } from "@/persistence"
import type { ClaudeSdkPermissionMode } from './utils/permissionMode'
import type { ClaudePrewarmLease } from './claudePrewarm'

// Re-export permission mode type from api/types
// Single unified type with 7 modes - Codex modes mapped at SDK boundary
export type { PermissionMode } from "@/api/types"
import type { PermissionMode } from "@/api/types"

export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface EnhancedMode {
    permissionMode: PermissionMode;
    model?: string;
    fallbackModel?: string;
    customSystemPrompt?: string;
    appendSystemPrompt?: string;
    allowedTools?: string[];
    disallowedTools?: string[];
    /** Effort level passed through to the Claude Agent SDK as the `effort` option. */
    effort?: ClaudeEffort;
    /** B-1015: MCP profile ('full' | 'minimal' | 'none' = native clean mode). */
    mcpProfile?: 'full' | 'minimal' | 'none';
    /** B-1015: Extra directories passed to SDK `additionalDirectories` (--add-dir). */
    additionalDirectories?: string[];
}

interface LoopOptions {
    path: string
    model?: string
    localModel?: () => string | undefined
    permissionMode?: PermissionMode
    startingMode?: 'local' | 'remote'
    onModeChange: (mode: 'local' | 'remote') => void
    mcpServers: Record<string, any>
    session: ApiSessionClient
    api: ApiClient,
    claudeEnvVars?: Record<string, string>
    claudeArgs?: string[]
    messageQueue: MessageQueue2<EnhancedMode>
    allowedTools?: string[]
    sandboxConfig?: SandboxConfig
    onSessionReady?: (session: Session) => void
    onAbort?: () => void
    onPermissionModeChange?: (mode: ClaudeSdkPermissionMode) => void
    /** B-262 batch 2: SDK-reported effective mode from system/init. */
    onEffectivePermissionMode?: (mode: string) => void
    /**
     * The exact string handed to the SDK for this turn, after batching and
     * after attachment manifests were appended. The remote-mode JSONL scanner
     * de-duplicates by content, so it must remember THIS string — not the
     * per-message text the app sent (B-355).
     */
    onPromptFinalized?: (text: string) => void
    /** Path to temporary settings file with SessionStart hook (required for session tracking) */
    hookSettingsPath: string
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    jsRuntime?: JsRuntime
    /** B-515: warm Claude process lease for the first remote launch (claudePrewarm.ts). */
    claudePrewarm?: () => ClaudePrewarmLease | null
}

export async function loop(opts: LoopOptions): Promise<number> {

    // Get log path for debug display
    const logPath = logger.logFilePath;
    let session = new Session({
        api: opts.api,
        client: opts.session,
        path: opts.path,
        sessionId: null,
        claudeEnvVars: opts.claudeEnvVars,
        claudeArgs: opts.claudeArgs,
        mcpServers: opts.mcpServers,
        logPath: logPath,
        messageQueue: opts.messageQueue,
        allowedTools: opts.allowedTools,
        sandboxConfig: opts.sandboxConfig,
        onModeChange: opts.onModeChange,
        onAbort: opts.onAbort,
        hookSettingsPath: opts.hookSettingsPath,
        jsRuntime: opts.jsRuntime,
        claudePrewarm: opts.claudePrewarm,
    });

    opts.onSessionReady?.(session)

    let mode: 'local' | 'remote' = opts.startingMode ?? 'local';
    while (true) {
        logger.debug(`[loop] Iteration with mode: ${mode}`);

        switch (mode) {
            case 'local': {
                const { claudeLocalLauncher } = await import("./claudeLocalLauncher");
                const result: LauncherResult = await claudeLocalLauncher(session, opts.localModel ? opts.localModel() : opts.model);
                switch (result.type ) {
                    case 'switch':
                        mode = 'remote';
                        opts.onModeChange?.(mode);
                        break;
                    case 'exit':
                        return result.code;
                    default:
                        const _: never = result satisfies never;
                }
                break;
            }

            case 'remote': {
                const reason = await claudeRemoteLauncher(session, opts.onPermissionModeChange, opts.onEffectivePermissionMode, opts.onPromptFinalized);
                switch (reason) {
                    case 'exit':
                        return 0;
                    case 'switch':
                        mode = 'local';
                        opts.onModeChange?.(mode);
                        break;
                    default:
                        const _: never = reason satisfies never;
                }
                break;
            }

            default: {
                const _: never = mode satisfies never;
            }
        }
    }
}
