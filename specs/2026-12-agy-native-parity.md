# B-1030: Antigravity CLI (`agy`) Native Runner Parity & Agent Teams

> Date: 2026-12-08
> Owner request: Bring Very Happy's `agy` (`agy acp --process-per-session`) experience as close to native Antigravity App/CLI as possible so `agy` + personal Google subscription can serve as a daily-driver runner across single sessions, projects, automations, Agent Teams, and `super-agent`.
> Probed baseline: `agy` v1.5.23 / Antigravity ACP Server v1.5.25 on macOS (`oauth-personal` Google login).

## Empirical ACP Wire Facts (`agy acp --process-per-session` v1.5.25)

1. **`initialize`**:
   - `authMethods`: `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`.
   - `promptCapabilities`: `{ image: true, audio: false, embeddedContext: true }`.
   - `sessionCapabilities`: `{ resume, load, list, close, additionalDirectories, fork }`.
   - `mcpCapabilities`: `{ http: true }`; empirically verified BOTH stdio (`very-happy-mcp.mjs`) and HTTP `mcpServers` connect and invoke `tools/list`.
2. **`session/new`**:
   - `models`: full 20-model catalog under personal Google login (Gemini 4 Neon/Carbon/Hydrogen + Orchestrator Neon/Carbon/Argon + Claude Opus/Sonnet 5.5).
   - `configOptions`: `model`, `thought_level` (`low`/`medium`/`high`/`xhigh`), and `mode` (`default`/`accept-edits`/`auto`/`plan`).
   - `modes`: `default`, `accept-edits`, `auto`, `plan`; `session/set_mode` succeeds live on all 4 modes.
   - `available_commands_update`: exposes all 27 built-in + personal `~/.agents/skills/*` commands (`/plan`, `/goal`, `/swarm`, `/run-workflow`, `/browser`, `/boost`, `/teamwork`, etc.).
3. **Runtime `session/update` notifications**:
   - `session_info_update`: `{ title }` auto-generated per conversation.
   - `usage_update`: `{ used, size: 1048576 }` emitted on every step (same shape as `dsh`).
   - `tool_call` / `tool_call_update`: includes `name` (`update_steps`, `invoke_subagent`, `run_workflow`, `swarm`, `update_focus`, `read_file`, `edit_file`, `write_file`, `run_command`, `grep_search`, `search_web`, etc.), `kind`, `title`, and `rawInput`.

## Design

### 1. Capability Gate (AGENTS #14)
- Export `AGY_NATIVE_PARITY_CAPABILITY = 'agy-native-parity-v1'` in `@slopus/happy-wire`.
- `runAcp` advertises `[AGY_LIVE_PERMISSION_CAPABILITY, AGY_NATIVE_PARITY_CAPABILITY, AGENT_PROFILE_SESSION_CAPABILITY]` for `agy`.
- Older CLI `0.2.245` wrappers keep their 2-mode (`default`/`bypassPermissions`) UI and skip `dshContextUsage` reading.

### 2. Five-Mode Permissions & Live Switch Fix
- Previous bug: `agy acp` advertises native `modes`, making `permissionModeIsFileBacked()` return `false`; `set-permission-mode` RPC threw `agy does not support live permission mode changes`, and `yolo`/`bypassPermissions` could not be toggled live.
- New contract:
  - Canonical VH modes for `agy`: `'default' | 'plan' | 'acceptEdits' | 'auto' | 'bypassPermissions'`.
  - Mapping to `agy acp` native `mode`:
    - `default` → `default` (ask per settings)
    - `plan` → `plan`
    - `acceptEdits` (alias `accept-edits`) → `accept-edits`
    - `auto` → `auto` (Antigravity's native Auto + Sandbox evaluator)
    - `bypassPermissions` (alias `yolo`) → `default` in ACP + `GenericAcpPermissionHandler` auto-approves all asks (unrestricted auto-run, immediately approves pending asks with `AGY_AUTO_APPROVED_REASON`).
  - Both `set-permission-mode` RPC and per-message `permissionMode` call `applyAgyPermissionMode`, updating ACP mode, publishing `metadata.permissionMode`, and flushing pending asks on bypass.
  - Web `getAvailablePermissionModes` / `getHardcodedPermissionModes` shows all 5 modes when `AGY_NATIVE_PARITY_CAPABILITY` is present.

### 3. Context Usage Meter (1M Tokens) & Attachments
- `runAcp` mirrors `agy` `usage_update` into `agentState.dshContextUsage` (keyed by `agySessionId`).
- Web `sessionDshContext` accepts `flavor === 'agy'` behind `AGY_NATIVE_PARITY_CAPABILITY`, verifying `usage.sessionId === metadata.agySessionId`.
- `acpAttachmentKinds('agy', supportsImages)` returns `CLAUDE_ATTACHMENT_KINDS` when `supportsImages` is true (native ACP `image` blocks + staged file manifest).

### 4. Auto Title Sync (B-1022 Compatible)
- `AcpBackend` forwards `session_info_update` (`{ title }`) as an event.
- `runAcp` routes it through `session.applyAgentTitle(title)` so manual user-renamed titles (`summary.source === 'user'`) are never overwritten.

### 5. Native Tool, Checklist & Subagent Cards
- `deriveAcpToolArgs` captures `agyTool` (`update.name` or `Run <name>` fallback) and maps `acpKind` accurately when `agy` sends `kind: 'other'`.
- `AcpSessionManager` applies pure `agyToolPresentation` / `agySubagentLabel`:
  - `update_steps` → normalized `TodoWrite` (`{ todos: [{ content, status }] }`) so Web renders the native interactive checklist (`TodoView`).
  - `invoke_subagent` / `run_workflow` / `swarm` (`action === 'add'`) → emits `start` / `stop` subagent envelopes linked via `sessionSubagent` so `SubagentDock` and `SessionWorkspacePanel` track them natively.
  - `update_focus` → concise status title (`focus`) instead of `Running other`.
  - Core tools (`read_file`, `edit_file`, `write_file`, `run_command`, `grep_search`, `find_by_name`, `search_web`) → normalized to VH's native Read/Edit/Write/Bash/Grep/WebSearch renderers with preserved `rawInput`.

### 6. Agent Teams Support (`'agy'`)
- Extend `TeamAssistantSchema` (`@slopus/happy-wire`) to `z.enum(['claude', 'codex', 'pi-acp', 'agy'])`.
- Propagate `'agy'` through `happy-server` (`projects/rules.ts`), `happy-cli` (`teams/tools.ts`, `teams/migration.ts`, `daemon/teams/worker.ts`), and `happy-web-v2` (`teamHarnessModel.ts`, `TeamStartForm.tsx`, `TeamsScreen.tsx`).
- `happy` MCP already connects to `agy acp` via stdio `mcpServers`, giving team workers native `team_*` tools via `VH_TEAM_SCOPE_FILE`.

### 7. Compatibility & Out-of-Scope Boundaries
- Backward compatible: old Web ignores `AGY_NATIVE_PARITY_CAPABILITY`; old CLI (`0.2.245`) does not advertise it and stays on 2-mode UI.
- Physical boundaries that remain native-App-only: Antigravity's built-in webview browser pane (CLI `/browser` uses Chrome DevTools MCP) and HTML Auxiliary Pane (Generative UI / Swarm live board).
