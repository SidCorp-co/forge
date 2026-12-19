import type { ServerAutoGrantListResponse, ServerAutoGrantRequest, ServerAutoGrantResponse, ServerAccessGrantResponse, ServerAccessGrantListResponse, ServerSessionDetailResponse, ServerSessionListResponse, ServerCommandListResponse, ServerListResponse, ServerMetricsResponse } from "@forge/contracts/servers";
import { apiClient } from "@/lib/api/client";

const base = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/servers`;

/** The doors of a project's server catalogue (REQ-126): the machines, and what was done on one. */
/** A member as the project's members door lists it: the grantee of a default approval is picked from these. */
export type ServerMember = { userId: string; displayName: string | null; email: string };

export const serversApi = {
  members: (projectId: string) => apiClient<ServerMember[]>(`/projects/${encodeURIComponent(projectId)}/members`),
  list: (projectId: string) => apiClient<ServerListResponse>(base(projectId)),
  /** `GET .../servers/commands?server=`: a page of the newest commands ordered on one machine; `before` is the previous page's `nextCursor`. */
  commands: (projectId: string, server: string, before?: string) => apiClient<ServerCommandListResponse>(`${base(projectId)}/commands?server=${encodeURIComponent(server)}&limit=100${before ? `&before=${encodeURIComponent(before)}` : ""}`),
  /** `GET .../servers/:server/metrics`: a machine's few figures; `metrics` is null where no monitoring is bound. */
  metrics: (projectId: string, server: string) => apiClient<ServerMetricsResponse>(`${base(projectId)}/${encodeURIComponent(server)}/metrics`),
  /** `GET .../servers/access-grants`: every scoped credential of the project; a machine's are picked by name. */
  grants: (projectId: string) => apiClient<ServerAccessGrantListResponse>(`${base(projectId)}/access-grants`),
  /** `GET .../servers/sessions?server=`: the recorded shell and root sessions on one machine, newest first. */
  sessions: (projectId: string, server: string) => apiClient<ServerSessionListResponse>(`${base(projectId)}/sessions?server=${encodeURIComponent(server)}`),
  /** `GET .../servers/sessions/:id`: one session with what was typed and answered, scrubbed before it was stored. */
  session: (projectId: string, id: string) => apiClient<ServerSessionDetailResponse>(`${base(projectId)}/sessions/${encodeURIComponent(id)}`),
  /** `POST .../servers/access-grants`: ask for host root on one machine, for a reason; it waits for the approval holder. */
  askRoot: (projectId: string, server: string, reason: string, service?: string) =>
    apiClient<ServerAccessGrantResponse>(`${base(projectId)}/access-grants`, { method: "POST", body: JSON.stringify({ server, ...(service ? { service } : {}), kind: "root_session", scope: { reason } }) }),
  /** `GET .../servers/auto-grants`: the default approvals standing on the project's machines. */
  autoGrants: (projectId: string) => apiClient<ServerAutoGrantListResponse>(`${base(projectId)}/auto-grants`),
  /** `POST .../servers/auto-grants`: a person with servers.approve lets one member's named write run without waiting, until a date. */
  grantAuto: (projectId: string, body: ServerAutoGrantRequest) => apiClient<ServerAutoGrantResponse>(`${base(projectId)}/auto-grants`, { method: "POST", body: JSON.stringify(body) }),
  revokeAuto: (projectId: string, grant: string) => apiClient<unknown>(`${base(projectId)}/auto-grants/${encodeURIComponent(grant)}`, { method: "DELETE" }),
};
