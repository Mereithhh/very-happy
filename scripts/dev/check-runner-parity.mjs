#!/usr/bin/env node
/**
 * B-1018: Runner Native Parity Drift Check
 *
 * Audits the shared role registry and native protocol adapters, including pi.
 * For executable-level verification also run verify-native-agents.mjs.
 *
 * Usage: node scripts/dev/check-runner-parity.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function read(rel) {
    const abs = resolve(ROOT, rel);
    if (!existsSync(abs)) {
        throw new Error(`Missing required file: ${rel}`);
    }
    return readFileSync(abs, 'utf8');
}

const checks = [
    {
        name: 'Shared agent and worker capabilities',
        file: 'packages/happy-wire/src/agentRoles.ts',
        needles: ["'claude', 'codex', 'agy', 'dsh'", 'ROLE_WORKER_VERSION', 'canDispatchIssue', 'ORG_AGENT_ENGINES'],
    },
    {
        name: 'Cross-machine main agent identity',
        file: 'packages/happy-cli/src/daemon/run.ts',
        needles: ['eligibleMainAgentRequest', 'requestedMainMove', 'mainAgentKv.set', 'main_agent_busy', 'mainAgentEnvironment'],
    },
    {
        name: 'ACP engine continuity and readiness',
        file: 'packages/happy-cli/src/agent/acp/runAcp.ts',
        needles: ['reportMainReady', 'registerOrdinarySession', 'started.agentSessionId !==', 'prepareManagedEngine', 'forkAgySessionId'],
    },
    {
        name: 'Role-aware Web launcher',
        file: 'packages/happy-web-v2/src/assistant/useMainAgent.ts',
        needles: ['mainLaunchProblem', 'supportsAgentRoles', 'mainAgentMoveVersion', 'mainAgentLaunch'],
    },
    {
        name: 'happy-wire parity capabilities',
        file: 'packages/happy-wire/src/runnerParity.ts',
        needles: [
            'CLAUDE_NATIVE_MODES_CAPABILITY',
            'CODEX_V2_PARITY_CAPABILITY',
            'PI_RPC_CAPABILITY',
            'WORKTREE_DYNAMIC_CAPABILITY',
            'PI_THINKING_LEVELS',
        ],
    },
    {
        name: 'Claude SDK native options & sandbox',
        file: 'packages/happy-cli/src/claude/sdk/query.ts',
        needles: [
            'pathToClaudeCodeExecutable',
            'agents',
            'plugins',
            'sandbox',
            'betas',
            'maxBudgetUsd',
            'agentProgressSummaries',
            'includeHookEvents',
        ],
    },
    {
        name: 'Claude remote args & executable resolution',
        file: 'packages/happy-cli/src/claude/remoteArgs.ts',
        needles: [
            'parseClaudeRemoteArgs',
            'resolveClaudeExecutable',
            '--add-dir',
            '--agents',
            '--plugin-dir',
            '--mcp-profile',
            '--native-clean',
        ],
    },
    {
        name: 'Claude multi-model account slots',
        file: 'packages/happy-cli/src/agentProfiles/claudeAccountEnv.ts',
        needles: [
            'buildClaudeModelSlotEnv',
            'buildApiModelEnv',
            'unpinModels',
            'ACCOUNT_CREDENTIAL_STRIPPED_ENV_KEYS',
        ],
    },
    {
        name: 'Codex multi-provider env preservation',
        file: 'packages/happy-cli/src/agentProfiles/codexAccount.ts',
        needles: [
            'preserveOtherProviders',
            'CODEX_ALWAYS_STRIPPED_ENV_KEYS',
        ],
    },
    {
        name: 'Claude plan mode readOnly enforcement',
        file: 'packages/happy-cli/src/claude/utils/getToolDescriptor.ts',
        needles: [
            'readOnly',
            'EnterWorktree',
        ],
    },
    {
        name: 'Codex app-server v2 notifications, requests & child controls',
        file: 'packages/happy-cli/src/codex/codexAppServerClient.ts',
        needles: [
            'item/agentMessage/delta',
            'item/commandExecution/outputDelta',
            'item/plan/delta',
            'item/tool/requestUserInput',
            'item/permissions/requestApproval',
            'thread/status/changed',
            'interruptChildThread',
            'sendChildThreadMessage',
            'startReviewAndWait',
            'serviceTier',
            'collaborationMode',
        ],
    },
    {
        name: 'Codex runner native parity RPCs & capabilities',
        file: 'packages/happy-cli/src/codex/runCodex.ts',
        needles: [
            'CODEX_V2_PARITY_CAPABILITY',
            'WORKTREE_DYNAMIC_CAPABILITY',
            'codex-child-interrupt',
            'codex-child-send',
        ],
    },
    {
        name: 'Native pi --mode rpc backend',
        file: 'packages/happy-cli/src/pi/PiRpcBackend.ts',
        needles: [
            '--mode',
            'rpc',
            'get_available_models',
            'get_commands',
            'set_thinking_level',
            'get_session_stats',
            'extension_ui_request',
            'get_fork_messages',
            'get_tree',
        ],
    },
    {
        name: 'pi runner RPC wiring & capabilities',
        file: 'packages/happy-cli/src/agent/acp/runAcp.ts',
        needles: [
            'PI_RPC_CAPABILITY',
            'PiRpcBackend',
            'pi-tree',
            'pi-fork-messages',
            'pi-fork',
        ],
    },
    {
        name: 'Dynamic worktree & merge/rebase RPCs',
        file: 'packages/happy-cli/src/worktree/worktreeRpc.ts',
        needles: [
            'worktree-merge',
            'worktree-rebase',
            'waitForSetup',
        ],
    },
    {
        name: 'Web capability-gated Claude/Codex/pi parity controls',
        file: 'packages/happy-web-v2/src/components/modelModeOptions.ts',
        needles: [
            'CLAUDE_NATIVE_MODES_CAPABILITY',
            'PI_RPC_CAPABILITY',
        ],
    },
    {
        name: 'Web outbound permission mode gating (AGENTS #14)',
        file: 'packages/happy-web-v2/src/sync/permissionModeOutbound.ts',
        needles: [
            'CLAUDE_NATIVE_MODES_CAPABILITY',
            'normalizeClaudeOutboundMode',
        ],
    },
];

let failed = 0;
for (const check of checks) {
    let content;
    try {
        content = read(check.file);
    } catch (err) {
        console.error(`FAIL [${check.name}]: ${err.message}`);
        failed++;
        continue;
    }
    const missing = check.needles.filter((n) => !content.includes(n));
    if (missing.length > 0) {
        console.error(`FAIL [${check.name}] (${check.file}): missing ${missing.join(', ')}`);
        failed++;
    } else {
        console.log(`OK   [${check.name}] (${check.needles.length} checks)`);
    }
}

if (failed > 0) {
    console.error(`\nRunner parity check failed: ${failed} section(s) drifted.`);
    process.exit(1);
}
console.log(`\nRunner parity check passed (${checks.length} sections).`);
