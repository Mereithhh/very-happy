import type { ApprovalPolicy, SandboxMode } from './codexAppServerTypes';

export function resolveCodexExecutionPolicy(
    permissionMode: import('@/api/types').PermissionMode,
    sandboxManagedByHappy: boolean,
    mainAgent?: { fileEdits: boolean },
    profile?: Record<string, unknown>,
): { approvalPolicy: ApprovalPolicy; sandbox: SandboxMode } {
    // Selected native profiles set a ceiling even on a managed outer sandbox.
    if (profile?.sandbox_mode === 'read-only') return { approvalPolicy: 'never', sandbox: 'read-only' };
    if (profile?.sandbox_mode === 'workspace-write' && !mainAgent) {
        return { approvalPolicy: 'untrusted', sandbox: permissionMode === 'read-only' ? 'read-only' : 'workspace-write' };
    }
    // Native approvals stay in front of commands. The session's yolo setting
    // must never override account-level restrictions on the assistant home.
    if (mainAgent) return { approvalPolicy: 'untrusted', sandbox: mainAgent.fileEdits && permissionMode !== 'read-only' ? 'workspace-write' : 'read-only' };
    if (sandboxManagedByHappy) {
        return {
            approvalPolicy: 'never',
            sandbox: 'danger-full-access',
        };
    }

    const approvalPolicy: ApprovalPolicy = (() => {
        switch (permissionMode) {
            // Codex native modes
            case 'default': return 'untrusted';                    // Ask for non-trusted commands
            case 'read-only': return 'never';                      // Never ask, read-only enforced by sandbox
            case 'safe-yolo': return 'on-request';                 // Workspace auto-run; request approval for escalation (0.153 removed on-failure)
            case 'yolo': return 'never';                           // Full YOLO: never interrupt for approvals
            // Defensive fallback for Claude-specific modes (backward compatibility)
            case 'bypassPermissions': return 'never';              // Full access: map to yolo behavior
            case 'acceptEdits': return 'on-request';               // Let model decide (closest to auto-approve edits)
            case 'plan': return 'untrusted';                       // Conservative: ask for non-trusted
            default: return 'untrusted';                           // Safe fallback
        }
    })();

    const sandbox: SandboxMode = (() => {
        switch (permissionMode) {
            // Codex native modes
            case 'default': return 'workspace-write';              // Can write in workspace
            case 'read-only': return 'read-only';                  // Read-only filesystem
            case 'safe-yolo': return 'workspace-write';            // Can write in workspace
            case 'yolo': return 'danger-full-access';              // Full system access
            // Defensive fallback for Claude-specific modes
            case 'bypassPermissions': return 'danger-full-access'; // Full access: map to yolo
            case 'acceptEdits': return 'workspace-write';          // Can edit files in workspace
            case 'plan': return 'workspace-write';                 // Can write for planning
            default: return 'workspace-write';                     // Safe default
        }
    })();

    return { approvalPolicy, sandbox };
}
