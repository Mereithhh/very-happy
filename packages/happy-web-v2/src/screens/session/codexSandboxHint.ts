/**
 * B-995: why a Codex request is on the card at all.
 *
 * In「沙箱内自动执行」(safe-yolo) the CLI runs Codex with approval
 * `on-request` + sandbox `workspace-write` (happy-cli
 * `codex/executionPolicy.ts`). That sandbox has no network and no writes
 * outside the workspace, so every curl or out-of-tree write still asks —
 * and users read that as "auto-run is broken" (user report, 2026-11-29). The card
 * says so in one line and names the mode that stops asking.
 *
 * The mode is the one the CLI reports it enforces (`metadata.permissionMode`),
 * falling back to the device-local choice only on CLIs that do not report it.
 */
const SANDBOX_ESCALATION_TOOLS = new Set(['CodexBash', 'CodexPatch']);

export function showCodexSandboxHint(input: {
    flavor: string | null | undefined;
    reportedMode: string | null | undefined;
    localMode: string | null | undefined;
    tool: string;
}): boolean {
    if (input.flavor !== 'codex') return false;
    if (!SANDBOX_ESCALATION_TOOLS.has(input.tool)) return false;
    return (input.reportedMode ?? input.localMode) === 'safe-yolo';
}
