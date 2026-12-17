/**
 * B-512: every module the CLI loads with a dynamic `import()`.
 *
 * The entry (./index.ts) is a small stub and most of the CLI is imported on
 * demand, so loading the entry alone no longer proves that the bundle's module
 * graph loads (broken npm install, missing chunk, external ESM named-import
 * mismatch — iron rule 2). `very-happy --version` (alias `--self-check`)
 * therefore imports everything listed here before answering; the handover
 * preflight of every daemon version, CI and release smoke run it.
 *
 * lazyModules.test.ts fails when an `import()` anywhere under src/ is missing
 * from this list — add new dynamic imports here in the same change.
 */
export const LAZY_MODULES: ReadonlyArray<readonly [name: string, load: () => Promise<unknown>]> = [
    ['playwright-core', () => import('playwright-core')],
    ['assistant/ready', () => import('@/assistant/ready')],
    ['agent/acp/branch', () => import('@/agent/acp/branch')],
    ['worktree/service', () => import('@/worktree/service')],
    ['claude/remoteArgs', () => import('@/claude/remoteArgs')],
    ['@anthropic-ai/claude-agent-sdk', () => import('@anthropic-ai/claude-agent-sdk')],
    // Entry
    ['main', () => import('@/main')],
    ['daemon/strandedDaemonGuard', () => import('@/daemon/strandedDaemonGuard')],
    ['selfCheck', () => import('@/selfCheck')],
    // Subcommands (main.ts)
    ['api/api', () => import('@/api/api')],
    ['claude/claudeCliPath', () => import('@/claude/claudeCliPath')],
    ['claude/runClaude', () => import('@/claude/runClaude')],
    ['commands/agentHome', () => import('@/commands/agentHome')],
    ['commands/auth', () => import('@/commands/auth')],
    ['commands/auto', () => import('@/commands/auto')],
    ['commands/codexCommand', () => import('@/commands/codexCommand')],
    ['commands/connect', () => import('@/commands/connect')],
    ['commands/installPiTools', () => import('@/commands/installPiTools')],
    ['commands/installTerminalHooks', () => import('@/commands/installTerminalHooks')],
    ['commands/mcp', () => import('@/commands/mcp')],
    ['commands/panels', () => import('@/commands/panels')],
    ['commands/plugin', () => import('@/commands/plugin')],
    ['commands/piTerminal', () => import('@/commands/piTerminal')],
    ['commands/sandbox', () => import('@/commands/sandbox')],
    ['commands/send', () => import('@/commands/send')],
    ['commands/server', () => import('@/commands/server')],
    ['commands/terminal', () => import('@/commands/terminal')],
    ['commands/sessions', () => import('@/commands/sessions')],
    ['commands/sessionProvider', () => import('@/commands/sessionProvider')],
    ['commands/account', () => import('@/commands/account')],
    ['agentProfiles/daemonAccounts', () => import('@/agentProfiles/daemonAccounts')],
    ['commands/spawn', () => import('@/commands/spawn')],
    ['commands/teams', () => import('@/commands/teams')],
    ['commands/artifact', () => import('@/commands/artifact')],
    ['commands/todo', () => import('@/commands/todo')],
    ['commands/mainAgent', () => import('@/commands/mainAgent')],
    ['commands/issue', () => import('@/commands/issue')],
    ['commands/skill', () => import('@/commands/skill')],
    ['commands/settings', () => import('@/commands/settings')],
    ['skill/install', () => import('@/skill/install')],
    ['daemon/doctor', () => import('@/daemon/doctor')],
    ['daemon/install', () => import('@/daemon/install')],
    ['daemon/run', () => import('@/daemon/run')],
    ['daemon/uninstall', () => import('@/daemon/uninstall')],
    ['resume/handleResumeCommand', () => import('@/resume/handleResumeCommand')],
    ['ui/doctor', () => import('@/ui/doctor')],
    ['agent/acp', () => import('@/agent/acp')],
    ['gemini/runGemini', () => import('@/gemini/runGemini')],
    ['gemini/utils/config', () => import('@/gemini/utils/config')],
    ['openclaw/runOpenClaw', () => import('@/openclaw/runOpenClaw')],
    ['persistence', () => import('@/persistence')],
    // Deferred halves of the runners and clients
    ['api/apiMachine', () => import('@/api/apiMachine')],
    ['claude/runClaudeDeps', () => import('@/claude/runClaudeDeps')],
    ['claude/claudeLocal', () => import('@/claude/claudeLocal')],
    ['claude/claudeLocalLauncher', () => import('@/claude/claudeLocalLauncher')],
    ['claude/sdk', () => import('@/claude/sdk')],
    ['assistant/bootstrap', () => import('@/assistant/bootstrap')],
    ['agentHome', () => import('@/agentHome')],
    ['ui/ink/RemoteModeDisplay', () => import('@/ui/ink/RemoteModeDisplay')],
    // External packages imported on demand
    ['expo-server-sdk', () => import('expo-server-sdk')],
    ['ink', () => import('ink')],
    ['react', () => import('react')],
    // B-916c main agent runtime (runClaude prepareMainAgentForSession)
    ['assistant/gates/setup', () => import('@/assistant/gates/setup')],
    ['assistant/dispatcherTools', () => import('@/assistant/dispatcherTools')],
    ['attention/client', () => import('@/attention/client')],
    ['claude/utils/titleGenerator', () => import('@/claude/utils/titleGenerator')],
    ['commands/sessionMessage', () => import('@/commands/sessionMessage')],
    // B-922: the throwing KV client for the safety setting
    ['assistant/mainAgentPointer', () => import('@/assistant/mainAgentPointer')],
    // B-922: gate-1 card language from the account settings (setup.ts accountCardLang)
    ['settings/stores', () => import('@/settings/stores')],
];
