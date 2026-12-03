/**
 * B-1015: Explicit read-only tool allowlist for Plan mode.
 * Previously `permissionHandler.ts` auto-approved `!descriptor.dangerous`, which
 * silently allowed `Agent`, `EnterWorktree`, `TeamCreate`, and mutating `mcp__*`
 * tools during Plan mode. Only known read-only / planning tools are auto-approved.
 */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
    'Read',
    'Glob',
    'Grep',
    'LS',
    'WebFetch',
    'WebSearch',
    'TodoRead',
    'TodoWrite',
    'NotebookRead',
    'TaskOutput',
    'TaskList',
    'TaskGet',
    'ToolSearch',
    'ListMcpResourcesTool',
    'ReadMcpResourceTool',
    'Skill',
    'EnterPlanMode',
    'AskUserQuestion',
]);

export function getToolDescriptor(toolName: string): { edit: boolean, exitPlan: boolean, dangerous: boolean, readOnly: boolean } {
    if (toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode') {
        return { edit: false, exitPlan: true, dangerous: false, readOnly: false };
    }
    if (toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'Write' || toolName === 'NotebookEdit') {
        return { edit: true, exitPlan: false, dangerous: true, readOnly: false };
    }
    if (toolName === 'Bash') {
        return { edit: false, exitPlan: false, dangerous: true, readOnly: false };
    }
    if (READ_ONLY_TOOLS.has(toolName)) {
        return { edit: false, exitPlan: false, dangerous: false, readOnly: true };
    }
    return { edit: false, exitPlan: false, dangerous: false, readOnly: false };
}