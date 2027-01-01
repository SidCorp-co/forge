import type { CleanupReportView, DebtLedgerView } from "@forge/contracts/cleanup";
import type { OrgActivity, OrgActivityRecent, ProductionActsPage } from "@forge/contracts/org-activity";
import { apiClient } from "@/lib/api/client";

/** What a person narrows the production acts to: a door, a resource (kind or name), an actor (user id). */
export interface ProductionActsFilter {
  door?: string | null;
  resource?: string | null;
  actor?: string | null;
}

export const activityApi = {
  read: (orgId: string) => apiClient<OrgActivity>(`/orgs/${encodeURIComponent(orgId)}/activity`),
  recent: (orgId: string, projectId: string) =>
    apiClient<OrgActivityRecent>(`/orgs/${encodeURIComponent(orgId)}/activity/${encodeURIComponent(projectId)}/recent`),
  /** The project's production acts, newest first: one page, from `before` (the page before's `next`), filtered. */
  productionActs: (orgId: string, projectId: string, query: ProductionActsFilter & { before?: string | null }) => {
    const qs = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1]))).toString();
    return apiClient<ProductionActsPage>(`/orgs/${encodeURIComponent(orgId)}/activity/${encodeURIComponent(projectId)}/production-acts${qs ? `?${qs}` : ""}`);
  },
  /** The project's debt ledger: its cleanup window, open debt and what is cleared (ISS-1051). */
  ledger: (projectId: string) => apiClient<DebtLedgerView>(`/projects/${encodeURIComponent(projectId)}/debts`),
  /** The project's current cleanup reports, newest first. */
  cleanupReports: (projectId: string) => apiClient<{ reports: CleanupReportView[] }>(`/projects/${encodeURIComponent(projectId)}/cleanup-reports`),
};
