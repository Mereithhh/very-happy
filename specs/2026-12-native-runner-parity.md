# Native Runner Parity (Claude Code SDK, Codex App-Server, Pi RPC, Worktree & Orchestrator)

- **Status**: Shipped (CLI 0.2.240)
- **Backlog**: B-1015 (Claude SDK & multi-model accounts), B-1016 (Codex app-server parity), B-1017 (Native `pi --mode rpc` runner), B-1018 (Worktree dynamic awareness, Teams delegate options & Web native controls)
- **Date**: 2026-12-03

## 1. Goal & Zero-Regression Invariants

Bring Very Happy's managed Claude Code, Codex, and pi sessions as close as possible to native CLI parity — specifically covering **orchestrator / multi-agent**, **multi-model pairing**, **sub-agent observability & control**, **worktree**, and **native protocol features** — without breaking any existing production workflow (super-agent, Agent Teams, automations, single-model API gateways, or older CLI/Web peers).

### Non-negotiable invariants
1. **Wire bidirectional compatibility (AGENTS #4, #14)**: All new `MessageMeta` / `Metadata` / `AgentState` / `AccountRecord` / `TeamDelegate` fields are optional; new mode values accept `z.string().nullable().optional()` where appropriate so old Web/CLI/Server ignore unknown fields safely.
2. **Synced settings (AGENTS #1)**: No Zod `.default()` on synced settings fields.
3. **Existing single-model API gateways preserved (B-794/B-850a)**: A `claude-api` account without `modelSlots` or `unpinModels` retains exact single-model slot pinning so custom single-model endpoints (e.g., Kimi/DeepSeek) never receive unknown Haiku IDs.
4. **Existing Happy MCP workflows preserved by default**: Normal sessions keep full MCP tool surface by default (`mcpProfile: 'full'`); users can opt into `'minimal'` or `'none'` (native clean mode) per session/CLI flag/env without breaking automations, teams, projects, issues, or wrapup.
5. **Safe fallback for pi & Claude executable**:
   - Native `pi --mode rpc` is default when `pi` binary is available; `HAPPY_PI_BACKEND=acp` (or fallback when `--mode rpc` is unavailable) keeps `pi-acp` working.
   - Claude SDK continues using its bundled binary by default unless `HAPPY_CLAUDE_EXECUTABLE` (`system` or explicit path) is configured (zero surprise drift on machines with stale/broken global `claude`), while exposing full SDK options and keeping `check-sdk-pin` aligned.

## 2. Confirmed Current-Code Facts

- **Claude (`packages/happy-cli/src/claude/`, `src/agentProfiles/claudeAccountEnv.ts`)**:
  - `sdk/query.ts:33-74` omits `pathToClaudeCodeExecutable`, `agents`, `agent`, `plugins`, `sandbox`, `betas`, `thinking`, `maxThinkingTokens`, `maxBudgetUsd`, `agentProgressSummaries`, and external `extraArgs` merge.
  - `claudeAccountEnv.ts:113-128` pins all 6 model slots (`ANTHROPIC_MODEL`, `OPUS`, `SONNET`, `HAIKU`, `SMALL_FAST`, `SUBAGENT`) to one model and forces `CLAUDE_CODE_NO_MODEL_FALLBACK='1'`.
  - `claude/utils/getToolDescriptor.ts:1-12` + `permissionHandler.ts:377` auto-allow any tool not in `{Edit,MultiEdit,Write,NotebookEdit,Bash}` during `plan` mode (allowing `Agent`, `EnterWorktree`, `TeamCreate`, `mcp__*`).
  - `claude/utils/permissionMode.ts:101-109` forces `bypassPermissions` when `sandboxEnabled`, even though `claudeRemote.ts` never wraps an OS sandbox or passes SDK `sandbox`.
  - `claudeRemote.ts:857` drops all `stream_event` frames with `parent_tool_use_id`; `OutgoingMessageQueue.ts:128` drops non-`task_*` `system` frames.
  - `claudeCheckSession.ts:7` and `claudeRemote.ts:169` only probe `getProjectPath(opts.path)`, ignoring `transcriptPathHints` when Claude enters a native worktree.
- **Codex (`packages/happy-cli/src/codex/`, `src/agentProfiles/codexAccount.ts`)**:
  - `codexAppServerClient.ts:663-780` drops raw v2 streaming deltas (`item/*/delta`) and item types (`reasoning`, live `mcpToolCall`, `webSearch`, `plan`, `contextCompaction`).
  - `codexAppServerClient.ts:2062-2111` replies `{}` to `item/tool/requestUserInput`, `item/permissions/requestApproval`, and `item/tool/call`; downgrades MCP form elicitation to `{}`.
  - `codexAppServerClient.ts:2143` permanently locks `notificationProtocol = 'legacy'` upon receiving any `codex/event*`, disabling all v2 sub-agent routing.
  - `runCodex.ts:112,455,1441,1816` force `DEFAULT_CODEX_EFFORT = 'medium'` and `extended` context window over `~/.codex/config.toml`.
  - `codexAccount.ts:63-65,183-190` strip all `config.toml` provider `env_key`s (breaking cross-provider `[agents.*]` sub-agents) and assign `supportedReasoningEfforts: []` to custom models (causing `effortSupport.ts` to reject any explicit effort).
  - `codex/cliArgs.ts:1-44` drops `-c`, `--enable`, `--disable`, `--profile`, `-m/--model`, `--worktree`, `--add-dir`, `--search`, `--approve-for-me`.
- **pi (`packages/happy-cli/src/agent/acp/`, `src/teams/resources.ts`)**:
  - Runs `AcpBackend → pi-acp@0.0.33 → pi --mode rpc --no-themes`, losing extension commands (`includeExtensionCommands: false`), `input`/`editor`/`setStatus`/`setWidget`/`setTitle` UI requests, `max` thinking level, `get_available_thinking_levels`, per-turn token/cost `usage`, `fork`/`get_tree`, CLI flags (`--tools`, `-e`, `--models`, `--approve`), image steer, and idle hibernation.
  - Web `getPiPermissionModes` (`modelModeOptions.ts:394-406`) exposes only 2 modes while the permission gate already supports 4 (`default`, `acceptEdits`, `plan`, `bypassPermissions`).
- **Cross-cutting (`src/worktree/`, `src/teams/`, `packages/happy-web-v2/`)**:
  - `sessionWorktree.ts` takes a one-time startup snapshot; no dynamic updates on `EnterWorktree`/`ExitWorktree`.
  - `team_delegate` (`teams/tools.ts:128`, `daemon/teams/worker.ts:186`) lacks `effort`, `permissionMode`, `worktree` (`'new' | 'none'`), and `baseBranch`.
  - `suggestionCommandItems.ts:8-17` hard-blocks 32 native slash commands regardless of runner support.

## 3. Compatibility Matrix

| Change | Old Web + New CLI | New Web + Old CLI | Old Server + New CLI |
|---|---|---|---|
| Claude `auto`/`dontAsk` permission modes | Old Web treats unknown mode gracefully as string; CLI normalizes via whitelist | New Web gates `auto`/`dontAsk` on capability `claude-native-modes-v1` | Server opaque encrypted metadata/meta |
| Claude `mcpProfile` / `nativeArgs` / `additionalDirectories` | CLI defaults to `'full'`, no behavior change | Ignored by old CLI | Opaque |
| Claude `account.modelSlots` / `unpinModels` | Backward compatible with existing `accounts.json` | Optional fields | Local machine only |
| Codex v2 deltas, `requestUserInput`, child RPCs, `/review`, `plan`, `fast` | Existing `AskUserQuestion` & message types render on old Web | New Web gates child control / plan / fast on capabilities | Opaque |
| Native `pi --mode rpc` runner | Emits same `SessionEnvelope` + richer `metadata` (`pi-rpc-v1` capability); falls back to `pi-acp` if requested | New Web gates pi fork/4-mode/max-thinking on capabilities | Opaque |
| `team_delegate` optional fields (`effort`, `permissionMode`, `worktreeMode`, `baseBranch`) | Optional fields omitted by old callers → identical current defaults | Server validates optional fields when deployed first | Deploy Server/Web before CLI (standard order) |

## 4. Batch Design

### Batch 1 (`B-1015`): Claude Code SDK Parity, Multi-Model Accounts & Security Fixes
1. **Multi-model Account Slots (`src/agentProfiles/store.ts`, `claudeAccountEnv.ts`, `claude/messageMode.ts`)**:
   - Extend `AccountRecord` with optional `modelSlots?: { opus?, sonnet?, haiku?, smallFast?, subagent? }`, `unpinModels?: boolean`, `allowModelFallback?: boolean`, `preserveModelEnv?: boolean`.
   - When `modelSlots` or `unpinModels` is set on `claude-api`: populate only specified slot env vars (instead of pinning all 6 to one model), omit `CLAUDE_CODE_NO_MODEL_FALLBACK` unless `allowModelFallback === false`, and skip `pinnedModel` lock when `unpinModels` is true so per-message model & `fallbackModel` work.
   - When `preserveModelEnv` is set on `claude-subscription`: strip only credential/routing env keys (`ACCOUNT_CREDENTIAL_STRIPPED_ENV_KEYS`), preserving user's `ANTHROPIC_DEFAULT_*` and `CLAUDE_CODE_SUBAGENT_MODEL`.
   - Support CLI flags on `very-happy account add/edit` for `--unpin-models`, `--opus-model`, `--sonnet-model`, `--haiku-model`, `--subagent-model`, `--small-fast-model`, `--preserve-model-env`.
2. **Claude SDK Full Option Passthrough & Local Executable (`src/claude/sdk/types.ts`, `sdk/query.ts`, `claudeRemote.ts`, `claude/cliArgs.ts`)**:
   - Add `parseClaudeRemoteArgs` (pure function) extracting `--add-dir`, `--agent`, `--agents`, `--plugin-dir`, `--betas`, `--max-budget-usd`, `--fallback-model`, `--effort`, `--chrome`, `--worktree`, `--mcp-profile`, `--native-clean`, `--claude-executable` from `claudeArgs` instead of dropping them in Remote mode.
   - Wire `pathToClaudeCodeExecutable` (from option or `HAPPY_CLAUDE_EXECUTABLE`: `'system'` resolves `claude` on PATH with safe fallback to bundled SDK; explicit path validates existence), `agents`, `agent`, `plugins`, `sandbox`, `betas`, `thinking`, `maxThinkingTokens`, `maxBudgetUsd`, `agentProgressSummaries`, and merged `extraArgs` in `sdk/query.ts`.
3. **Claude Security & Permission Parity (`getToolDescriptor.ts`, `permissionHandler.ts`, `permissionMode.ts`, `happy-wire/src/messageMeta.ts`)**:
   - Tighten `getToolDescriptor`: add explicit `readOnly` set (`Read`, `Glob`, `Grep`, `LS`, `WebFetch`, `WebSearch`, `TodoRead`, `TodoWrite`, `NotebookRead`, `TaskOutput`, `ToolSearch`, `ListMcpResourcesTool`, `ReadMcpResourceTool`, `Skill`, `EnterPlanMode`) and require `descriptor.readOnly` in `plan` mode instead of `!descriptor.dangerous`.
   - Fix Remote fake sandbox: pass `sandbox: { enabled: true }` to SDK when `sandboxEnabled` instead of blindly forcing `bypassPermissions` without sandbox isolation; only apply `bypassPermissions` when sandbox is actually active (local wrapped or SDK sandbox enabled).
   - Support Claude native `'auto'` and `'dontAsk'` permission modes in `QueryOptions`, `permissionMode.ts`, and `happy-wire` (using string-compatible validation).
4. **Happy MCP Scoping & Clean Native Mode (`startHappyServer.ts`, `runClaude.ts`, `claudeRemote.ts`)**:
   - Add `mcpProfile?: 'full' | 'minimal' | 'none'` (env `HAPPY_MCP_PROFILE`, CLI `--mcp-profile`, default `'full'` for zero regression).
   - `'minimal'`: registers only core UI tools (`change_title`, `copy_to_clipboard`, `open_preview`, `report_progress`, `request_human`).
   - `'none'` (native clean mode): skips Happy MCP server injection and omits Happy's appended system prompt so Claude runs 100% identically to native CLI.
5. **Sub-agent Streaming & System Events (`claudeRemote.ts`, `claudeRemoteLauncher.ts`, `OutgoingMessageQueue.ts`)**:
   - Emit sub-agent `stream_event` deltas with `parentToolUseId` on a separate sub-agent stream channel (never interleaving into main draft).
   - Enable `agentProgressSummaries: true` by default in `sdk/query.ts` (configurable).
   - Forward `hook_started`/`hook_progress`/`hook_response`, `files_persisted`, and `compact_boundary` system frames as structured events instead of silently dropping them.

### Batch 2 (`B-1016`): Codex `app-server` Parity
1. **Protocol & Event Completeness (`codexAppServerClient.ts`, `codexAppServerTypes.ts`, `sessionProtocolMapper.ts`, `runCodex.ts`)**:
   - Do not permanently lock `notificationProtocol = 'legacy'` on `codex/event*` once v2 frames are active (prefer v2 per-turn / deduplicate by `turnId`/`itemId`).
   - Handle raw v2 streaming deltas (`item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta`, `item/fileChange/outputDelta`, `item/plan/delta`) via `StreamRelay` / event handler.
   - Handle missing v2 item types: `reasoning`, live `mcpToolCall`, `webSearch`, `plan`, `contextCompaction`.
   - Handle `item/tool/requestUserInput` (route to existing `AskUserQuestion` approval/answer channel and return structured answers), `item/permissions/requestApproval` (route through permission handler), and preserve real `content` values for MCP form elicitation.
2. **Multi-agent Child Thread Parity (`codexAppServerClient.ts`, `runCodex.ts`, `readChildThread.ts`, `sessionProtocolMapper.ts`)**:
   - Forward child `thread/status/changed`, `thread/closed`, and `error` events with `subagent` tagging so failed/closed sub-agents update cards immediately.
   - Preserve `threadId`/`conversationId` on approval requests so sub-agent approvals display which agent requested them.
   - Add `codex-child-interrupt` and `codex-child-send` RPCs for controlling running child threads; allow `readChildThread` to traverse descendant threads (not just depth 1).
   - Preserve `agentRole`, `agentNickname`, `reasoningEffort`, and `senderThreadId` in `collab_agent_item` mapping.
3. **Config Respect, Multi-provider Sub-agents & Native Modes (`codexAccount.ts`, `codexConfig.ts`, `effortSupport.ts`, `codexPermissionMode.ts`, `executionPolicy.ts`, `cliArgs.ts`, `codexClearCommand.ts`)**:
   - Respect `~/.codex/config.toml` `model_reasoning_effort` and `model_context_window` when user has not explicitly picked an override in Web.
   - For `accountModelsAsCatalog`, give unknown custom models default effort support (`low`/`medium`/`high` or passthrough) instead of `[]` so explicit effort isn't rejected.
   - Add `preserveOtherProviders?: boolean` (and only strip the conflicting active provider's env_key rather than unrelated `[model_providers.*]` keys used by `[agents.*]` sub-agents).
   - Add native Codex capabilities: `plan` collaboration mode, `guardian_approval` (`--approve-for-me`), `serviceTier` (`fast`), `/review` (`review/start`), `--add-dir` (`writableRoots` in `sandboxPolicy`), and CLI flag passthrough (`-c`, `--enable`, `--disable`, `--profile`, `-m/--model`, `--worktree`, `--add-dir`, `--search`).

### Batch 3 (`B-1017`): Native `pi --mode rpc` Runner
1. **Direct JSONL RPC Client (`packages/happy-cli/src/pi/PiRpcClient.ts`, `PiRpcBackend.ts`, `runPiRpc.ts`)**:
   - Spawn `pi --mode rpc --no-themes` directly with strict `\n`-only line framing (avoiding Node `readline` U+2028/U+2029 splitting bug).
   - Pass through native CLI flags (`--tools`, `--exclude-tools`, `-e/--extension`, `--models`, `--thinking`, `--approve`/`--no-approve`, `--skill`, `--prompt-template`, `--system-prompt`, `--append-system-prompt`).
   - Implement native RPC commands: `prompt` (with `images`), `steer` (with `images`), `follow_up` (with `images`), `abort`, `clear_queue`, `get_state`, `get_available_models`, `set_model`, `get_available_thinking_levels` (supporting `max`!), `set_thinking_level`, `get_commands` (including extension commands!), `compact`, `get_session_stats` (emitting real `token-count` / cost!), `fork`, `get_fork_messages`, `get_tree`, `switch_session`, `set_session_name`.
   - Handle all `extension_ui_request` methods natively: `select` & `confirm` & `input` & `editor` → interactive Web dialogs via permission/AskUserQuestion channel; `notify` / `setStatus` / `setWidget` / `setTitle` → session status/notice events.
   - Surface sub-agent execution progress cleanly and enable idle hibernation (`HIBERNATABLE_FLAVORS` includes `'pi'` when running native RPC) and `pi-fork` RPC.
   - Keep `pi-acp` fallback behind `HAPPY_PI_BACKEND=acp` (and automatic fallback if `pi` binary is missing but `pi-acp` exists).
   - Register `runPiRpc` in `src/lazyModules.ts` (AGENTS #2).

### Batch 4 (`B-1018`): Worktree Dynamic Awareness, Teams Flexibility, Web UI & Contract Drift Check
1. **Worktree Dynamic Awareness (`src/worktree/sessionWorktree.ts`, `src/claude/claudeCheckSession.ts`, `claudeRemote.ts`, `claudeRemoteLauncher.ts`, `worktree/service.ts`)**:
   - Detect Claude `EnterWorktree`/`ExitWorktree` tool results and `WorktreeCreate` hooks; refresh `metadata.worktree`, `metadata.path`, and `gitBranch` dynamically.
   - Update `claudeCheckSession` and rewind/resume path resolution to honor `transcriptPathHints` alongside `opts.path`.
   - Add `waitForSetup?: boolean` option in worktree creation so callers can wait for setup scripts before spawning the agent.
   - Add Web worktree merge/rebase RPC (`worktree-merge` / `worktree-rebase`) in `worktreeRpc.ts` and `GitActionsBar`.
2. **Teams `team_delegate` Flexibility (`packages/happy-wire/src/teams.ts`, `packages/happy-server`, `packages/happy-cli/src/teams/tools.ts`, `daemon/teams/worker.ts`)**:
   - Add optional `effort`, `permissionMode`, `worktreeMode: 'new' | 'none'`, and `baseBranch` to `team_delegate` (defaulting to current behavior when omitted).
   - When `worktreeMode === 'none'` (e.g. read-only review tasks), run directly in the target directory without creating a throwaway worktree.
3. **Web UI Native Exposure (`packages/happy-web-v2/`)**:
   - Expose 4 permission modes for pi (`default`, `acceptEdits`, `plan`, `bypassPermissions`), `auto`/`dontAsk` for Claude (capability-gated), `plan` and `fast` (`serviceTier`) for Codex (capability-gated), and `max` thinking level for pi.
   - Replace static 32-command `IGNORED_COMMANDS` suppression with runner-capability-aware filtering so valid native commands (`review`, `agents`, `add-dir`, `hooks`, `memory`, `cost`, `status`, etc.) appear when supported.
   - Expose `fallbackModel`, `mcpProfile`, and `additionalDirectories` in session/new-session advanced controls following `docs/design-language.md`.
4. **CI Protocol Drift Checker (`scripts/dev/check-runner-parity.mjs`)**:
   - Standalone verification script auditing wired Claude SDK options, Codex app-server methods/items, and pi RPC commands against current definitions.
