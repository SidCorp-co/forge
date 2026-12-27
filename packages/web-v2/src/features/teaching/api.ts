import { apiClient } from "@/lib/api/client";
import type { TeachingEditRead, TeachingOverview, TeachingText } from "./types";

const projectPath = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`;

/** What teaches a project's agents (REQ-140): the texts in force, and each edit of them. */
export const teachingApi = {
  overview: (projectId: string) => apiClient<TeachingOverview>(`${projectPath(projectId)}/teaching`),
  text: (projectId: string, slug: string) => apiClient<TeachingText>(`${projectPath(projectId)}/teaching/${encodeURIComponent(slug)}`),
  edit: (projectId: string, id: string) => apiClient<TeachingEditRead>(`${projectPath(projectId)}/teaching-snapshots/${encodeURIComponent(id)}`),
  activate: (projectId: string, id: string) => apiClient(`${projectPath(projectId)}/teaching-snapshots/${encodeURIComponent(id)}/activate`, { method: "POST" }),
  rollback: (projectId: string, reason: string) => apiClient(`${projectPath(projectId)}/teaching-snapshots/rollback`, { method: "POST", body: JSON.stringify({ reason }) }),
};
