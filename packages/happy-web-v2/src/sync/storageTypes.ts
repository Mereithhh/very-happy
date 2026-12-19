import { CodexContextUsageSchema, CodexGoalSchema, ContextUsageSchema, DshContextUsageSchema } from '@slopus/happy-wire';
import { z } from "zod";
import type { SessionShareInfo } from './sessionShareTypes';

//
// Agent states
//

export const MetadataSchema = z.object({
    models: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullish(),
        resolvedModel: z.string().optional(),
        reasoningEfforts: z.array(z.string()).optional(),
        defaultReasoningEffort: z.string().optional(),
    })).optional(),
    currentModelCode: z.string().optional(),
    // B-908: the window Claude Code measures the running model against (wrapper-reported).
    currentContextWindow: z.number().optional().catch(undefined),
    // B-977: Codex — the context mode the wrapper runs and, per model, the windows of both modes (read through happy-wire).
    codexContextMode: z.string().optional().catch(undefined),
    codexContextWindows: z.unknown().optional(),
    defaultModelCode: z.string().optional(),
    // B-844: model the machine's own agent config pins (Codex config/read,
    // Gemini settings); null = none; absent = older wrapper (unknown).
    configuredModel: z.string().nullable().optional(),
    // B-971b: Codex — the machine config.toml's own model (also on an account,
    // where configuredModel is the account's) and why config/read failed
    // (raw; read through readCodexConfigReadError). Absent = older wrapper.
    machineConfigModel: z.string().nullable().optional().catch(undefined),
    configReadError: z.unknown().optional(),
    // B-844c: explicit model the wrapper keeps applying to turns without one
    // (an earlier pick); null = none; absent = older wrapper (unknown).
    stickyModel: z.string().nullable().optional(),
    // B-883b: the wrapper's verdict that this machine's account/provider
    // refused 1M context; raw, read through readLongContextUnsupported (wire).
    longContextUnsupported: z.unknown().optional(),
    // B-849b: the session's own model / thinking choice, recorded by the
    // wrapper; read through the runIntent whitelist (sync/runPicks.ts).
    modelIntent: z.string().nullable().optional(),
    effortIntent: z.string().nullable().optional(),
    // B-850c: the account the wrapper ACTUALLY runs on (absent = old wrapper,
    // null = machine login). Kept raw and read through the whitelist in
    // sync/agentProfiles.ts so a newer shape never drops the metadata.
    agentProfile: z.unknown().optional(),
    // C-143: 'tagged' | 'untagged:<reason>' — why answers do (not) get feedback buttons. Absent = older wrapper.
    modelTagging: z.string().nullable().optional(),
    operatingModes: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullish(),
    })).optional(),
    currentOperatingModeCode: z.string().optional(),
    thoughtLevels: z.array(z.object({
        code: z.string(),
        value: z.string(),
        description: z.string().nullish(),
    })).optional(),
    currentThoughtLevelCode: z.string().optional(),
    path: z.string(),
    host: z.string(),
    version: z.string().optional(),
    agentRuntime: z.object({
        transport: z.string(), executable: z.string().optional(), version: z.string().optional(),
        profile: z.string().optional(), bridge: z.string().optional(),
        baselineModel: z.string().optional(), baselineEffort: z.string().optional(),
    }).optional().catch(undefined),
    name: z.string().optional(),
    os: z.string().optional(),
    summary: z.object({
        text: z.string(),
        updatedAt: z.number(),
        /** B-1022: 'user' = renamed by hand on Web; the CLI then never lets the
         *  agent / auto-title overwrite it. Clearing the title unlocks. Plain
         *  string + read whitelist (=== 'user') so a future value never fails
         *  the whole metadata parse. Optional only — NO .default() (铁律 1). */
        source: z.string().optional(),
    }).optional(),
    machineId: z.string().optional(),
    claudeSessionId: z.string().optional(), // Claude Code session ID
    codexThreadId: z.string().optional(), // Codex app-server thread ID
    /** B-901: the CLI's crash-loop streak for a Codex thread (codexCrashLoop.ts);
     *  kept here so a Web metadata write does not strip it. No default (铁律 1). */
    codexResumeCrash: z.object({ threadId: z.string(), count: z.number(), at: z.number() }).passthrough().optional().catch(undefined),
    piSessionId: z.string().optional(), // B-633: pi session id (resume reopens it via pi-acp session/load)
    dshSessionId: z.string().optional(), // B-952: DeepSeek Harness session id (resume reopens it via ACP session/resume)
    agySessionId: z.string().optional(), // Antigravity CLI session id (resume reopens it via ACP session/load or session/resume)
    geminiSessionId: z.string().optional(), // Gemini CLI session id (resume reopens it via ACP session/load)
    tools: z.array(z.string()).optional(),
    slashCommands: z.array(z.string()).optional(),
    mcpServers: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
    skills: z.array(z.string()).optional(),
    attachmentKinds: z.array(z.string()).optional(),
    /** The connected Claude runner can remove pending queue items by local id. */
    queueCancellation: z.boolean().optional(),
    /** Explicit daemon/CLI feature negotiation. Optional; never default it. */
    capabilities: z.array(z.string()).optional(),
    /** B-586: session started inside a linked git worktree (wrapper snapshot). Lenient: never drops the session. */
    /** B-873b (spec 2026-11-issues §4): the issue a daemon spawned this session for. A display hint only — the binding is `IssueRun.sessionId`. Lenient. */
    teamOperationId: z.string().optional(),
    issue: z.object({ id: z.string(), key: z.string().optional() }).passthrough().nullable().optional().catch(undefined),
    worktree: z.object({ branch: z.string().nullable().optional(), root: z.string().optional() }).passthrough().nullable().optional().catch(undefined),
    /**
     * Effective permission mode the CLI process enforces right now (Claude SDK
     * vocabulary). Written only by the CLI; the web renders it instead of the
     * device-local guess. Absent on old CLIs — never default it.
     */
    permissionMode: z.string().optional(),
    homeDir: z.string().optional(), // User's home directory on the machine
    happyHomeDir: z.string().optional(), // Happy configuration directory 
    startedFromDaemon: z.boolean().optional(),
    hostPid: z.number().optional(), // Process ID of the session
    startedBy: z.enum(['daemon', 'terminal']).optional(),
    flavor: z.string().nullish(), // Session flavor/variant identifier
    /**
     * B-105 terminal mirror: the web terminal (tmux vh-<terminalId>) this
     * shadow session mirrors. Set by the daemon on flavor 'terminal-mirror'
     * sessions only; optional — older sessions/daemons never write it.
     */
    terminalId: z.string().optional(),
    /**
     * Session presentation variant. 'assistant' marks the machine-side
     * meta-agent session that the /assistant voice view attaches to.
     * Optional string (not an enum) so future variants and newer clients
     * pass through unchanged — old clients ignore unknown values by design.
     */
    variant: z.string().optional(),
    sandbox: z.any().nullish(), // Sandbox config metadata from CLI (or null when disabled)
    dangerouslySkipPermissions: z.boolean().nullish(), // Claude --dangerously-skip-permissions mode (or null when unknown)
    lifecycleState: z.string().optional(),
    lifecycleStateSince: z.number().optional(),
    archivedBy: z.string().optional(),
    archiveReason: z.string().optional(),
    /**
     * B-587: the wrapper exited by idle hibernation (offline, restorable);
     * cleared by the next wrapper. Declared so a web metadata write keeps it.
     * Lenient: a shape mismatch must not fail the whole metadata parse.
     */
    hibernation: z.object({
        at: z.number(),
        seq: z.number().optional(),
        idleMs: z.number().optional(),
    }).passthrough().optional().catch(undefined),
    /**
     * B-679: the message cursor of a wrapper that went offline (SIGTERM /
     * `sessions stop`); the next wrapper replays input stored above it and
     * clears it. Declared so a web metadata write (rename, tags) keeps it.
     */
    exitCursor: z.object({
        at: z.number(),
        seq: z.number(),
    }).passthrough().optional().catch(undefined),
    /** B-587: user opted this session out of idle hibernation. Never default it. */
    keepAwake: z.boolean().optional().catch(undefined),
    /** B-1092: user locked this session against automatic updates, hibernation, and auto-archiving. Never default it. */
    noAutoUpdateOrArchive: z.boolean().optional().catch(undefined),
    /**
     * Lineage for sessions created via the fork / duplicate flow.
     * `parentSessionId` is the Happy session this one was branched from.
     * `forkedFromMessageId` is the in-app message id used as the rewind
     * point (only set for "duplicate from message", not for plain fork).
     * Both ride inside encrypted metadata so the server stays oblivious.
     */
    parentSessionId: z.string().optional(),
    forkedFromMessageId: z.string().optional(),
    /**
     * B-531: the fork's wrapper writes this once the server accepted its
     * replayed history; `very-happy spawn --fork --prompt` waits for it.
     * Declared so a web metadata write (rename, priority) does not strip it
     * while a CLI is still waiting. B-880: `done: false` + `total` / `sent`
     * while the replay uploads — the web parks the session meanwhile
     * (importBackfill.ts). Lenient on purpose: a shape mismatch must not fail
     * the whole metadata parse.
     */
    forkBackfill: z.object({
        done: z.boolean().optional(),
        count: z.number().optional(),
        failed: z.boolean().optional(),
        completedAt: z.number().optional(),
        total: z.number().optional(),
        sent: z.number().optional(),
    }).passthrough().optional().catch(undefined),
    /**
     * B-544: the wrapper's newest in-place rewind. Written by the wrapper
     * before it acks `conversation-rewind`; when the ack is lost the web
     * continues only if `requestId` is its own. Declared so a web metadata
     * write keeps it (a stripped field is deleted). Lenient, plain strings,
     * no defaults (铁律 1/14).
     */
    rewind: z.object({
        requestId: z.string(),
        action: z.string().optional(),
        sourceClaudeSessionId: z.string().nullable().optional(),
        claudeSessionId: z.string().nullable().optional(),
        at: z.number().optional(),
        state: z.string().optional(),
        /** B-961 (Codex, state `applied`): the rewound prompt — a web that missed the ack hides from it. */
        sourceId: z.string().optional(),
        codexItemId: z.string().optional(),
    }).passthrough().nullable().optional().catch(undefined),
    /** B-961: web prompts that are not the first of their Codex turn — no edit / delete on them. */
    codexTurnFollowers: z.array(z.string()).optional().catch(undefined),
    /**
     * B-290: the Claude conversation (claude CLI / desktop / claude.ai
     * transcript) this session was imported from. Written by the CLI at
     * spawn; the import picker labels such originals "imported before" and
     * still offers them (B-600 — a failed import must not hide the original).
     */
    importedFromClaudeSessionId: z.string().optional(),
    /**
     * B-464: the Codex thread (codex TUI / exec / desktop rollout) this
     * session was imported from; `codexThreadId` is the fork it continues on.
     */
    importedFromCodexThreadId: z.string().optional(),
    /**
     * User-assigned tags for this session (sidebar chips + `#tag` search).
     * Optional only — NO zod .default([]): clients that never touched tags
     * must not write an empty array into metadata. Edited via the rename
     * modal (sessionUpdateTitleTags); rides inside encrypted metadata.
     */
    tags: z.array(z.string()).optional(),
    /**
     * Task Board V2: latest daemon-side LLM analysis of this session
     * (happy-cli boardAnalyzer, opt-in). Absent until the machine-local
     * `boardLlm` toggle produces a first verdict. NO zod .default() —
     * optional only, so clients that never saw the field don't write one.
     */
    board: z.object({
        /** board task (KV vh.board-tasks.v1) this session was classified under */
        taskId: z.string().optional(),
        attention: z.enum(['none', 'review', 'blocked']).optional(),
        /** one-line progress note (Chinese) */
        progress: z.string().optional(),
        /** B-556: optional phase from report_progress; readers whitelist known
         *  values and show others as text (铁律 14). Lenient: a bad value drops
         *  only this field. No default (铁律 1). */
        phase: z.string().optional().catch(undefined),
        analyzedAt: z.number(),
    }).optional(),
    /**
     * When the USER marked this session done (task-board ✓ — an explicit
     * human action, never stamped by the agent finishing). The board's Done
     * column derives its session records from this. Optional only — NO zod
     * .default(), same discipline as `tags`/`board`.
     */
    completedAt: z.number().optional(),
});

export type Metadata = z.infer<typeof MetadataSchema>;

export const AgentStateSchema = z.object({
    contextUsage: ContextUsageSchema.nullish(),
    controlledByUser: z.boolean().nullish(),
    /** B-507: the wrapper's in-flight background tasks (renewed every 60s while
     *  non-empty). Detail only — the live COUNT comes from the heartbeat lease
     *  (`heartbeatLease.backgroundTaskCount`); this is a cross-machine timestamp
     *  and never decides whether anything is running. */
    backgroundTasks: z.object({
        updatedAt: z.number(),
        tasks: z.array(z.object({
            id: z.string(),
            type: z.string().nullish(),
            description: z.string().nullish(),
            startedAt: z.number().nullish(),
            /** B-913: what a backgrounded Bash runs (CLI-clipped). */
            command: z.string().nullish().catch(undefined),
            /** B-913: the turn that launched it. */
            turn: z.object({ startedAt: z.number(), prompt: z.string() }).nullish().catch(undefined),
        })),
    }).nullish(),
    /** B-913: the last turn ended on a model / upstream API error (wrappers
     *  with `turn-failure-v1`); read through `sessionTurnFailure`. Lenient:
     *  a malformed value drops only this field. */
    turnFailure: z.object({
        at: z.number(),
        summary: z.string(),
        provider: z.string().nullish(),
        status: z.number().nullish(),
    }).nullish().catch(undefined),
    /** B-953: the Codex thread's goal (`/goal`, wrappers with `codex-goal-v1`);
     *  read through `sessionCodexGoal`. Lenient like turnFailure. */
    codexGoal: CodexGoalSchema.nullish().catch(undefined),
    /** B-963: Codex context occupancy; read through `sessionCodexContext`. */
    codexContextUsage: CodexContextUsageSchema.nullish().catch(undefined),
    /** B-970: dsh context occupancy; read through `sessionDshContext`. */
    dshContextUsage: DshContextUsageSchema.nullish().catch(undefined),
    requests: z.record(z.string(), z.object({
        tool: z.string(),
        arguments: z.any(),
        createdAt: z.number().nullish(),
        kind: z.enum(['tool', 'elicitation', 'user_dialog']).optional(),
        permissionSuggestions: z.array(z.object({
            type: z.string(),
            destination: z.string(),
        }).passthrough()).optional()
    })).nullish(),
    completedRequests: z.record(z.string(), z.object({
        tool: z.string(),
        arguments: z.any(),
        createdAt: z.number().nullish(),
        completedAt: z.number().nullish(),
        status: z.enum(['canceled', 'denied', 'approved']),
        reason: z.string().nullish(),
        mode: z.string().nullish(),
        allowedTools: z.array(z.string()).nullish(),
        decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).nullish()
    })).nullish()
});

export type AgentState = z.infer<typeof AgentStateSchema>;

export const TodoItemSchema = z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    id: z.string().optional(),
});

export const TodoItemsSchema = z.array(TodoItemSchema);

export type TodoItem = z.infer<typeof TodoItemSchema>;

export interface Session {
    id: string,
    seq: number,
    /** B-619: present only on a session shared WITH this account (viewer / driver). Owner sessions carry nothing. */
    share?: SessionShareInfo,
    createdAt: number,
    updatedAt: number,
    active: boolean,
    activeAt: number,
    /** B-265: server-owned archive intent (ms epoch). `null` = not archived;
     *  `undefined` = unknown (server too old to report it). Distinguishes a
     *  deliberately archived session from one that merely went offline —
     *  both are `active === false`. */
    archivedAt?: number | null,
    /** B-942: records from this session's process the server skipped for being over its
     *  per-message limit (running total; absent = none, or a server too old to report it). */
    oversizeSkipped?: number,
    metadata: Metadata | null,
    metadataVersion: number,
    /** B-974e: no per-session data key (legacy CLI credentials); plugin widgets are refused on it. */
    legacyKey?: boolean,
    agentState: AgentState | null,
    agentStateVersion: number,
    thinking: boolean,
    thinkingAt: number,
    // Local (device-only, not synced) timestamp marking when `thinking` last
    // flipped false→true. Used by the session status bar to show "Thinking 12s".
    // Cleared (set to null/undefined) when thinking flips back to false. Set in
    // storage.applySessions so every code path that toggles thinking is covered.
    thinkingStartedAt?: number | null,
    presence: "online" | number, // "online" when active, timestamp when last seen
    todos?: TodoItem[];
    draft?: string | null; // Local draft message, not synced to server
    permissionMode?: string | null; // Pending local mode, rehydrated cross-device from latest sent message meta
    modelMode?: string | null; // Local model key, not synced to server
    effortLevel?: string | null; // Local effort level key, not synced to server
    contextMode?: string | null; // B-977: local Codex context window pick ('standard' | 'extended'), not synced to server
    // IMPORTANT: latestUsage is extracted from reducerState.latestUsage after message processing.
    // We store it directly on Session to ensure it's available immediately on load.
    // Do NOT store reducerState itself on Session - it's mutable and should only exist in SessionMessages.
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        /** 真实生效的模型 id（B-135）；旧客户端写的记录里没有这个字段，消费方必须容忍 undefined */
        model?: string;
        timestamp: number;
    } | null;
}

export interface DecryptedMessage {
    id: string,
    seq: number | null,
    localId: string | null,
    content: any,
    createdAt: number,
}

//
// Machine states
//

export const MachineMetadataSchema = z.object({
  teamsVersion: z.number().int().positive().optional(),
  teamLaunchVersion: z.number().int().positive().optional(),
  /** B-689: daemon acts on the owner's team `retry-operation`. Absent on old daemons. */
  teamRetryVersion: z.number().int().positive().optional(),
  /** B-962: the daemon continues members' own sessions on 「恢复团队」. Absent on old daemons. */
  teamRestoreVersion: z.number().int().positive().optional(),
  /** B-586: daemon serves the `worktree-*` RPCs (absent on old daemons). */
  worktreeVersion: z.number().int().positive().optional(),
  /** B-755: daemon serves `fs-mkdir` (「新建工作目录」). */
  fsMkdirVersion: z.number().int().positive().optional(),
  /** B-688: daemon serves the `model-config-*` RPCs (absent on old daemons). */
  modelConfigVersion: z.number().int().positive().optional(),
  /** B-719: daemon serves `harness-install` (Install / Update for coding-agent CLIs). */
  harnessInstallVersion: z.number().int().positive().optional(),
  officialPluginsVersion: z.number().int().positive().optional(),
    host: z.string(),
    platform: z.string(),
    happyCliVersion: z.string(),
    happyHomeDir: z.string(), // Directory for Happy auth, settings, logs (usually .happy/ or .happy-dev/)
    homeDir: z.string(), // User's home directory (matches CLI field name)
    // Optional fields that may be added in future versions
    username: z.string().optional(),
    arch: z.string().optional(),
    displayName: z.string().optional(), // Custom display name for the machine
    // Daemon status fields
    daemonLastKnownStatus: z.enum(['running', 'shutting-down']).optional(),
    daemonLastKnownPid: z.number().optional(),
    shutdownRequestedAt: z.number().optional(),
    shutdownSource: z.enum(['happy-app', 'happy-cli', 'os-signal', 'unknown']).optional(),
    cliAvailability: z.object({
        roleWorkerVersion: z.number().int().positive().optional(),
        claude: z.boolean(),
        codex: z.boolean(),
        gemini: z.boolean(),
        openclaw: z.boolean(),
        pi: z.boolean().optional(), // absent on daemons that predate the pi runner
        dsh: z.boolean().optional(), // B-952: absent on daemons that predate the dsh runner
        agy: z.boolean().optional(), // absent on daemons that predate the agy runner
        dshNode: z.string().nullable().optional(), // B-952: `node --version` on the daemon's PATH, only when dsh is installed
        dshPath: z.string().optional(), // B-956: the dir dsh was found in, when it is outside the daemon's PATH
        binSearch: z.literal(1).optional(), // B-956: the daemon also searched the login shell PATH and nvm/fnm/volta/mise/asdf dirs
        detectedAt: z.number(),
    }).optional(),
    resumeSupport: z.object({
        rpcAvailable: z.boolean(),
        requiresSameMachine: z.boolean(),
        requiresHappyAgentAuth: z.boolean(),
        happyAgentAuthenticated: z.boolean(),
        detectedAt: z.number(),
    }).optional(),
});

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>;

export interface Machine {
    id: string;
    seq: number;
    createdAt: number;
    updatedAt: number;
    active: boolean;
    activeAt: number;  // Changed from lastActiveAt to activeAt for consistency
    metadata: MachineMetadata | null;
    metadataVersion: number;
    daemonState: any | null;  // Dynamic daemon state (runtime info)
    daemonStateVersion: number;
    /** B-974e: registered without a data key (CLI signed in with legacy credentials).
     *  The server cannot open it, so plugin panels on it answer `machine_unsupported`. */
    legacyKey?: boolean;
}
