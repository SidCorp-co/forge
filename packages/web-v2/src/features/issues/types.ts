import type { NeedsInfoKind } from "@forge/contracts/issue-vocabulary";
import type { Attention, WaitingOn } from "./attention-filter";
import type { DesignRevisionState, DesignStatus } from "@forge/contracts/design-status";
import type { IssueMove } from "@forge/contracts/issue-machine";

import type { BodyNode } from "@forge/contracts/body-components";
import type { CommentIntent } from "@forge/contracts/record-events";
import type { ForgeRecordView, RecordLens } from "@forge/contracts/forge-record";
import type { ReleaseNotes } from "@forge/contracts/issues";
import type { WorkStep } from "@forge/contracts/issue-vocabulary";
import {
  ISSUE_STATUSES as MACHINE_ISSUE_STATUSES,
  type IssueStatus,
} from "@forge/contracts/issue-machine";
import {
  REGISTRY_ISSUE_COMPLEXITIES,
  REGISTRY_ISSUE_PRIORITIES,
} from "@forge/contracts/pipeline-registry";
import type { StageKey } from "@/design/stages";
import type { StatusKey } from "@/design/status";
import type { WrittenLang } from "@forge/contracts/written-lang";
import type { PipelineHealth } from "./pipeline-health";

/** The kinds of merged mark core reads off an issue (`merge-record.ts`). */
export type MergeMarkKind = "unmarked" | "asserted" | "landed" | "observed";
/** `git`: work lands as commits. `outside_git`: it lands as a live resource, and a mark names it. */
export type LandingShape = "git" | "outside_git";

/** ISS-1017 — what the repository said of the commit a mark names: a reading, never a refusal. */
export type CommitReadingOutcome = "found" | "not_found" | "not_on_target" | "not_this_issue" | "unread";

/** ISS-1017 — the current mark as its record holds it: who said it, what it named, what was read. */
/** What a landing held, as its mark recorded it (ISS-2415): the gate log's exit and the unjudged claims. */
export interface LandingEvidence {
  gate: { head: string; exitCode: number } | null;
  heads: string[];
  unjudged: number[];
}

export interface MarkSaidRecord {
  at: string;
  by: { id: string; name: string | null; agency: "human" | "agent" };
  run: string | null;
  said: Record<string, unknown>;
  commitReading: { commit: string; outcome: CommitReadingOutcome; branch?: string } | null;
  /** Absent from a mark recorded before ISS-2415. */
  evidence?: LandingEvidence | null;
}

export type { IssueStatus };

export type IssuePriority = (typeof REGISTRY_ISSUE_PRIORITIES)[number];
export type IssueComplexity = (typeof REGISTRY_ISSUE_COMPLEXITIES)[number];

/** Runtime arrays for inline-edit option lists (registry order). */
export const ISSUE_STATUSES: IssueStatus[] = [...MACHINE_ISSUE_STATUSES];
export const ISSUE_PRIORITIES: IssuePriority[] = [...REGISTRY_ISSUE_PRIORITIES];
export const ISSUE_COMPLEXITIES: IssueComplexity[] = [...REGISTRY_ISSUE_COMPLEXITIES];

/** Agent run status hydrated by the search endpoint (`withAgentSessions=1`). */
export type IssueAgentStatus = "running" | "queued" | "completed" | "failed" | "cancelled" | null;

export interface IssueAgentSession {
  id: string;
  status: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  title: string | null;
  deviceId?: string | null;
  /** The runner's name (`devices.name`), so the live-run UI shows where a run executes. */
  deviceName: string | null;
  startedAt?: string | null;
  lastHeartbeatAt?: string | null;
  pipelineRunId?: string | null;
  claudeSessionId?: string | null;
  /** Core's reading of `lastHeartbeatAt` against the loop monitor's heartbeat timeout. */
  heartbeat: "alive" | "stale" | "unknown";
  /** Whether it resumed its group's Claude session or started fresh, and why (core's). */
  continuity: SessionContinuity;
  freshReason: FreshReason | null;
}

export type SessionContinuity = "resumed" | "fresh" | "unknown";
export type FreshReason = "first-in-group" | "different-device" | "prior-failed" | "new-session";

/** ISS-700 — the latest failed job for this issue, present when the search
 *  call opts in with `withFailureInfo=1` (the list always does). `null` means
 *  no failed job exists for the issue. */
export interface IssueFailureInfo {
  /** Job type: triage|clarify|plan|code|review|test|release|fix|… */
  failedStep: string;
  failureReason: string | null;
  failureKind: string | null;
  failedAt: string;
}

/** A label's taxonomy role. Modules ARE labels; `kind` is the only thing that separates them. */
export type LabelKind = "label" | "module";

export type { IssuePark, IssueParkResponse, ParkOwes, ParkResume } from "@forge/contracts/park";

/** One step a run entered inside its status, as core's `issue_work_state.steps` log holds it. */
interface WorkStepEntry {
  step: WorkStep;
  startedAt: string;
  endedAt: string | null;
}

/**
 * ISS-54 — where an issue's work stands inside its status, as a list row carries it (core
 * `issues/work-state.ts` `WorkStateListView`). The status says who the issue waits on; this says
 * the run's step, who holds it, what it built, and the status a park (`needs_info`, `on_hold`) left
 * and returns to. `null` on the row where the issue has no work state at all.
 */
export interface IssueWorkStateRow {
  step: WorkStep | null;
  stepStartedAt: string | null;
  leaseHolder: string | null;
  branch: string | null;
  headSha: string | null;
  leftStatus: IssueStatus | null;
}

/** The detail read's work state: the list row's, plus the step log. */
interface IssueWorkState extends IssueWorkStateRow {
  steps: WorkStepEntry[];
}


interface IssueCarriage {
  carriedBy: Array<{ ref: string; issue: string }>;
  carries: Array<{ ref: string; from: string }>;
}

export interface IssueRow {
  id: string;
  projectId: string;
  issSeq: number;
  displayId: string;
  title: string;
  /** The language title and description were written in; null when not kept. */
  writtenLang?: WrittenLang | null;
  status: IssueStatus;
  priority: IssuePriority;
  category: string | null;
  complexity: IssueComplexity | null;
  assigneeId: string | null;
  createdById: string;
  /** ISS-756 — never rendered raw; always go through `creatorLabelOf`. */
  creatorEmail: string | null;
  creatorIsAgent: boolean;
  creatorLabel: string;
  reopenCount: number;
  mergedAt: string | null;
  /** ISS-959 — the commit, present only on a merge Forge observed. */
  mergedCommitSha?: string | null;
  /** ISS-1126 — which kind of record `mergedAt` is. Derived by core, never here. */
  mergeMark?: MergeMarkKind;
  /** ISS-1327 — where the work landed outside git, on a mark that named one. */
  mergedLanding?: string | null;
  /** What another issue's own release ships for this one (`carriedBy`), and what this one ships for
   *  others (`carries`): core's reading of the marks' `artifacts[].carriedBy`. */
  carriage?: IssueCarriage;
  /** ISS-1327 — what this issue's project accepts as landed; core's answer, never re-derived.
   *  `null` where the project declares no project document, so no `source.type`. */
  landingShape?: LandingShape | null;
  /** ISS-1017 — the current mark's record; core's reading, absent on a mark made before it. */
  markSaid?: MarkSaidRecord | null;
  /** ISS-1217 — whether the merged work is on the live branch. Core's reading; null where none. */
  liveReach?: LiveReach | null;
  createdAt: string;
  updatedAt: string;
  /** ISS-1257 — the oldest open question blocked on a person; null or absent when none is. */
  waitingOnPersonSince?: string | null;
  agentSessions?: IssueAgentSession[];
  agentStatus?: IssueAgentStatus;
  failureInfo?: IssueFailureInfo | null;
  /** ISS-764 — set when a batch release has claimed this issue. Non-null means
   *  the issue is locked into a batch and cannot be selected for a new one. */
  releaseBatchRunId?: string | null;
  pipelineHealth?: PipelineHealth;
  dependencies?: IssueDependencies;
  /** ISS-54 — the run's step and the status a park left; absent from a server older than ISS-54. */
  workState?: IssueWorkStateRow | null;
  /** The moves a person may offer from its status, from core's list read. */
  moves: IssueMove[];
}

/** Project member row from `GET /api/projects/:projectId/members`. */
export interface ProjectMember {
  userId: string;
  email: string;
  /** The name an admin or the member typed; null until somebody has. */
  displayName: string | null;
  /** ISS-1137 — an agent account is a project member like any other. */
  kind: "human" | "agent";
  role: string;
  createdAt: string;
}

/** Per-issue cost rollup from `GET /api/issues/:id/cost-summary`. */
export interface IssueCostSummary {
  issueId: string;
  projectId: string;
  estimatedCost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  requests: number;
  sampleCount: number;
}

type IssueDependencyKind =
  | "blocks"
  | "relates"
  | "duplicates"
  | "parent"
  | "decomposes";

export interface IssueDependencyEdge {
  id: string;
  fromIssueId: string;
  toIssueId: string;
  kind: IssueDependencyKind;
  reason: string | null;
  createdAt: string;
  validUntil?: string | null;
  /** Retracted: `validUntil` has passed. The server decides it; an expired edge counts as nothing. */
  expired: boolean;
  /** A live `blocks` edge whose blocker still holds this issue back; core decides it. */
  holds: boolean;
  fromDisplayId?: string | null;
  fromTitle?: string | null;
  fromStatus?: IssueStatus | null;
  fromMergedAt?: string | null;
  fromDesignHold?: string | null;
  toDisplayId?: string | null;
  toTitle?: string | null;
  toStatus?: IssueStatus | null;
}

export interface IssueDependencies {
  outgoing: IssueDependencyEdge[];
  incoming: IssueDependencyEdge[];
}

export type IssueSort =
  | "createdAt:desc"
  | "createdAt:asc"
  | "updatedAt:desc"
  | "updatedAt:asc"
  | "priority:desc"
  | "priority:asc"
  | "standing";

/** Options passed to the search endpoint via the `useIssues` hook. `priority`
 *  maps 1:1 onto the server search params (ISS-436 — the endpoint always
 *  supported them; the UI just never exposed a control). */
export interface IssueSearchOpts {
  q?: string;
  /** Provenance: `auto` is what a detector filed, `manual` what a person did. */
  source?: "auto" | "manual";
  priority?: IssuePriority;
  /** Member userId, or the literal "agent" (ISS-756). */
  createdBy?: string;
  /** Member userId the issue is assigned to (ISS-47). */
  assignee?: string;
  /** Label uuid — maps to `?label=<id>` on the search endpoint (ISS-586). */
  label?: string;
  /** Module label uuid — maps to `?module=<id>` (ISS-594). Distinct from
   *  `label`: the server resolves it against `kind='module'` rows only. */
  module?: string;
  /** Exact statuses, from the list's `?status=` parameter. When present it
   *  REPLACES the tab filter's status set, so a dashboard figure's destination
   *  is the bucket it was drawn from rather than the nearest tab (ISS-988). */
  status?: IssueStatus[];
  waitingOn?: readonly WaitingOn[];
  attention?: readonly Attention[];
  sort?: IssueSort;
  page?: number;
  pageSize?: number;
}

/** Full issue row from `GET /api/issues/:id` — includes `pipelineHealth`,
 *  joined `labels[]`, `mergedAt`, `reopenCount`, `metadata`, `plan`, AC. */
export interface IssueLabel {
  id: string;
  projectId?: string;
  name: string;
  color: string;
  kind: LabelKind;
  parentId?: string | null;
  slug?: string | null;
  knowledgeEntryId?: string | null;
  description?: string | null;
  /** Only on an issue's joined `labels[]` — true for the issue's primary module. */
  isPrimary?: boolean;
}

export interface IssueDetail extends IssueRow {
  description: string | null;
  plan: string | null;
  acceptanceCriteria: string | null;
  /** ISS-898 — the renderer the description was stored for. */
  descriptionFormat?: string | null;
  /** ISS-898 — the root component name, null for prose and every markdown row. */
  descriptionTemplate?: string | null;
  descriptionNodes?: BodyNode[] | null;
  labels?: IssueLabel[];
  metadata: Record<string, unknown> | null;
  /** Opaque to the page except `runRelease`, the time a person started the issue on a manual-intake project. */
  sessionContext?: Record<string, unknown> | null;
  /** ISS-1176 — the release note, whose `userFacing` line is the one sentence written for the person who filed. */
  releaseNotes?: ReleaseNotes | null;
  workState?: IssueWorkState | null;
  /** What a `needs_info` park waits on (ISS-631); null when it is not parked or names no kind. */
  waitingKind?: NeedsInfoKind | null;
  dropUndoable?: boolean;
  /** The release that shipped it (FB-102); null while none has, absent from an older core. */
  shippedIn?: { version: string; at: string } | null;
  /** On a project with no production environment, the landing that closed it: no version, nothing
   *  deployed; null where none did, absent from an older core. */
  landedIn?: { branch: string; commit: string; at: string } | null;
  /** The workflow this issue builds (`workflows/build-link.ts:buildsWorkflowOf`); null where none. */
  buildsWorkflow?: { workflowId: string; flow: string; title: string; designStatus: DesignStatus | null } | null;
  /** Every workflow a revision was drawn under this issue, each at the latest revision drawn here
   *  (`workflows/design-issue.ts:proposesWorkflowsOf`); empty where none. `state` is that revision's
   *  own, from its decision; `designStatus` is the flow's head, which a later revision may have moved. */
  proposesWorkflows?: Array<{
    workflowId: string;
    flow: string;
    title: string;
    designStatus: DesignStatus | null;
    revision: number;
    decision: "approve" | "return" | null;
    state: DesignRevisionState;
  }>;
}

export * from "./pipeline-health";

/** Attachment carried on a comment node (ISS-363) — `url` is the download path,
 *  render through `coreFileUrl`. Mirrors core's `CommentAttachmentLite`. */
export interface CommentAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  createdAt: string;
}

interface ResolvedActor {
  type: "user" | "device";
  id: string;
  displayName: string;
  isAgent: boolean;
  deviceId?: string;
  ownerEmail?: string;
}

/** Comment node (tree) from `GET /api/issues/:id/comments`. */
export interface CommentNode {
  id: string;
  issueId: string;
  authorId: string;
  /** ISS-967 — parsed tree for a `format:'html'` body, null otherwise. */
  nodes: BodyNode[] | null;
  /**
   * ISS-1089 — the comment's `forge-record`, with the project's lens. ISS-56: its content comes
   * from the typed event it was mirrored into (`source: "event"`), or the fence of a legacy comment.
   */
  record:
    | (ForgeRecordView & {
        lens: RecordLens;
        source?: "event" | "comment";
        eventId?: string | null;
      })
    | null;
  /** ISS-56 — what the comment means to do. */
  intent?: CommentIntent;
  /** On a decision recorded with its fields: what was decided and why. */
  decision?: { decision: string; reason: string } | null;
  /** ISS-56 — what the comment is about (its arc target). */
  scope?: "issue";
  /** ISS-932 wave 4 — the BOX a credential was issued to. Answers *where*, never *who*. */
  authorDeviceId?: string | null;
  body: string;
  /** The language the body was written in; null when not kept. */
  writtenLang?: WrittenLang | null;
  /** `markdown` (the default and every pre-existing row) or `html` (ISS-898). */
  format: string;
  template: string | null;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  replies: CommentNode[];
  attachments: CommentAttachment[];
  /** Server-resolved author identity (ISS-519). */
  author?: ResolvedActor | null;
}

/** Activity log entry from `GET /api/issues/:id/activity`. */
export interface ActivityItem {
  id: string;
  issueId: string;
  action: string;
  actorType: string;
  actorId: string | null;
  /** Server-resolved actor identity (ISS-519). */
  actor?: ResolvedActor | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

/** Per-file failure from the inline create's `attachments[]`, as core returns it
 *  on the 201 body (`issues/routes.ts` sets `attachmentErrors`). Mirrors core's
 *  `AttachmentErrorEntry`. */
interface AttachmentErrorEntry {
  index: number;
  name: string;
  code: string;
  message: string;
}

/** `POST /api/projects/:id/issues` — the created issue, plus whatever it could
 *  NOT attach. A create that drops files answers 201 all the same, so a caller
 *  that ignores `attachmentErrors` reports a success the user did not get
 *  (ISS-963). */
export interface CreatedIssue extends IssueRow {
  attachmentErrors?: AttachmentErrorEntry[];
}

export interface AttachmentRow {
  id: string;
  issueId: string;
  uploaderId: string | null;
  name: string;
  mime: string;
  size: number;
  url: string;
  createdAt: string;
}

/**
 * Lifecycle comment kind. Read from `template` when the body is in component
 * form, and matched against the prose otherwise — `derive.ts:deriveCommentKind`.
 */
export type CommentKind =
  | "triage"
  | "clarify"
  | "plan"
  | "code"
  | "review"
  | "changes"
  | "fix"
  | "approved"
  | "qa"
  | "released"
  | "outcome"
  | "blocked"
  | "comment";

export type { StageKey, StatusKey };

interface LiveReachPlaced {
  /** The branch production deploys from, which a promotion crosses into. */
  deploysFrom: string;
  landedAt: string;
  commit: string | null;
}

/** Whether a merged issue's work is on production, from the releases Forge recorded shipping. */
export type LiveReach =
  | (LiveReachPlaced & {
      state: "on_live";
      release: { version: string; shippedAt: string };
    })
  | (LiveReachPlaced & { state: "not_on_live"; why: string; owes: string })
  | (LiveReachPlaced & {
      state: "unrecorded";
      cause: "no_release" | "not_named";
      missing: string;
      owes: string;
    });
