import type { MainAgentEngine } from '@slopus/happy-wire';
import type { Machine } from '@/sync/storageTypes';
import { readMachineAgentProfiles, resolveSpawnAccount } from '@/sync/agentProfiles';
import { resolveAgentAvailability, supportsAgentRoles } from '@/utils/agentAvailability';

export type MainAgentLaunch = { engine: MainAgentEngine; agentProfileId?: string | null };
export const mainEngineLabels: Record<MainAgentEngine, string> = {
    claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', dsh: 'DeepSeek Harness',
};

export function launchOnMachine(machineId: string, saved?: (MainAgentLaunch & { machineId: string }) | null, engine = saved?.engine ?? 'claude'): MainAgentLaunch {
    // Account ids are local to one daemon, including explicit machine-login choices.
    return saved?.machineId === machineId && saved.engine === engine ? { engine, agentProfileId: saved.agentProfileId } : { engine };
}

export function mainLaunchProblem(machine: Machine | undefined, launch: MainAgentLaunch, zh: boolean): string | null {
    const label = mainEngineLabels[launch.engine];
    if ((launch.engine !== 'claude' || launch.agentProfileId !== undefined) && !supportsAgentRoles(machine?.metadata)) {
        return zh ? '请先升级这台机器上的 Very Happy CLI。' : 'Update Very Happy CLI on this machine first.';
    }
    if (!resolveAgentAvailability(machine?.metadata, launch.engine).available) {
        return zh ? `这台机器暂时无法运行 ${label}，请检查安装和运行环境。` : `${label} is unavailable on this machine. Check its installation.`;
    }
    if (resolveSpawnAccount(readMachineAgentProfiles(machine), launch.engine, launch.agentProfileId).kind === 'blocked') {
        return zh ? '这个账号暂不可用，请重新选择。' : 'This account is unavailable. Choose another one.';
    }
    return null;
}
