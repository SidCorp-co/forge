import type { ClientHome, ClientSeatProjects, ClientSettleRequest } from "@forge/contracts/client-seat";
import { apiClient } from "@/lib/api/client";

const projectPath = (slug: string) => `/client/projects/${encodeURIComponent(slug)}`;

export const clientSeatApi = {
  projects: () => apiClient<ClientSeatProjects>("/client/projects"),
  home: (slug: string) => apiClient<ClientHome>(projectPath(slug)),
  settle: (slug: string, id: string, body: ClientSettleRequest) =>
    apiClient<ClientHome>(`${projectPath(slug)}/requests/${id}/verdict`, { method: "POST", body: JSON.stringify(body) }),
  answer: (slug: string, id: string, round: number, text: string) =>
    apiClient<ClientHome>(`${projectPath(slug)}/questions/${id}/answer`, { method: "POST", body: JSON.stringify({ round, text }) }),
};
