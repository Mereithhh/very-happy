// Canonical ids are the ids used by spawn. Teams retains its pre-existing pi-acp wire id.
export const MAIN_AGENT_ENGINES = ['claude', 'codex', 'agy', 'dsh'] as const;
export type MainAgentEngine = typeof MAIN_AGENT_ENGINES[number];
export function isMainAgentEngine(value: unknown): value is MainAgentEngine {
    return MAIN_AGENT_ENGINES.some(engine => engine === value);
}
export const WORK_AGENT_ENGINES = [...MAIN_AGENT_ENGINES, 'pi'] as const;
export const TEAM_AGENT_ENGINES = [...MAIN_AGENT_ENGINES, 'pi-acp'] as const;
export const ORG_AGENT_ENGINES = [...WORK_AGENT_ENGINES, 'gemini'] as const;

/** v1 workers reject new Issue agents or silently spawn Claude for unknown org bots. */
export const ROLE_WORKER_VERSION = 2;
export function canDispatchIssue(agent: unknown, workerVersion = 1): boolean {
    return WORK_AGENT_ENGINES.some(id => id === agent)
        && (workerVersion >= ROLE_WORKER_VERSION || (agent !== 'agy' && agent !== 'dsh'));
}
