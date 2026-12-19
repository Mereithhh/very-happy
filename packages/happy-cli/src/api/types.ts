import { z } from 'zod'
import { AgentProfilesStateSchema, AgentVersionsSchema, type SessionAgentProfile } from '@slopus/happy-wire';
import type { Update, UpdateMachineBody } from '@slopus/happy-wire';
import type { ReleaseDrainNotice } from '@slopus/happy-wire';
import { UsageSchema } from '@/claude/types'
import type { SandboxConfig } from '@/persistence'

export {
  SessionMessageContentSchema,
  SessionMessageSchema,
  UpdateBodySchema,
  UpdateMachineBodySchema,
  UpdateSchema,
  UpdateSessionBodySchema,
} from '@slopus/happy-wire';
export type {
  SessionMessage,
  SessionMessageContent,
  Update,
  UpdateBody,
  UpdateMachineBody,
  UpdateSessionBody,
} from '@slopus/happy-wire';

/**
 * Permission mode type - includes both Claude and Codex modes
 * Must match MessageMetaSchema.permissionMode enum values
 *
 * Claude modes: default, acceptEdits, bypassPermissions, plan
 * Codex modes: read-only, safe-yolo, yolo
 *
 * When calling Claude SDK, Codex modes are mapped at the SDK boundary:
 * - yolo → bypassPermissions
 * - safe-yolo → default
 * - read-only → default
 */
export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto' | 'dontAsk' | 'read-only' | 'safe-yolo' | 'yolo'

/**
 * Usage data type from Claude
 */
export type Usage = z.infer<typeof UsageSchema>

/**
 * Socket events from server to client
 */
export interface ServerToClientEvents {
  update: (data: Update) => void
  'rpc-request': (data: { method: string, params: string }, callback: (response: string) => void) => void
  'rpc-registered': (data: { method: string }) => void
  'session-archive': (data: { sessionId: string }) => void
  /** B-864: a newer wrapper process now runs this session; stop driving it. */
  'session-superseded': (data: { sessionId: string; by: { startedAt: number; happyClient?: string } | null }) => void
  'rpc-unregistered': (data: { method: string }) => void
  'rpc-error': (data: { type: string, error: string }) => void
  ephemeral: (data: { type: 'activity', id: string, active: boolean, activeAt: number, thinking: boolean }) => void
  auth: (data: { success: boolean, user: string }) => void
  error: (data: { message: string }) => void
  'server-draining': (data: ReleaseDrainNotice) => void
}


/**
 * Socket events from client to server
 */
export interface ClientToServerEvents {
  'release-handover-result': (data: { result: 'success' | 'failed'; durationMs: number }) => void
  message: (data: { sid: string, message: any }) => void
  'session-alive': (data: {
    sid: string;
    time: number;
    thinking: boolean;
    mode?: 'local' | 'remote';
    /** B-507: background tasks still in flight (Claude only). Absent = the runner has no such notion. */
    backgroundTasks?: number;
  }) => void
  'session-end': (data: { sid: string, time: number }) => void,
  // Clipboard push: session → server → all of the user's web clients.
  // `payload` is the clipboard text, encrypted with the session key when
  // `enc` is true. `truncated`/`totalBytes` describe producer-side capping.
  'clipboard-push': (data: { payload: string, enc?: boolean, historyPayload?: string, historyTruncated?: boolean, truncated?: boolean, totalBytes?: number }) => void,
  /** B-309: encrypted live stream frame; relayed, never stored. */
  'session-stream': (data: { payload: string, enc?: boolean }) => void,
  // B-131 file preview push: session → server → all of the user's web clients.
  // `payload` is the file's ABSOLUTE PATH (not its contents), encrypted with the
  // session key when `enc` is true. The web client reads the file itself over the
  // existing fs-read RPC — that keeps this relay tiny and adds no new file access.
  'file-preview-push': (data: { payload: string, enc?: boolean, mode?: 'file' | 'diff', intent?: 'download' }) => void,
  'update-metadata': (data: { sid: string, expectedVersion: number, metadata: string }, cb: (answer: {
    // B-307: the server has always named account-resource refusals here
    // (`<resource>_rate_quota_exceeded`); this side just never declared it, so
    // no client could tell "back off for a minute" from "retry immediately".
    result: 'error',
    error?: string
  } | {
    result: 'version-mismatch'
    version: number,
    metadata: string
  } | {
    result: 'success',
    version: number,
    metadata: string
  }) => void) => void,
  'update-state': (data: { sid: string, expectedVersion: number, agentState: string | null }, cb: (answer: {
    result: 'error',
    error?: string   // B-307, as above
  } | {
    result: 'version-mismatch'
    version: number,
    agentState: string | null
  } | {
    result: 'success',
    version: number,
    agentState: string | null
  }) => void) => void,
  'ping': (callback: () => void) => void
  'rpc-register': (data: { method: string }) => void
  'rpc-unregister': (data: { method: string }) => void
  'rpc-call': (data: { method: string, params: string }, callback: (response: {
    ok: boolean
    result?: string
    error?: string
  }) => void) => void
  'usage-report': (data: {
    key: string
    sessionId: string
    tokens: {
      total: number
      [key: string]: number
    }
    cost: {
      total: number
      [key: string]: number
    }
  }) => void
}

/**
 * Session information
 */
export type Session = {
  id: string,
  seq: number,
  encryptionKey: Uint8Array;
  encryptionVariant: 'legacy' | 'dataKey';
  metadata: Metadata,
  metadataVersion: number,
  agentState: AgentState | null,
  agentStateVersion: number,
}

/**
 * Machine metadata - static information (rarely changes)
 */
export const MachineMetadataSchema = z.object({
  teamsVersion: z.number().int().positive().optional(),
  teamLaunchVersion: z.number().int().positive().optional(),
  /** B-962: daemon continues members' own sessions on a team restore (`resumeSessionId` launches). Absent on old daemons. */
  teamRestoreVersion: z.number().int().positive().optional(),
  /** B-689: daemon acts on the owner's team `retry-operation`. Absent on old daemons. */
  teamRetryVersion: z.number().int().positive().optional(),
  /** B-586: daemon serves the `worktree-*` RPCs. Absent on old daemons. */
  worktreeVersion: z.number().int().positive().optional(),
  /** B-755: this daemon serves `fs-mkdir` (web gates 「新建工作目录」 on it). */
  fsMkdirVersion: z.number().int().positive().optional(),
  /** B-688: daemon serves the `model-config-*` RPCs (harness model/provider config). */
  modelConfigVersion: z.number().int().positive().optional(),
  /** B-719: daemon serves `harness-install` (Install / Update buttons for coding-agent CLIs). */
  harnessInstallVersion: z.number().int().positive().optional(),
  officialPluginsVersion: z.number().int().positive().optional(),
  host: z.string(),
  platform: z.string(),
  happyCliVersion: z.string(),
  homeDir: z.string(),
  happyHomeDir: z.string(),
  happyLibDir: z.string(),
  cliAvailability: z.object({
    roleWorkerVersion: z.number().int().positive().optional(),
    claude: z.boolean(),
    codex: z.boolean(),
    gemini: z.boolean(),
    openclaw: z.boolean(),
    pi: z.boolean().optional(), // absent on daemons that predate the pi runner
    dsh: z.boolean().optional(), // B-952: absent on daemons that predate the dsh runner
    agy: z.boolean().optional(), // absent on daemons that predate the agy runner
    dshNode: z.string().nullable().optional(), // B-952: `node --version` on the daemon's PATH when dsh is installed
    detectedAt: z.number(),
  }).optional(),
  resumeSupport: z.object({
    rpcAvailable: z.boolean(),
    requiresSameMachine: z.boolean(),
    requiresHappyAgentAuth: z.boolean(),
    happyAgentAuthenticated: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
})

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>

export const ClaudeAuthStateSchema = z.object({
  probeVersion: z.number(),
  daemonPid: z.number(),
  status: z.union([z.enum(['ok', 'not-logged-in', 'unknown', 'error', 'claude-missing']), z.string()]),
  authMethod: z.string().optional(),
  subscriptionType: z.string().optional(),
  diagnosis: z.string().optional(),
  detail: z.string().optional(),
  repairable: z.string().optional(),
  context: z.object({
    platform: z.string(),
    lineage: z.string(),
    credentialStore: z.string(),
  }),
  checkedAt: z.number(),
})

export const CliUpdateStateSchema = z.object({
  currentVersion: z.string(),
  recommendedVersion: z.string().nullable(),
  minimumVersion: z.string().nullable(),
  status: z.enum(['current', 'available', 'required']),
  /** B-351/B-503: the version this machine may install by itself, as decided
   *  by the relay (exact pin or the promoted `latest`); null means no
   *  unattended install. */
  autoUpdateVersion: z.string().nullable().optional(),
  retrySupported: z.boolean().optional(),
  manualUpdateSupported: z.boolean().optional(),
  checkedAt: z.number(),
  /**
   * B-321: a new bundle is on disk but refused to run, so the daemon is still
   * serving the old code. Present only while that is true. Optional and additive:
   * old web builds ignore it, old daemons never send it (iron rule 4).
   */
  handoverHold: z.object({ reason: z.string(), at: z.number() }).nullable().optional(),
  /** B-327: the last thing the machine's auto-update did, or why it did nothing. */
  autoUpdate: z.object({
    source: z.string().optional(),
    state: z.union([z.enum(['installing', 'installed', 'failed', 'skipped']), z.string()]),
    version: z.string().nullable(),
    detail: z.string().optional(),
    at: z.number(),
  }).nullable().optional(),
  /** B-718: the machine-level `cliAutoUpdate` setting (absent = not read yet / old daemon). */
  autoUpdateEnabled: z.boolean().optional(),
  /** B-718: the last install this machine completed, carried across its handover. */
  lastInstall: z.object({ from: z.string(), to: z.string(), at: z.number(), source: z.string() }).nullable().optional(),
})

export type CliUpdateState = z.infer<typeof CliUpdateStateSchema>

/**
 * One web terminal in the machine's pushed terminal list (same item shape the
 * `list-terminals` RPC returns, so old polling clients and the push describe
 * the same thing).
 */
export const WebTerminalListItemSchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  /** New daemons always send an array (including []); absence identifies an
   * old daemon that cannot persist terminal tags. */
  tags: z.array(z.string()).optional(),
  /** B-868: Very Happy project id; new daemons send null for none. */
  projectId: z.string().nullable().optional(),
  cwd: z.string().optional(),
  createdAt: z.number().optional(),
  activityAt: z.number().optional(),
  agentState: z.enum(['working', 'needs_input', 'idle', 'shell']).optional(),
  agentKind: z.string().optional(),
  agentObservedAt: z.number().optional(),
  /** B-105: mirror session of the claude running inside the terminal. */
  mirrorSessionId: z.string().optional(),
  /** B-150: auto-restored after a restart (ms epoch) — the directory and the
   *  conversation carried over, the processes did not. Cleared once opened. */
  restoredAt: z.number().optional(),
  /** B-265: @vh_title_manual is set (user renamed it). */
  manual: z.boolean().optional(),
  /** B-273: opened attached to the user's tmux session of this name. */
  attachTmux: z.string().optional(),
  /** B-486: direct-pty shell (no tmux) — not restorable after a daemon restart. */
  direct: z.boolean().optional(),
})

/**
 * One recently CLOSED terminal (B-084) — see terminal/closedTerminals.ts for
 * the list rules (newest first, dedupe by id, capped at 20). Shipped inside
 * daemonState.closedTerminals so the web's archive view can show ended
 * terminals and offer "new terminal in the same directory" (cwd).
 */
export const ClosedTerminalRecordSchema = z.object({
  id: z.string(),
  title: z.string().optional(),
  cwd: z.string().optional(),
  /** B-105: shadow mirror session — structured history of the claude that ran
   *  inside the terminal, still reachable after the terminal is gone. */
  mirrorSessionId: z.string().optional(),
  /** B-149: claude conversation id, for one-click resume of a dead terminal. */
  claudeSessionId: z.string().optional(),
  /** B-149: 'daemon-gap' = died while no daemon was watching (restart/reboot);
   *  absent means an ordinary observed close. */
  reason: z.enum(['closed', 'daemon-gap']).optional(),
  /** B-265: tags + manual-rename flag at close time (restored verbatim). */
  tags: z.array(z.string()).optional(),
  manual: z.boolean().optional(),
  /** B-273: attached user tmux session name — restore re-attaches. */
  attachTmux: z.string().optional(),
  /** B-868: project at close time — restore keeps it. */
  projectId: z.string().optional(),
  closedAt: z.number(),
})

/**
 * B-555: subscription rate-limit windows last observed on this machine (spec
 * 2026-10-rate-limit-windows). Written by the daemon from wrapper reports;
 * readers parse loosely (web `sync/rateLimits.ts`), so every field beyond
 * these is ignored and a malformed entry is dropped, never thrown on.
 */
export const RateLimitsStateSchema = z.object({
  v: z.literal(1),
  updatedAt: z.number(),
  providers: z.record(z.string(), z.object({
    observedAt: z.number(),
    status: z.string().optional(),
    windows: z.array(z.object({
      kind: z.string(),
      usedPercent: z.number(),
      resetsAt: z.number().nullable(),
      windowMinutes: z.number().optional(),
      observedAt: z.number(),
    })),
  })),
})

/**
 * Daemon state - dynamic runtime information (frequently updated)
 */
export const DaemonStateSchema = z.object({
  agentVersions: AgentVersionsSchema.optional(),
  agentVersionEpoch: z.number().optional(),
  /**
   * B-978: the machine's pi model table, readable without a session. Optional:
   * old daemons never write it, old Webs ignore it, the server stores
   * daemonState as an opaque blob. `source` is `cli` (`pi --list-models`) or
   * `models-json` (fallback without pi's built-in providers); an unknown value
   * reads as `cli` on the Web.
   */
  piModels: z.object({
    checkedAt: z.number(),
    daemonPid: z.number(),
    source: z.string().optional(),
    models: z.array(z.object({ code: z.string(), value: z.string(), thinking: z.boolean() })),
  }).optional(),
  status: z.union([
    z.enum(['running', 'shutting-down']),
    z.string() // Forward compatibility
  ]),
  pid: z.number().optional(),
  httpPort: z.number().optional(),
  startedAt: z.number().optional(),
  shutdownRequestedAt: z.number().optional(),
  shutdownSource:
    z.union([
      z.enum(['mobile-app', 'cli', 'os-signal', 'unknown']),
      z.string() // Forward compatibility
    ]).optional(),
  /**
   * Push channel for this machine's web-terminal list (see
   * terminal/webTerminal.ts list tracking). The daemon rewrites this field
   * whenever the tracked list signature changes; the server persists it with
   * the rest of daemonState and broadcasts `update-machine`, so every web
   * client gets the terminal list/titles/agent states pushed instead of
   * polling `list-terminals` — and an OFFLINE machine's last list stays
   * readable from the server's persisted copy.
   *
   * Trust rule for consumers: the snapshot is only authoritative when
   * `updatedAt >= startedAt` — i.e. it was written by the CURRENT daemon run.
   * A downgraded daemon spreads the stale field forward (`{...state}`) but
   * bumps `startedAt` on connect without restamping `updatedAt`, which is
   * exactly what makes clients fall back to polling. Old clients ignore the
   * field entirely.
   */
  webTerminals: z.object({
    updatedAt: z.number(),
    terminals: z.array(WebTerminalListItemSchema),
  }).optional(),
  /**
   * Recently closed terminals (B-084), newest first, capped at 20 — written
   * alongside webTerminals in the same daemonState pushes (every close also
   * changes the live list, so the two always travel together). Old clients
   * ignore the field; old daemons never write it (web renders nothing).
   */
  closedTerminals: z.array(ClosedTerminalRecordSchema).optional(),
  /**
   * B-265 capability flag: this daemon answers `restore-terminal`. Same trust
   * rule as webTerminals — only `detectedAt >= startedAt` counts, because a
   * downgraded daemon spreads the stale field forward on connect.
   */
  terminalRestore: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-916c capability flag: this daemon's main agent (assistant variant) runs
   * with the outbound gates, the risk decision cards and the managed skill
   * (specs/2026-11-main-agent.md). The web offers the main agent only on a
   * machine that sets it (same `detectedAt >= startedAt` trust rule).
   */
  mainAgentGates: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-922 capability flag: the main agent runs the configurable safety setting
   * (`vh.main-agent-config.v1.safety`: presets, ask cards, gate 2 policy). The
   * web shows the safety settings only for a machine that sets it.
   */
  mainAgentSafety: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-924 capability flag: this daemon runs the main agent's default automations
   * (`target: 'main-agent'`, `very-happy main-agent precheck` with its own CLI).
   * The web offers the default automations only for a machine that sets it.
   */
  mainAgentAutomations: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /** B-877b capability flag: this daemon answers `team-exit-session` (same trust rule). */
  teamExit: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-273 capability flag: this daemon answers `list-tmux-sessions` and
   * honours `open-terminal.attachTmux`. Same trust rule (`detectedAt >=
   * startedAt`). Stamped unconditionally — on a machine without tmux the
   * RPC just answers an empty list.
   */
  tmuxSessions: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
    /** B-282: `kill-terminal` honours `alsoAttached`. */
    killAttached: z.boolean().optional(),
  }).optional(),
  /**
   * B-290 capability flag: this daemon answers `claude-list-history` (import a
   * Claude Code conversation that was never started through very-happy).
   * Same trust rule (`detectedAt >= startedAt`).
   */
  claudeHistory: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-464 capability flag: this daemon answers `codex-list-history` /
   * `codex-import-session` (import a Codex CLI / desktop thread that was never
   * started through very-happy). Same trust rule (`detectedAt >= startedAt`).
   */
  codexHistory: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-549 capability flag: this daemon answers `history-search` (full-text
   * search over the machine's Claude Code / Codex history, indexed locally).
   * Same trust rule (`detectedAt >= startedAt`); old webs ignore it.
   */
  historySearch: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-868 capability flag: this daemon answers `set-terminal-project`, honours
   * `open-terminal.projectId` and pushes `projectId` on every terminal. Same
   * trust rule (`detectedAt >= startedAt`); old webs ignore it.
   */
  terminalProjects: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-878 capability flag: `open-terminal` honours `viewOnly` (attach without
   * ever resizing the pane). The server's share broker only lets a view-only
   * share viewer attach when this is set (same `detectedAt >= startedAt` rule).
   */
  terminalViewOnly: z.object({
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  /**
   * B-486: can web terminals on this machine be durable? `tmuxAvailable:
   * false` ⇒ every new terminal is a direct shell that dies with the daemon,
   * so the web tells the user to install tmux. Same trust rule
   * (`detectedAt >= startedAt`); old webs ignore it.
   */
  terminalHost: z.object({
    tmuxAvailable: z.boolean(),
    tmuxVersion: z.string().optional(),
    detectedAt: z.number(),
  }).optional(),
  /** Relay-owned CLI compatibility/update policy last checked by this daemon. */
  cliUpdate: CliUpdateStateSchema.optional(),
  /**
   * B-276: result of the daemon-context Claude auth preflight (spec
   * 2026-09-claude-auth-preflight). Trust rule for consumers:
   * `claudeAuth.daemonPid === daemonState.pid` — daemonState survives daemon
   * restarts (the server returns the existing row and connect spreads it
   * forward), so a downgraded daemon carries this field along unchanged.
   */
  claudeAuth: ClaudeAuthStateSchema.optional(),
  /** B-850a: this machine's accounts (no secrets). Trust: `agentProfiles.daemonPid === pid`. */
  agentProfiles: AgentProfilesStateSchema.optional(),
  /** B-555: see RateLimitsStateSchema. Old webs ignore it; old daemons carry it forward unchanged. */
  rateLimits: RateLimitsStateSchema.optional(),
  /**
   * B-587 capability + setting: this daemon answers `agent-hibernation-set`
   * and hibernates idle UI sessions after `idleMs` (0 = off). Same trust rule
   * as the other capability flags (`detectedAt >= startedAt`).
   */
  agentHibernation: z.object({
    idleMs: z.number(),
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).passthrough().optional(),
  /**
   * B-852: automatic restart of wrappers a CLI upgrade left on old code —
   * capability, machine switch and per-session status (spec
   * 2026-10-auto-restart-stale-wrappers §4).
   */
  autoRestart: z.object({
    enabled: z.boolean(),
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
    sessions: z.record(z.string(), z.object({
      state: z.string(),
      reason: z.string().optional(),
      since: z.number(),
      target: z.string(),
      offline: z.boolean().optional(),
      retryAt: z.number().optional(),
    })),
  }).passthrough().optional(),
  /**
   * B-894:「自动更新 agent」 — capability (`rpcAvailable` + `detectedAt`),
   * machine switch (default off) and the last automatic install per harness.
   */
  agentAutoUpdate: z.object({
    enabled: z.boolean(),
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
    status: z.record(z.string(), z.object({
      harness: z.string(),
      target: z.string(),
      state: z.string(),
      detail: z.string().optional(),
      attempts: z.number(),
      at: z.number(),
    })),
  }).passthrough().optional(),
  /**
   * B-1092:「CLI 自动更新」 — capability (`rpcAvailable` + `detectedAt`) and
   * machine switch (`cliAutoUpdate !== 'off'`).
   */
  cliAutoUpdate: z.object({
    enabled: z.boolean(),
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).passthrough().optional(),
  /**
   * B-510: web panels declared in this machine's local settings.json
   * (`webPanels`), normalized by webPanels/webPanels.ts. Read-only mirror —
   * nothing on the web/server side can write the local declaration.
   */
  /**
   * B-974c capability flag: this daemon serves `/plugin/v1` at feature level
   * `pluginApi` and answers the `plugin-*` machine RPCs (same trust rule).
   */
  plugins: z.object({
    pluginApi: z.number(),
    rpcAvailable: z.boolean(),
    detectedAt: z.number(),
  }).optional(),
  webPanels: z.object({
    panels: z.array(z.object({
      id: z.string(),
      title: z.string(),
      url: z.string(),
      embed: z.boolean(),
    })),
    updatedAt: z.number(),
  }).optional(),
})

export type DaemonState = z.infer<typeof DaemonStateSchema>
export type ClaudeAuthState = import('@/daemon/claudeAuth/claudeAuthProbe').ClaudeAuthState

export type Machine = {
  id: string,
  encryptionKey: Uint8Array;
  encryptionVariant: 'legacy' | 'dataKey';
  metadata: MachineMetadata,
  metadataVersion: number,
  daemonState: DaemonState | null,
  daemonStateVersion: number,
}

/**
 * Message metadata schema
 */
export const MessageMetaSchema = z.object({
  sentFrom: z.string().optional(), // Source identifier
  acpMode: z.string().nullable().optional(),
  permissionMode: z.enum(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'auto', 'dontAsk', 'read-only', 'safe-yolo', 'yolo']).optional(), // Permission mode for this message
  model: z.string().nullable().optional(), // Model name for this message (null = reset)
  fallbackModel: z.string().nullable().optional(), // Fallback model for this message (null = reset)
  customSystemPrompt: z.string().nullable().optional(), // Custom system prompt for this message (null = reset)
  appendSystemPrompt: z.string().nullable().optional(), // Append to system prompt for this message (null = reset)
  allowedTools: z.array(z.string()).nullable().optional(), // Allowed tools for this message (null = reset)
  disallowedTools: z.array(z.string()).nullable().optional(), // Disallowed tools for this message (null = reset)
  /**
   * Thinking depth for this message (null = reset to the machine default).
   * Deliberately a plain string, not an enum: an unknown value must not make
   * zod reject the WHOLE message the way the `dontAsk` permission enum did
   * (AGENTS 铁律 14). runClaude validates it against its own allow-list and
   * ignores anything else. Absent here until 0.2.105, which is why every
   * released CLI silently dropped the web's effort selection.
   */
  effort: z.string().nullable().optional(),
  /**
   * B-849b: the picker choice behind `model` / `effort` ('latest' | 'default' |
   * model id; 'default' | level). Plain strings (AGENTS #14); the wrapper
   * whitelists them and records them as the session's intent.
   */
  modelIntent: z.string().optional(),
  effortIntent: z.string().optional(),
  /** B-977: Codex 「上下文」 ('standard' | 'extended'); plain string (AGENTS #14), whitelisted by runCodex. */
  codexContext: z.string().optional(),
  /** B-1016: Codex service tier ('default' | 'fast' | 'flex'); plain string (AGENTS #14). */
  serviceTier: z.string().nullable().optional(),
  /** B-1016: Codex collaboration mode ('default' | 'plan'); plain string (AGENTS #14). */
  codexCollaborationMode: z.string().nullable().optional(),
  /** B-1015: Claude MCP profile ('full' | 'minimal' | 'none'); plain string (AGENTS #14). */
  mcpProfile: z.string().nullable().optional(),
  /** B-1015/B-1016: Extra workspace directories (--add-dir). */
  additionalDirectories: z.array(z.string()).nullable().optional(),
  /** Omitted/queue waits for the current turn; steer targets the live turn. */
  delivery: z.enum(['queue', 'steer']).optional()
})

export type MessageMeta = z.infer<typeof MessageMetaSchema>

/**
 * API response types
 */
export const CreateSessionResponseSchema = z.object({
  session: z.object({
    id: z.string(),
    tag: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    metadata: z.string(),
    metadataVersion: z.number(),
    agentState: z.string().nullable(),
    agentStateVersion: z.number()
  })
})

export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>

export const UserMessageSchema = z.object({
  role: z.literal('user'),
  content: z.object({
    type: z.literal('text'),
    text: z.string()
  }),
  localKey: z.string().optional(), // Mobile messages include this
  meta: MessageMetaSchema.optional()
})

export type UserMessage = z.infer<typeof UserMessageSchema>

/**
 * File event message — sent by the app as a session envelope before the text message.
 * Contains a ref pointing to the encrypted blob on the server.
 */
export const FileEventMessageSchema = z.object({
  role: z.literal('session'),
  content: z.object({
    type: z.literal('session'),
    data: z.object({
      id: z.string(),
      time: z.number(),
      role: z.literal('user'),
      ev: z.object({
        t: z.literal('file'),
        ref: z.string(),
        name: z.string(),
        size: z.number(),
        mimeType: z.string().optional(),
        image: z.object({
          width: z.number(),
          height: z.number(),
          // Optional — native iOS picker has no Canvas to compute thumbhash.
          // App-side schema relaxed this in the same commit; keeping CLI in
          // sync so the file event isn't silently rejected by Zod and the
          // attachment never reaches Claude.
          thumbhash: z.string().optional(),
        }).optional(),
      }),
    }),
  }),
})

export type FileEventMessage = z.infer<typeof FileEventMessageSchema>

export const AgentMessageSchema = z.object({
  role: z.literal('agent'),
  content: z.object({
    type: z.literal('output'),
    data: z.any()
  }),
  meta: MessageMetaSchema.optional()
})

export type AgentMessage = z.infer<typeof AgentMessageSchema>

export const MessageContentSchema = z.union([UserMessageSchema, AgentMessageSchema])

export type MessageContent = z.infer<typeof MessageContentSchema>

export type Metadata = {
  /** Durable Teams spawn correlation; never contains credentials. */
  teamOperationId?: string,
  /** B-874: the issue run this session executes (display only; the server's run table is authoritative). */
  issue?: { id: string; runId?: string; key?: string },
  /**
   * ACP session config option value (normalized for UI metadata consumers).
   */
  // `code` = protocol value ID, `value` = human label
  models?: Array<{ code: string; value: string; description?: string | null; resolvedModel?: string; reasoningEfforts?: string[]; defaultReasoningEffort?: string }>,
  currentModelCode?: string,
  /**
   * B-908: Claude — the context window Claude Code measures the running model
   * against (`get_context_usage` rawMaxTokens; 1_000_000 on a 1M window).
   * system/init drops the `[1m]` marker, so this is how the web knows 1M runs.
   */
  currentContextWindow?: number,
  /** Resolved SDK model when no per-message model override was supplied. */
  defaultModelCode?: string,
  /**
   * B-844: model the machine's own agent config pins (Codex config.toml /
   * profile via `config/read`, Gemini settings). null = nothing pinned;
   * absent = this wrapper cannot tell. "Follow latest" never overrides it.
   */
  configuredModel?: string | null,
  /**
   * B-971b: Codex — the model this machine's config.toml pins via
   * `config/read` (null = none), even when an account's model is what
   * `configuredModel` reports. Absent = unknown / older wrapper.
   */
  machineConfigModel?: string | null,
  /**
   * B-971b: Codex — why `config/read` failed: a category and one line of
   * Codex's reason (no file content). Absent = it worked or is unknown.
   */
  configReadError?: { kind: 'legacyProfile' | 'invalidConfig' | 'failed'; reason: string },
  /**
   * B-844c: the explicit model this wrapper keeps applying to turns that carry
   * no `model` (sticky per-session override, e.g. an earlier pick). null =
   * none, turns run the machine default; absent = this wrapper cannot tell.
   * The web sends `model: null` to clear it when its picker follows the
   * machine config.
   */
  stickyModel?: string | null,
  /** B-883b: this machine's account/provider refused 1M context (the wrapper's verdict, see claudeLongContext.ts). */
  longContextUnsupported?: { reason: string, at: number } | null,
  /**
   * B-849b: this session's model / thinking choice, recorded by the wrapper
   * (sole writer) from message meta and the `session-run-intent` RPC; every
   * device reads it. 'latest' | 'default' | model id; 'default' | level.
   * null = nothing chosen yet; absent = older wrapper. See happy-wire runIntent.ts.
   */
  modelIntent?: string | null,
  /**
   * B-850a: the account this wrapper actually runs on (agentProfiles.ts).
   * null = machine login; absent = wrapper without `agent-profile-v1`.
   */
  agentProfile?: SessionAgentProfile | null,
  /**
   * C-143: whether this session's model requests are tagged for feedback —
   * 'tagged' | 'untagged:<reason>' (modelTagging/claudeTagging.ts). Absent = older wrapper.
   */
  modelTagging?: string | null,
  effortIntent?: string | null,
  /** B-977: Codex — the context mode this session runs ('standard' | 'extended'); absent = older wrapper. */
  codexContextMode?: string,
  /** B-977: Codex — per model, the window each mode runs (effective tokens); only models that can run larger. */
  codexContextWindows?: Record<string, { standard: number; extended: number }>,
  operatingModes?: Array<{ code: string; value: string; description?: string | null }>,
  currentOperatingModeCode?: string,
  thoughtLevels?: Array<{ code: string; value: string; description?: string | null }>,
  currentThoughtLevelCode?: string,
  path: string,
  host: string,
  version?: string,
  /** Actual executable and handshake data only, never command arguments or environment. */
  agentRuntime?: { transport: string; executable?: string; version?: string; profile?: string; bridge?: string; baselineModel?: string; baselineEffort?: string },
  name?: string,
  os?: string,
  summary?: {
    text: string,
    updatedAt: number,
    /** B-1022: 'user' = renamed by hand on Web; agent / auto titles must not overwrite it (api/titleLock.ts). */
    source?: string
  },
  machineId?: string,
  claudeSessionId?: string, // Claude Code session ID
  /**
   * Terminal mirror (B-105): the vh web terminal this shadow session mirrors
   * (flavor === 'terminal-mirror'). Lets the web link mirror ↔ terminal both
   * ways. Absent on every other session; old clients ignore it.
   */
  terminalId?: string,
  codexThreadId?: string, // Codex app-server thread ID
  /** B-901: consecutive app-server deaths while loading `threadId` (codexCrashLoop.ts). Old clients ignore it. */
  codexResumeCrash?: { threadId: string, count: number, at: number, signal?: string | null, code?: number | null },
  piSessionId?: string, // B-633: pi session id (pi-acp `session/load` reopens it)
  dshSessionId?: string, // B-952: DeepSeek Harness session id (`session/resume` reopens it, no replay)
  agySessionId?: string, // Antigravity CLI session id (ACP `session/load` or `session/resume`)
  geminiSessionId?: string, // Gemini CLI session id (ACP `session/load`)
  tools?: string[],
  slashCommands?: string[],
  mcpServers?: Array<{ name: string; status: string }>,
  skills?: string[],
  /** Attachment content blocks this daemon can forward to the active SDK. */
  attachmentKinds?: string[],
  /** Pending user messages can be canceled by stable transport id. */
  queueCancellation?: boolean,
  /** Explicit feature negotiation; old CLIs omit this field. */
  capabilities?: string[],
  /** B-586: session started inside a linked git worktree (snapshot at start). Old clients ignore it. */
  worktree?: { branch: string | null; root: string } | null,
  homeDir: string,
  happyHomeDir: string,
  happyLibDir: string,
  happyToolsDir: string,
  startedFromDaemon?: boolean,
  hostPid?: number,
  startedBy?: 'daemon' | 'terminal',
  // Lifecycle state management
  lifecycleState?: 'running' | 'archiveRequested' | 'archived' | string,
  lifecycleStateSince?: number,
  archivedBy?: string,
  archiveReason?: string,
  /**
   * B-587: written by a wrapper that exited by idle hibernation (offline, not
   * archived); cleared by the next wrapper on reconnect. `seq` = its message
   * cursor — records above it are replayed on wake. Old clients ignore it.
   */
  hibernation?: { at: number; seq: number; idleMs: number; v: 1 },
  /**
   * B-679: written by a wrapper that went OFFLINE (SIGTERM / SIGINT: `sessions
   * stop`, daemon stop / upgrade, shutdown); cleared by the next wrapper on
   * reconnect. `seq` = its message cursor — user input stored above it (sent
   * to the offline session) was never routed and is replayed on resume. Old
   * clients ignore it.
   * B-940b: `redeliver` — messages at/below `seq` the wrapper had received
   * but not yet handed to the agent when it exited (queued, parked, or a
   * session message held behind Claude Code's own turn); the next wrapper
   * routes exactly these again. Old clients ignore it (and lose them, as before).
   */
  exitCursor?: { at: number; seq: number; v: 1; redeliver?: Array<{ seq: number; localId: string }> },
  /** B-587: user opted this session out of idle hibernation (web ⋯ menu). */
  keepAwake?: boolean,
  /** B-1092: user locked this session against automatic updates, hibernation, and auto-archiving. */
  noAutoUpdateOrArchive?: boolean,
  flavor?: string
  sandbox?: SandboxConfig | null
  dangerouslySkipPermissions?: boolean | null
  /**
   * Effective permission mode the running Claude process enforces right now
   * (SDK vocabulary: default | acceptEdits | bypassPermissions | plan). The
   * CLI is the single source of truth: it writes this at start, on every
   * message/RPC/plan-approval change. Web displays it verbatim; old clients
   * ignore it and old CLIs never write it (capability claude-live-permission-v2).
   */
  permissionMode?: string
  /** Lineage for sessions created via the fork / duplicate flow. */
  parentSessionId?: string
  forkedFromMessageId?: string
  /**
   * B-531: written by a fork's wrapper once the server accepted every replayed
   * history message (capability fork-backfill-ack-v1). `very-happy spawn
   * --fork --prompt` waits for it before sending, so the prompt cannot get a
   * seq inside the replay. Absent on non-fork sessions and old wrappers.
   */
  forkBackfill?: { done: true; count: number; failed?: boolean; completedAt: number } | { done: false; total: number; sent: number }
  /**
   * B-544: the newest in-place rewind (conversation-rewind with a requestId).
   * `pending` until the web's transcript-drop tombstone with the same
   * requestId confirms it; otherwise the wrapper switches back to
   * `sourceClaudeSessionId` (`reverted`). The web reads `requestId` when the
   * RPC ack was lost. Plain strings throughout; old web/CLI ignore it.
   */
  rewind?: {
    requestId: string
    action: string
    sourceClaudeSessionId: string
    claudeSessionId: string | null
    at: number
    state: string
    /** B-961 (Codex, state `applied`): the rewound prompt, for the web's own reconcile. */
    sourceId?: string
    codexItemId?: string
  } | null
  /**
   * B-961: web prompts that are not the first of their Codex turn (batched
   * behind another, steered in) — the web offers no edit / delete on them.
   * Written by codex-rewind-v1 wrappers only; old web ignores it.
   */
  codexTurnFollowers?: string[]
  /**
   * B-290: the Claude conversation this session was imported from (the
   * on-disk transcript written by claude CLI / desktop / claude.ai that was
   * copied by `claude-fork-session`). The import picker labels the original
   * "imported before" (B-600: it no longer hides it — a failed import's shell
   * must not lock the original out). Absent on every other session.
   */
  importedFromClaudeSessionId?: string
  /**
   * B-464: the Codex thread this session was imported from (the rollout
   * written by the codex TUI / `codex exec` / Codex desktop that the wrapper
   * forked at start). `codexThreadId` is the fork. The import picker labels
   * the original "imported before" (B-600: no longer hidden — stamped at birth,
   * so a failed fork carries it too). Absent on every other session.
   */
  importedFromCodexThreadId?: string
  /**
   * B-051: session variant. 'assistant' marks the machine's meta-agent
   * (dispatcher / voice assistant) session — fixed cwd ~/.happy/assistant,
   * singleton tag, assistant MCP tool surface. Absent on normal sessions;
   * old clients ignore the field (plain TS metadata, no zod).
   */
  variant?: 'assistant' | string
  mainAgentEngine?: 'codex' | 'claude' | 'agy' | 'dsh'
  /**
   * User-visible session tags (web renders them as chips; `#tag` search).
   * Optional only — never write an empty array. B-091: sessions dispatched BY
   * the assistant (HAPPY_SPAWNED_BY=assistant) are born with ['assistant'] so
   * they're recognizable in every list; old web clients just render one more
   * chip (harmless).
   */
  tags?: string[]
  /**
   * Task Board V2: latest LLM analysis of this session (boardAnalyzer).
   * Rides the normal metadata sync to every device; absent until the
   * daemon-local `boardLlm` opt-in produces a first verdict.
   */
  board?: {
    /** board task (KV vh.board-tasks.v1) this session was classified under */
    taskId?: string,
    attention?: 'none' | 'review' | 'blocked',
    /** one-line Chinese progress note */
    progress?: string,
    /** B-556: optional phase from report_progress (self-report only) */
    phase?: string,
    analyzedAt: number,
  }
};

export type AgentState = {
  contextUsage?: import('@slopus/happy-wire').ContextUsage | null
  controlledByUser?: boolean | null | undefined
  /** B-507: background tasks still in flight, renewed every 60s while non-empty
   *  (`update/backgroundTaskActivity.ts`). Readers expire it by `updatedAt`. */
  backgroundTasks?: { updatedAt: number; tasks: import('@/claude/backgroundTasks').BackgroundTaskInfo[] } | null
  /** B-913: the last turn ended on a model / upstream API error; cleared when the next turn starts or succeeds. */
  turnFailure?: import('@slopus/happy-wire').TurnFailure | null
  /** B-953: the Codex thread's goal (`/goal`); null once cleared. */
  codexGoal?: import('@slopus/happy-wire').CodexGoal | null
  /** B-963: context occupancy of the Codex thread and its sub-agent threads. */
  codexContextUsage?: import('@slopus/happy-wire').CodexContextUsage | null
  /** B-970: context occupancy of the dsh session (its ACP `usage_update`). */
  dshContextUsage?: import('@slopus/happy-wire').DshContextUsage | null
  requests?: {
    [id: string]: {
      tool: string,
      arguments: any,
      createdAt: number,
      kind?: 'tool' | 'elicitation' | 'user_dialog',
      permissionSuggestions?: import('@anthropic-ai/claude-agent-sdk').PermissionUpdate[]
    }
  }
  completedRequests?: {
    [id: string]: {
      tool: string,
      arguments: any,
      createdAt: number,
      completedAt: number,
      status: 'canceled' | 'denied' | 'approved',
      reason?: string,
      mode?: PermissionMode,
      decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
      allowedTools?: string[]
    }
  }
}
