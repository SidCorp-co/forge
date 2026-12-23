
import { parseReleaseRoster } from "@/features/releases";
import type { IssueFlow } from "@forge/contracts/issue-flow";
import type { IssueStandingDetail, IssueStandingList, IssueStandingScope } from "@forge/contracts/issue-standing";
import type { RecordedReleaseVerification } from "@forge/contracts/releases";
import { apiClient, apiClientList } from "@/lib/api/client";
import { filterToQueryParams } from "./derive";
import type {
  CreatedIssue,
  IssueComplexity,
  IssueCostSummary,
  IssueDependencies,
  IssueDetail,
  IssueLabel,
  IssuePriority,
  IssueRow,
  IssueSearchOpts,
  IssueStatus,
  ProjectMember,
  StaleIssue,
  WaitingCause,
} from "./types";

export const ISSUES_PAGE_SIZE = 25;

/** One entry of a `labels` write. A bare string attaches by name or uuid, not primary. */
export type LabelAttach = string | { labelId: string; isPrimary?: boolean };

export interface PatchIssueInput {
  priority?: IssuePriority;
  complexity?: IssueComplexity | null;
  category?: string | null;
  description?: string;
}

export interface CreateIssueInput {
  title: string;
  description?: string;
  priority?: IssuePriority;
  category?: string;
  complexity?: IssueComplexity;
  /** Inline base64 attachments — mirrors core's `issueCreateSchema.attachments`
   *  (max 10, server-validated for size/mime). Omit when none are staged. */
  attachments?: { name: string; mime: string; dataBase64: string }[];
}

export const issuesApi = {
  /** Where each issue stands (core `issues/standing.ts`): the read model the grouped views draw. */
  standing: (projectId: string, scope: IssueStandingScope) =>
    apiClient<IssueStandingList>(`/projects/${projectId}/issues/standing?scope=${scope}`),

  stale: (projectId: string) => apiClient<{ items: StaleIssue[] }>(`/projects/${projectId}/issues/stale`),

  /** Issues filed and closed per day in `tz` (core `issues/flow-read.ts`): the Issues band's chart. */
  flow: (projectId: string, tz: string) => apiClient<IssueFlow>(`/projects/${projectId}/issues/flow?tz=${encodeURIComponent(tz)}`),

  standingOf: (projectId: string, key: string) =>
    apiClient<IssueStandingDetail>(`/projects/${projectId}/issues/standing/${encodeURIComponent(key)}`),

  create: (projectId: string, body: CreateIssueInput) =>
    apiClient<CreatedIssue>(`/projects/${projectId}/issues`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  search: (projectId: string, opts: IssueSearchOpts) => {
    const pageSize = opts.pageSize ?? ISSUES_PAGE_SIZE;
    const page = opts.page ?? 1;
    const params = new URLSearchParams();
    params.set("limit", String(pageSize));
    params.set("offset", String((page - 1) * pageSize));
    // a search with no sort chosen reads in the find door's order (ISS-1256)
    if (opts.sort || !opts.q) params.set("sort", opts.sort ?? "createdAt:desc");
    params.set("withAgentSessions", "1");
    params.set("withFailureInfo", "1");
    params.set("withPipelineHealth", "1");
    params.set("withDependencies", "1");
    params.set("withBuckets", "1");
    if (opts.q) params.set("q", opts.q);
    if (opts.priority) params.set("priority", opts.priority);
    if (opts.createdBy) params.set("createdBy", opts.createdBy);
    if (opts.assignee) params.set("assignee", opts.assignee);
    if (opts.label) params.set("label", opts.label);
    if (opts.module) params.set("module", opts.module);
    // an explicit `status` (the assistant's, ISS-47) names the statuses outright, so the segment's cut is not added under it
    const segment = opts.status ? {} : filterToQueryParams(opts.filter ?? "all");
    for (const s of opts.status ?? segment.status ?? []) params.append("status", s);
    for (const s of segment.statusNot ?? []) params.append("statusNot", s);
    return apiClientList<IssueRow, { buckets?: IssueBuckets }>(
      `/projects/${projectId}/issues/search?${params}`,
    );
  },

  /** `PATCH /api/issues/:id` — priority/complexity/description (status is NOT
   *  patchable here; use `transition`). */
  patch: (id: string, body: PatchIssueInput) =>
    apiClient<IssueDetail>(`/issues/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  /** `POST /api/issues/:id/transition` — state-machine guarded status change.
   *  Invalid transitions answer 422 (ILLEGAL_TRANSITION) in the refusal envelope. */
  transition: (
    id: string,
    toStatus: IssueStatus,
    opts?: {
      reason?: string;
      waitingKind?: WaitingCause;
      voidQuestions?: string;
      /** Answers to the checklist the move's edge names (REQ-34 BC-3). */
      answers?: Record<string, string>;
    },
  ) =>
    apiClient<IssueDetail>(`/issues/${id}/transition`, {
      method: "POST",
      body: JSON.stringify({
        toStatus,
        ...(opts?.reason ? { reason: opts.reason } : {}),
        ...(opts?.waitingKind ? { waitingKind: opts.waitingKind } : {}),
        ...(opts?.voidQuestions !== undefined ? { voidQuestions: opts.voidQuestions } : {}),
        ...(opts?.answers && Object.keys(opts.answers).length > 0 ? { answers: opts.answers } : {}),
      }),
    }),

  /** `GET /api/issues/:id/cost-summary` — usage rollup for the issue. `id` is
   *  the display key as often as the row uuid (ISS-1160); `projectId` is what
   *  lets a key resolve. */
  costSummary: (id: string, projectId?: string) =>
    apiClient<IssueCostSummary>(
      `/issues/${id}/cost-summary${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    ),

  /** `GET /api/issues/:id/dependencies` → `{ outgoing, incoming }` (IDs only). */
  dependencies: (id: string, projectId?: string) =>
    apiClient<IssueDependencies>(
      `/issues/${id}/dependencies${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    ),

  /** `POST /api/issues/:id/dependencies` — this issue waits for `blockerKey` (an ISS key of the same project). */
  addBlocker: async (id: string, projectId: string, blockerKey: string) => {
    const blocker = await apiClient<{ id: string }>(`/issues/${encodeURIComponent(blockerKey)}?projectId=${encodeURIComponent(projectId)}`);
    return apiClient<unknown>(`/issues/${id}/dependencies`, {
      method: "POST",
      body: JSON.stringify({ dependsOnId: blocker.id, kind: "blocks" }),
    });
  },

  /** `DELETE /api/issues/:id/dependencies/:edgeId` — retract one edge. */
  removeEdge: (id: string, edgeId: string) =>
    apiClient<unknown>(`/issues/${id}/dependencies/${edgeId}`, { method: "DELETE" }),

  /** `GET /api/projects/:projectId/members` — creator filter option source. */
  members: (projectId: string) => apiClient<ProjectMember[]>(`/projects/${projectId}/members`),

  labels: (projectId: string) => apiClient<IssueLabel[]>(`/projects/${projectId}/labels`),

  setLabels: (id: string, labels: LabelAttach[]) =>
    apiClient<IssueRow>(`/issues/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ labels }),
    }),

  runPipelineStep: (id: string) =>
    apiClient<{ issueId: string; status: IssueStatus; startedAt: string }>(`/issues/${id}/run-pipeline-step`, {
      method: "POST",
      body: "{}",
    }),

  /** `POST /api/issues/:id/merge` — claim outside-the-pipeline work shipped. `target` is required;
   *  `landing` is required where `landingShape` is `outside_git`; `note` rides the audit comment. */
  markMerged: (id: string, body: MarkMergedBody) =>
    apiClient<MarkMergedAnswer>(`/issues/${id}/merge`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** `DELETE /api/issues/:id/merge` — withdraw the claim; `reason` is owed (ISS-2122). It re-blocks nothing: `blocks`
   * dependents are held by the issue's STATUS and not by this column (ISS-1100). */
  unmarkMerged: (id: string, body: { reason: string; note?: string }) =>
    apiClient<{ id: string; action: "merged" | "unmarked" }>(`/issues/${id}/merge`, {
      method: "DELETE",
      body: JSON.stringify(body),
    }),
};

export interface IssueBuckets {
  byStatus: Partial<Record<IssueStatus, number>>;
  detector: number;
  humanDraft: number;
  /** Issues a person owes an answer, by status, once each (ISS-1257). */
  waitingOnPersonByStatus: Partial<Record<IssueStatus, number>>;
}

/** ISS-764 — the project-level batch release endpoints. */
export interface CreateReleaseBatchResult {
  runId: string;
  jobId: string;
  issueIds: string[];
  gateStatus: string;
  verification: Exclude<RecordedReleaseVerification, "landed">;
}

export type { ReleaseRoster, ReleaseRosterEntry } from "@/features/releases";

export const releaseBatchApi = {
  /** `GET …/release-batches/roster` — waiting, oldest first. Parsed, not cast. */
  roster: async (projectId: string) => {
    const endpoint = `/projects/${projectId}/release-batches/roster`;
    return parseReleaseRoster(await apiClient<unknown>(endpoint), endpoint);
  },

  /** `POST /api/projects/:projectId/release-batches` — create + claim a batch. */
  create: (projectId: string, issueIds: string[]) =>
    apiClient<CreateReleaseBatchResult>(
      `/projects/${projectId}/release-batches`,
      {
        method: "POST",
        body: JSON.stringify({ issueIds }),
      },
    ),
};

/** `already_merged` moved nothing: the mark that stands was kept (ISS-1327). */
interface MarkMergedAnswer {
  id: string;
  action: "merged" | "already_merged";
  mark?: string;
  detail?: string;
}

export interface MarkMergedBody {
  target?: string;
  landing?: string;
  note?: string;
}
