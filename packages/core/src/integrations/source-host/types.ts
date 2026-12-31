import type { ChangeRequestHost, ProjectedCheckRun } from '../../db/schema-repo-projection.js';

export interface WaitingCommit {
  sha: string;
  message: string;
  parents: string[];
}

export type HostRange =
  | { ok: true; commits: WaitingCommit[]; complete: boolean }
  | { ok: false; reason: string };

export interface HostCommit {
  sha: string;
  message: string;
  committedAt: string | null;
}

export type HostCompare = 'ahead' | 'behind' | 'identical' | 'diverged';

export type HostFileCompare =
  | {
      readonly status: HostCompare;
      readonly files: readonly string[];
      readonly changes: readonly HostFileChange[];
    }
  | { readonly why: string };

export interface HostFileChange {
  readonly path: string;
  readonly change: 'added' | 'changed' | 'removed';
}

export type HostCommitFiles =
  | { readonly files: readonly string[]; readonly changes: readonly HostFileChange[] }
  | { readonly why: string };

export interface ChangeRequestDiff {
  number: number;
  repository: string;
  bytes: number;
  truncated: boolean;
  diff: string;
}

export interface CheckLog {
  checkRunId: number;
  name: string;
  app: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string | null;
  summary: string | null;
  log: string | null;
  truncated: boolean;
  refusal: string | null;
}

export interface CheckJob {
  jobId: number;
  name: string;
  stage: string | null;
  status: string;
  conclusion: string | null;
  failureReason: string | null;
  detailsUrl: string | null;
}

export interface HostWorkflowRun {
  workflow: string;
  branch: string;
  commit: string;
  conclusion: string | null;
  url: string | null;
  completedAt: string | null;
  failedJobs: {
    name: string;
    checkRunId: number | null;
    step: string | null;
    url: string | null;
  }[];
}

export interface CheckJobs {
  checkId: number;
  jobs: CheckJob[];
  truncated: boolean;
}

export interface WrittenComment {
  commentId: number;
  url: string | null;
}

export interface OpenedChangeRequest {
  number: number;
  url: string | null;
  title: string;
  state: string;
  draft: boolean;
  headRef: string;
  headSha: string | null;
  baseRef: string;
  baseSha: string | null;
  updatedAt: string | null;
}

export interface ReadChangeRequest extends OpenedChangeRequest {
  body: string | null;
  mergedAt: string | null;
  // What landed, and only once it merged: GitHub names a test merge on an open request too.
  mergeCommitSha: string | null;
}

export type HostCheck = ProjectedCheckRun;

export interface RequestedReview {
  number: number;
  requestedReviewers: string[];
  requestedTeams: string[];
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface SubmittedReview {
  reviewId: number | null;
  note?: { outcome: 'not-written'; reason: string };
  state: string;
  url: string | null;
  submittedAt: string | null;
  reviewer: string;
  headRef: string;
  number: number;
  repository: string;
}

export interface HostMergeArgs {
  number: number;
  expectedHeadSha?: string | undefined;
  method?: string | undefined;
}

interface HostLanding {
  commitSha: string;
  mergedAt: Date;
  target: string;
  head: string | null;
}

export type HostMergeResult =
  | ({ kind: 'merged' } & HostLanding)
  | ({ kind: 'already-merged' } & HostLanding)
  | { kind: 'refused'; reason: string; detail: string };

// A tag found on another commit is never moved.
export type HostTagResult =
  | { kind: 'created'; name: string; sha: string }
  | { kind: 'present'; name: string; sha: string }
  | { kind: 'conflict'; name: string; sha: string };

interface SourceHostWords {
  changeRequest: string;
  sigil: string;
  mergeMethods: readonly string[];
}

export interface SourceHost {
  readonly provider: ChangeRequestHost;
  readonly bindingId: string;
  readonly fullName: string;
  readonly host: string;
  readonly words: SourceHostWords;

  readCommit(ref: string): Promise<HostCommit | null>;
  branchHead(branch: string): Promise<string>;
  compare(base: string, head: string): Promise<HostCompare>;
  compareFiles(base: string, head: string): Promise<HostFileCompare>;
  commitFiles(sha: string): Promise<HostCommitFiles>;
  branchContains(branch: string, sha: string): Promise<boolean>;
  sameTree(a: string, b: string): Promise<boolean>;
  readRange(base: string, head: string): Promise<HostRange>;
  readFile(path: string, ref: string, maxBytes: number): Promise<string | { missing: string }>;

  diff(args: { number: number; maxBytes?: number }): Promise<ChangeRequestDiff>;
  checkJobs(args: { checkId: number }): Promise<CheckJobs>;
  checkLog(args: { checkRunId: number; lines?: number }): Promise<CheckLog>;
  lastWorkflowRun(args: { workflow: string; branch: string }): Promise<HostWorkflowRun | null>;
  comment(args: { number: number; body: string }): Promise<WrittenComment>;
  openChangeRequest(args: {
    head: string;
    base: string;
    title: string;
    body?: string;
    draft?: boolean;
  }): Promise<OpenedChangeRequest>;
  requestReview(args: {
    number: number;
    reviewers?: string[];
    teamReviewers?: string[];
  }): Promise<RequestedReview>;
  submitReview(args: {
    number: number;
    event: ReviewEvent;
    body: string;
  }): Promise<SubmittedReview>;
  merge(args: HostMergeArgs): Promise<HostMergeResult>;
  mergeGrantGap?(): Promise<string | null>;
  tagCommit(args: { name: string; sha: string }): Promise<HostTagResult>;

  readChecks(sha: string, opts?: { named?: string }): Promise<HostCheck[]>;
  readChangeRequestChecks(args: {
    number: number;
    headSha: string;
    named?: string;
  }): Promise<HostCheck[]>;
  readChangeRequest(number: number): Promise<ReadChangeRequest>;
  updateChangeRequest(args: {
    number: number;
    title?: string;
    body?: string;
  }): Promise<ReadChangeRequest>;
  // A merged request is refused by name: closing cannot undo a landing.
  closeChangeRequest(args: { number: number }): Promise<ReadChangeRequest>;
}

export interface SourceHostFactory {
  label: string;
  sigil: string;
  hostOf(config: Record<string, unknown>): string;
  reach(args: {
    connectionId: string;
    orgId: string;
    namespace: string;
    repository: string;
    bound: readonly Record<string, unknown>[];
  }): Promise<string | null>;
  build(args: {
    bindingId: string;
    config: Record<string, unknown>;
    secrets: Record<string, unknown>;
    // A sweep (`kernel`) yields the host's rate-limit window to a read someone waits on.
    background?: boolean;
  }): SourceHost;
  listBindings?(projectId: string): Promise<Array<{ provider: string } & Record<string, unknown>>>;
}
