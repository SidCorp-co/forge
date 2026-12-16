import type { ServerAccessGrantListResponse, ServerCommandListResponse, ServerListResponse } from "@forge/contracts/servers";
import { apiClient } from "@/lib/api/client";

const base = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/servers`;

/** The doors of a project's server catalogue (REQ-126): the machines, and what was done on one. */
export const serversApi = {
  list: (projectId: string) => apiClient<ServerListResponse>(base(projectId)),
  /** `GET .../servers/commands?server=`: the newest commands ordered on one machine. */
  commands: (projectId: string, server: string) => apiClient<ServerCommandListResponse>(`${base(projectId)}/commands?server=${encodeURIComponent(server)}&limit=100`),
  /** `GET .../servers/access-grants`: every scoped credential of the project; a machine's are picked by name. */
  grants: (projectId: string) => apiClient<ServerAccessGrantListResponse>(`${base(projectId)}/access-grants`),
};
