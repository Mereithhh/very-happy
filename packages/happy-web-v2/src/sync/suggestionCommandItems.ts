export interface CommandItem {
    command: string;
    description?: string;
    /** Listed so the user learns it exists here, but this session cannot run it (/compact). */
    unavailable?: boolean;
}

export const IGNORED_COMMANDS = [
    'add-dir', 'agents', 'config', 'statusline', 'bashes', 'settings', 'cost', 'doctor',
    'exit', 'help', 'ide', 'init', 'install-github-app', 'memory', 'migrate-installer',
    'model', 'pr-comments', 'release-notes', 'resume', 'status', 'bug', 'review',
    'security-review', 'terminal-setup', 'upgrade', 'vim', 'permissions', 'hooks',
    'export', 'logout', 'login',
    // web-local command (B-283): the composer prepends its own /btw row; the
    // CLI's builtin (local-jsx, cannot run in SDK mode) must not show twice
    'btw',
];

const DEFAULT_COMMANDS: CommandItem[] = [
    { command: 'compact', description: 'Compact the conversation history' },
    { command: 'clear', description: 'Clear the conversation' },
    { command: 'mcp', description: 'Show connected MCP servers' },
    { command: 'skills', description: 'Show available skills' },
];

export const GOAL_DESCRIPTION = 'Set a goal Codex keeps working on (pause · resume · clear · budget)';
export const REVIEW_DESCRIPTION = 'Run Codex native code review';

/** B-1018: Native commands unlocked when the wrapper advertises matching parity capabilities. */
export const NATIVE_UNLOCKABLE_COMMANDS = [
    'agents', 'add-dir', 'hooks', 'memory', 'cost', 'status', 'export', 'review',
] as const;

const COMMAND_DESCRIPTIONS: Record<string, string> = {
    compact: 'Compact the conversation history',
    help: 'Show available commands',
    clear: 'Clear the conversation',
    reset: 'Reset the session',
    export: 'Export conversation',
    debug: 'Show debug information',
    status: 'Show connection status',
    stop: 'Stop current operation',
    abort: 'Abort current operation',
    cancel: 'Cancel current operation',
    review: REVIEW_DESCRIPTION,
    agents: 'Manage custom subagents',
    'add-dir': 'Add an additional workspace directory',
    hooks: 'Inspect configured hooks',
    memory: 'Inspect or edit memory files',
    cost: 'Show session token and cost usage',
};

export function buildCommandItems(
    slashCommands: readonly string[] = [],
    skills: readonly string[] = [],
    opts: {
        /** ACP commands are specific to this process, never infer Claude commands. */
        advertisedOnly?: boolean;
        compactUnavailable?: boolean;
        goal?: 'available' | 'unavailable';
        review?: boolean;
        allowNativeCommands?: readonly string[];
    } = {},
): CommandItem[] {
    const commands: CommandItem[] = opts.advertisedOnly ? [] : DEFAULT_COMMANDS.map((item) =>
        item.command === 'compact' && opts.compactUnavailable ? { ...item, unavailable: true } : item);
    // B-953: Codex sessions — the wrapper runs `/goal` (thread/goal/*); listed as
    // unavailable on wrappers without codex-goal-v1. Claude lists its own `/goal`.
    if (opts.goal) commands.push({ command: 'goal', description: GOAL_DESCRIPTION, ...(opts.goal === 'unavailable' ? { unavailable: true } : {}) });
    // B-1016/B-1018: Codex sessions on codex-v2-parity-v1 expose native `/review`.
    if (opts.review) commands.push({ command: 'review', description: REVIEW_DESCRIPTION });
    const seen = new Set(commands.map((item) => item.command));
    const allowedNative = new Set(opts.allowNativeCommands ?? []);
    const skillNames = new Set(skills.map((raw) => raw.trim().replace(/^\/+/, '')).filter(Boolean));

    for (const raw of [...slashCommands, ...skills]) {
        const command = raw.trim().replace(/^\/+/, '');
        if (!command || (IGNORED_COMMANDS.includes(command) && !allowedNative.has(command)) || seen.has(command)) continue;
        seen.add(command);
        commands.push({
            command,
            description: COMMAND_DESCRIPTIONS[command] ?? (skillNames.has(command) ? 'Skill' : undefined),
        });
    }

    return commands;
}
