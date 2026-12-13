import { type TeamAssistant } from '@slopus/happy-wire';
import type { AgentProfileRef } from "@slopus/happy-wire";
import type { ProjectView, TeamAction, TeamProjectBind, TeamProjectChoice, TeamResponse, TeamState } from "@slopus/happy-wire";
import { getCurrentAuth } from "@/auth/AuthContext";
import { getServerUrl } from "./serverConfig";
import { notifyOwnerLoginRequired } from "@/auth/ownerLoginRequired";

export class TeamsApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    /** B-945: the refusal's other fields (e.g. `openTasks` for `owned_tasks_unfinished`); absent from old servers. */
    public details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const credentials = getCurrentAuth()?.credentials;
  if (!credentials) throw new TeamsApiError(401, "unauthorized");
  const response = await fetch(`${getServerUrl()}/v1/teams${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${credentials.token}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    notifyOwnerLoginRequired(response.status, data?.error);
    throw new TeamsApiError(
      response.status,
      data?.error ?? `http_${response.status}`,
      data && typeof data === "object" ? data : {},
    );
  }
  if (!data || typeof data !== "object")
    throw new TeamsApiError(502, "invalid_response");
  return data as T;
}
/** B-962: `restorable` also lists archived teams that can still be restored (an older server ignores it and lists live teams). */
export const listTeams = (opts: { restorable?: boolean } = {}) => request<{ teams: TeamState[] }>(opts.restorable ? "?restorable=1" : "");
export const getTeam = (id: string) =>
  request<{ team: TeamState }>(`/${encodeURIComponent(id)}`);
export const createTeam = (
  name: string,
  machineId: string,
  requestId: string,
  launch?: { goal: string; directory: string; assistant: TeamAssistant; model?: string; agentProfile?: AgentProfileRef | null },
  /** B-726: absent = no project (an older server strips it either way). */
  project?: TeamProjectChoice,
) => request<{ team: TeamState }>("", { name, machineId, requestId, ...(launch ? { launch } : {}), ...(project ? { project } : {}) });
/** B-726: attach (`projectId`), detach (`projectId: null`) or create a same-name project and attach (`create`). Older servers answer 404. */
export const bindTeamProject = (id: string, bind: TeamProjectBind) =>
  request<{ teamId: string; projectId: string | null; project: ProjectView | null }>(`/${encodeURIComponent(id)}/project`, bind);
/** Caller retains requestId on ambiguous failures; retrying cannot duplicate delegation. */
export const actOnTeam = (id: string, action: TeamAction, requestId: string) =>
  request<TeamResponse>(`/${encodeURIComponent(id)}/actions`, {
    requestId,
    action,
  });
