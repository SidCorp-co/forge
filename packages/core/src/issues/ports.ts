// What the issue kernel needs from modules it may not import — its own context's domains, the
// project document, execution, design, release, ecosystem, knowledge and the adapters — declared here
// because a kernel imports only kernels and the platform; the composition root fills each at boot
// (`provideProjectOrg` is the pattern).

import type { verdictsRequiredOf } from '@forge/contracts/delivery-policy';
import type { AdoptionReading } from '@forge/contracts/ecosystem';
import type { FastLaneRefusalCode } from '@forge/contracts/fast-lane';
import type { GatesConfig } from '@forge/contracts/gate-profiles';
import type { CaseLessons } from '@forge/contracts/lessons';
import type { MergeCheckReport } from '@forge/contracts/merge-check';
import type { OutboxActor } from '@forge/contracts/outbox-events';
import type { Approvals } from '@forge/contracts/person-gates';
import type { PolicyRefusalCode } from '@forge/contracts/project-config';
import type {
  AnswerHold,
  AnswerResume,
  QuestionAboutRequest,
  QuestionSubject,
} from '@forge/contracts/questions';
import type { ReleaseHoldView } from '@forge/contracts/releases';
import type { MasterServing } from '@forge/contracts/steward';
import type { JudgedBuild, JudgedBuildIssue } from '@forge/contracts/verdict-identity';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { portSlot } from '../lib/port-slot.js';
import type { Refusal } from '../lib/refusal.js';
import type { KernelActor } from '../lifecycle/index.js';
import type { Actor } from './activity.js';
import type { TransitionActor } from './actor-agency.js';
import type { IssueCriteriaWeighing } from './criteria-weighing.js';
import type { ParkDelivery, ParkDeliveryArgs } from './park-delivery.js';

/** The project document as the issue kernel reads it. */
export interface IssueProjectDocument {
  environments: Record<string, { tier: string }>;
  source: {
    type: 'git' | 'storefront' | 'none';
    storefront?: { provider: string; binding: string };
    /** The repository a git project builds from; whose pattern catalog it reads (`issues/patterns.ts:catalogOf`). */
    git?: { repository: string } | undefined;
  };
  delivery?: Parameters<typeof verdictsRequiredOf>[0];
  plan?: { approval: { required: boolean } } | undefined;
  /** Which steps wait on a person (`@forge/contracts/person-gates`); the issue kernel reads `admit`. */
  approvals?: Approvals | undefined;
  /** The language the project writes the prose it stores in Forge in; absent means `en`. */
  contentLanguage?: string | undefined;
  /** `mergeCheck: 'required'`: a mark asks for a passing merge check (`merge-check.ts`). */
  validation?: { mergeCheck?: 'required' | undefined } | undefined;
  /** `changeRequests: true`: a release is its change requests merged in order (REQ-63). */
  release?:
    | { changeRequests?: boolean | undefined; approval?: { required: boolean } | undefined }
    | undefined;
  /** How tightly Forge gates the project's agents (REQ-76, `@forge/contracts/gate-profiles`). */
  gates?: GatesConfig | undefined;
  productDecider?: { userId: string } | undefined;
}

export type StorefrontDraftReading = (
  | { readonly kind: 'read'; readonly draftVersion: string; readonly workflowCode: string }
  | { readonly kind: 'missing' | 'unreadable'; readonly detail: string }
) & { readonly readAt?: string }; // when it was read (`integrations/types.ts:StorefrontDraftReading`)

export interface HostCommit {
  sha: string;
  message: string;
  committedAt: string | null;
}

/** The repository host as a landing check reads it. */
export interface CommitHost {
  readonly fullName: string;
  readonly provider: string;
  readCommit(sha: string): Promise<HostCommit | null>;
  branchContains(branch: string, sha: string): Promise<boolean>;
  /** A file's text at `ref`, or why there is none (`integrations/source-host/types.ts:SourceHost`). */
  readFile(path: string, ref: string, maxBytes: number): Promise<string | { missing: string }>;
}

export interface RunnerAvailability {
  total: number;
}

export type DispatchGateCode = 'CONTRACT_WAIT_UNSETTLED' | 'PATTERN_REVIEW_PENDING';

export type GateReader = Pick<Tx, 'execute' | 'select'>;

type UsageTotalKey = 'estimatedCost' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens';
type UsageTotalsSelection = Record<
  UsageTotalKey | 'cacheCreationTokens' | 'requests' | 'sampleCount',
  SQL<number>
>;

type UsageTotals = { readonly [K in keyof UsageTotalsSelection]: number };

interface StoredFiles {
  put(key: string, data: Buffer | Uint8Array, mime: string): Promise<{ path: string }>;
  get(path: string): Promise<Buffer>;
  delete(path: string): Promise<void>;
}

/** A question answered on an issue, with what the answer said and did (`questions/answer-outcome.ts`). */
export interface AnsweredQuestion {
  questionId: string;
  answeredAt: string;
  hold: AnswerHold | null;
  resume: AnswerResume | null;
}

type MergeCheckOf = { issueId: string; projectId: string; report: MergeCheckReport };

interface IssuePorts {
  projectCreatorOf: (projectId: string) => Promise<string | null>;
  settleOpenQuestions: (
    tx: Tx,
    args: {
      issueId: string;
      toStatus: IssueStatus;
      voidQuestions?: string | undefined;
      requireNoOpenQuestions?: boolean | undefined;
      by: string;
      actor: KernelActor;
    },
  ) => Promise<{
    code: 'OPEN_QUESTIONS' | 'VOID_REASON_REQUIRED';
    detail: string;
    details: Record<string, unknown>;
  } | null>;
  /** Withdraw the question a park minted, in the move that leaves the park; other questions stay open. */
  withdrawParkQuestions: (
    tx: Tx,
    args: {
      issueId: string;
      toStatus: IssueStatus;
      reason: string | null;
      by: string;
      actor: KernelActor;
      /** The park stays and waits on this instead: a re-point (`park-repoint.ts`), not a move. */
      repointedTo?: string | undefined;
    },
  ) => Promise<string[]>;
  /** Void the steward's open decisions on the issue, in the move that moves it (REQ-68 BC-7). */
  voidStewardDecisionsOnMove: (
    tx: Tx,
    args: {
      item: { kind: 'issue'; id: string };
      fromStatus: string | null;
      toStatus: string;
      reason: string | null;
      by: string;
      actor: KernelActor;
      source: string;
    },
  ) => Promise<string[]>;
  /** Each open question the park the issue stands at asked, with the fact that settles it. */
  openParkWaitsOn: (
    executor: Tx,
    issueId: string,
  ) => Promise<
    Array<{
      questionId: string;
      awaitsDesign: { workflowId: string; revision: number } | null;
      awaitsMerge: { issueId: string } | null;
      blockerKind: 'human' | 'machine' | 'master_or_peer';
      askedOfUserId: string | null;
      waitsOnName: string | null;
    }>
  >;
  readdressParkQuestions: (
    executor: Tx,
    args: {
      issueId: string;
      questionIds: readonly string[];
      blockerKind: 'human' | 'machine' | 'master_or_peer';
      askedOfUserId: string | null;
      waitsOnName: string | null;
    },
  ) => Promise<string[]>;
  holdsOpenHumanQuestion: (issueId: SQLWrapper) => SQL;
  namedAnswererOf: (issueId: SQLWrapper) => SQL;
  personOwesAnAnswer: (executor: Tx, issueId: string) => Promise<boolean>;
  deliverParkQuestion: (args: ParkDeliveryArgs) => Promise<ParkDelivery>;
  askParkQuestion: (
    executor: Tx,
    input: {
      id: string;
      projectId: string;
      issueId: string;
      prompt: string;
      needed?: string | undefined;
      /** The design revision whose decision answers the question (ISS-254); `linkedUnderIssue`, core linked it. */
      awaitsDesign?: { workflowId: string; revision: number } | undefined;
      linkedUnderIssue?: boolean | undefined;
      /** The issue whose merge mark answers the question. */
      awaitsMerge?: { issueId: string } | undefined;
      /** What the question is about (ISS-583), in the ask door's shapes. */
      about?: QuestionAboutRequest | undefined;
      blockerKind?: 'human' | 'machine' | 'master_or_peer' | undefined; // `park-owed.ts:parkOwedBy`
      /** The one member it is asked of (ISS-1863). */
      askedOfUserId?: string | undefined;
      waitsOnName?: string | undefined;
    },
  ) => Promise<{ id: string; steps: Array<{ prompt: string }> }>;
  /** Answer the open questions waiting on this issue's mark, in the stamp's transaction. */
  answerMergeQuestions: (
    executor: Tx,
    args: {
      issueId: string;
      mark: { mergedAt: Date | string | null; commitSha: string | null; landing: string | null };
      actor: OutboxActor | null;
    },
  ) => Promise<string[]>;
  /** The one design revision proposed under the issue still awaiting its approver; refused when several are. */
  pendingDesignOfPark: (
    executor: Tx,
    projectId: string,
    issueId: string,
  ) => Promise<{ workflowId: string; revision: number; flow: string } | null>;
  openAskedQuestionIdsOn: (executor: Tx, issueId: string) => Promise<string[]>;
  /** What the open questions a person owes on the issue are about, each named once (ISS-583). */
  openQuestionSubjectsOn: (issueId: string) => Promise<QuestionSubject[]>;
  /** The question answered most recently on this issue after `after`, with what its answer did (ISS-258). */
  answeredSince: (
    executor: Tx,
    issueId: string,
    after: Date | null,
  ) => Promise<AnsweredQuestion | null>;
  /** `answeredSince` as SQL over a page of issues: a jsonb of the same shape, or null. */
  answeredSinceSql: (issueId: SQLWrapper, after: SQLWrapper) => SQL;
  postIssueNotice: (
    notice: {
      issueId: string;
      authorId: string;
      body: string;
      intent?: 'note' | 'question';
      authorsWords?: boolean;
      /** Where the body's text sat in the caller's request, named by a refusal of it. */
      screenedAt?: string;
    },
    tx?: Tx,
  ) => Promise<{ id: string; body: string; parentId: string | null }>;

  readProjectDocument: (projectId: string) => Promise<{ document: IssueProjectDocument } | null>;
  /** Who criteria are judged by under the project's gate profile (REQ-76 BC-7); null where it declares none. */
  readJudge: (projectId: string) => Promise<VerifiedJudge | null>;
  /** Whether a live master serves the project (`masters/read.ts:masterServingOf`), so a wait on it can read stuck. */
  masterServingOf: (projectId: string) => Promise<MasterServing>;
  projectHasLiveMaster: (projectId: string) => Promise<boolean>;
  changedTracedOf: (
    executor: Pick<Tx, 'execute'>,
    issueIds: readonly string[],
  ) => Promise<Map<string, { code: string; revision: number }[]>>;
  readLandingBranches: (
    projectId: string,
  ) => Promise<{ defaultBranch: string | null; promoted: string | null; promotes: string[] }>;
  /** Settles a change-request release whose merges and marks are all in (`change-request-settle.ts`). */
  settleChangeRequestRelease: (runId: string, by: TransitionActor) => Promise<{ settled: boolean }>;
  issueRefPattern: (prefixes: readonly string[]) => RegExp;
  declaredIssueSeqs: (message: string, pattern: RegExp, baseBranch: string) => number[];
  subjectOf: (message: string) => string;
  /** Whether a merged issue's work is on production, from Forge's release records (`pipeline/live-reach.ts`). */
  liveReachForIssue: (issue: {
    id: string;
    projectId: string;
    status: string;
    mergedAt: Date | string | null;
    mergedCommitSha: string | null;
  }) => Promise<object | null>;
  /** The build a verdict on the issue defaults to (`release-batch/judged-build.ts`). */
  judgedBuildOf: (issue: JudgedBuildIssue) => Promise<JudgedBuild>;
  /** Each criterion weighed as the gate that will decide the issue weighs it
   *  (`release-batch/criteria-weighing.ts`). */
  criteriaWeighingOf: (issue: { id: string; projectId: string }) => Promise<IssueCriteriaWeighing>;
  /** Where the project declares no production environment, the build a verdict on the issue counts
   *  at (`release-batch/judged-build.ts:unobservedBuildOf`); null where it declares one, or nothing. */
  unobservedBuildOf: (issue: { id: string; projectId: string }) => Promise<JudgedBuild | null>;
  /** The versions of the shipped releases at a whole commit that carry the issue
   *  (`release-batch/shipped-releases.ts:releasesCarryingAt`); empty where none does. */
  releasesCarryingAt: (issue: { id: string; projectId: string }, sha: string) => Promise<string[]>;
  /** On a change-request project, each issue's head through the one predicate
   *  (`release-batch/landed-build.ts:deliveryHeadsOf`); null on any other project. */
  deliveryHeadsOf: (
    projectId: string,
    issueIds: readonly string[],
  ) => Promise<Map<string, { sha: string | null; branch: string | null; basis: string }> | null>;

  getLoopThresholds: () => { queueMs: number; heartbeatMs: number; ackMs: number };
  extractStageStatus: (payload: unknown) => string | null;
  freshRunnerAvailability: (projectId: string) => Promise<RunnerAvailability>;
  usageSessionMatch: (target: SQL) => SQL;
  usageTotalsSelection: () => UsageTotalsSelection;
  emptyUsageTotals: UsageTotals;
  fireOfCaller: (caller: {
    deviceId: string | null;
    boundProjectId: string | null;
  }) => Promise<string | null>;
  /** The chat door a credential was minted for, or null for any other (`agent-sessions/chat-door.ts`). */
  chatDoorOfToken: (
    tokenId: string,
  ) => Promise<{ door: 'assistant-turn' | 'box-session' | 'agreement' } | null>;
  issueDeleteRefusal: (issue: {
    id: string;
    projectId: string;
    issSeq: number;
  }) => Promise<Refusal | null>;

  buildsWorkflowOf: (issueId: string) => Promise<unknown>;
  /** The newest approved version of the provider's contract at or above `minVersion` in its own scheme; null while none is. */
  settlingContractVersion: (
    executor: Tx,
    providerProjectId: string,
    contractSlug: string,
    minVersion: string,
  ) => Promise<string | null>;
  proposesWorkflowsOf: (issueId: string) => Promise<object[]>;
  requirementOfIssue: (issueId: string) => Promise<object | null>;
  /** The issue's requirement and its criterion wordings, which a `(REQ-n BC-m)` trace resolves against. */
  traceWordingsOf: (
    tx: Tx,
    issueId: string,
  ) => Promise<{
    requirement: { seq: number; revision: number | null; current: number | null } | null;
    wordings: {
      id: string;
      code: string;
      body: string;
      sinceRevision: number;
      retiredRevision: number | null;
    }[];
  }>;
  /** Of these traced wordings, each of the issue's own requirement whose BC is still held, by `REQ-n BC-m`. */
  tracedCodesOf: (tx: Tx, issueId: string, ids: readonly string[]) => Promise<Map<string, string>>;
  /** The release that shipped the issue, by version and when; null while none has. */
  shippedReleaseOf: (
    projectId: string,
    issueId: string,
  ) => Promise<{ version: string; at: string } | null>;
  /** The hold the automatic release keeps on each row still waiting unclaimed at its gate, by id. */
  releaseHoldsOf: (issueIds: readonly string[]) => Promise<Map<string, ReleaseHoldView>>;
  /** On a project with no production environment, the landing that closed the issue; null where none did. */
  landedRecordOf: (
    issueId: string,
  ) => Promise<{ branch: string; commit: string | null; at: string } | null>;
  plannedRevisionFor: (
    tx: Tx,
    issueId: string,
    plan: string | null,
  ) => Promise<{ plannedRevision: number | null } | null>;
  approvalRequired: (projectId: string) => Promise<boolean>;
  approvalAskedSql: (runId: SQLWrapper) => SQL;
  releaseApproversWaited: (projectId: string) => Promise<string[] | null>;
  /** The project's policy read once: the refusal a dispatch at a status would meet, or null. */
  policyGapsOf: (
    projectId: string,
  ) => Promise<(status: string) => { code: PolicyRefusalCode; detail: string } | null>;
  contractDrift: (
    issue: {
      projectId: string;
      description: string | null;
      plan: string | null;
      acceptanceCriteria: string | null;
    },
    landed: readonly string[],
  ) => Promise<{ code: 'CONTRACT_DRIFT' | 'CONTRACT_LANDING_UNNAMED'; detail: string } | null>;
  contractLag: (projectId: string, commit: string, issueId: string) => Promise<Refusal | null>;
  /** Why `contract` (`<project>/<contract>`) is no contract the project publishes or consumes, or null. */
  contractAboutRefusal: (projectId: string, contract: string) => Promise<string | null>;
  /** The adoption record each named version is, read off the project's interface and links (REQ-5 BC-17). */
  adoptionRecord: (projectId: string, refs: readonly string[]) => Promise<AdoptionReading>;

  guideRef: (slug: 'pipeline-and-issue-lifecycle') => string;
  deleteMemory: (projectId: string, source: 'issue', sourceRef: string) => Promise<number>;

  getStorage: () => StoredFiles;
  isEnoent: (err: unknown) => boolean;
  resolveSourceHost: (projectId: string, as: 'kernel') => Promise<CommitHost>;
  isSourceHostUnavailable: (err: unknown) => err is Error;
  readStorefrontDrafts: (args: {
    provider: string;
    binding: string;
    workflowIds: readonly string[];
  }) => Promise<Map<string, StorefrontDraftReading>>;
  /** The issue's step handoffs, oldest first. */
  handoffContextsOf: (
    projectId: string,
    issueId: string,
  ) => Promise<
    Array<{
      id: string;
      step: string | null;
      attempt: number;
      pipelineRunId: string;
      payload: unknown;
      createdAt: Date;
      updatedAt: Date;
    }>
  >;
  closeOpenRunForIssue: (
    issueId: string,
    outcome: 'completed' | 'cancelled',
  ) => Promise<'settled' | 'deferred'>;
  triggerPipelineStepManual: (args: {
    projectId: string;
    issueId: string;
    status: IssueStatus;
    actor: Actor;
    reason: Record<string, unknown>;
  }) => Promise<{ startedAt: string }>;
  /**
   * Keep a failing verdict's reason as a correction a lesson learns from, in the verdict's own
   * transaction (`lessons/index.ts:recordCorrection`, REQ-50 BC-1); a domain the kernel may not import.
   */
  keepCorrection: (
    tx: Tx,
    input: {
      projectId: string;
      source: 'verdict_failed';
      sourceRef: string;
      item: { kind: 'issue'; id: string; key: string; title: string | null };
      areaId: string | null;
      reason: string;
      by: { userId: string | null; agency: 'human' | 'agent' };
    },
  ) => Promise<string | null>;
  lessonsForCase: (input: { projectId: string; key: string; text: string }) => Promise<CaseLessons>;
  /** Why a fast-lane merge check may not stand for this issue, or null (`fast-lane/index.ts`, REQ-39 BC-7). */
  fastLaneMergeRefusal: (
    args: MergeCheckOf,
  ) => Promise<{ code: FastLaneRefusalCode; path: string; detail: string } | null>;
  /**
   * A passing check's rating and cleanup debt, kept in its transaction (`cleanup/index.ts`, REQ-79),
   * answering the id of each of the report's `debts` in its order, for the record to name.
   */
  recordMergeCheckCleanup: (tx: Tx, args: MergeCheckOf & { actor: Actor }) => Promise<string[]>;
}

const slot = portSlot<IssuePorts>('issues', 'provideIssuePorts');
export const provideIssuePorts = slot.provide;
const issuePorts = slot.get;
const { port } = slot;

export const projectCreatorOf = port('projectCreatorOf');

export const settleOpenQuestions = port('settleOpenQuestions');
export const masterServingOf = port('masterServingOf');
export const projectHasLiveMaster = port('projectHasLiveMaster');
export const withdrawParkQuestions = port('withdrawParkQuestions');
export const voidStewardDecisionsOnMove = port('voidStewardDecisionsOnMove');
export const openParkWaitsOn = port('openParkWaitsOn');
export const readdressParkQuestions = port('readdressParkQuestions');
export const holdsOpenHumanQuestion = port('holdsOpenHumanQuestion');
export const namedAnswererOf = port('namedAnswererOf');
export const personOwesAnAnswer = port('personOwesAnAnswer');
export const deliverParkQuestion = port('deliverParkQuestion');
export const askParkQuestion = port('askParkQuestion');
export const pendingDesignOfPark = port('pendingDesignOfPark');
export const answerMergeQuestions = port('answerMergeQuestions');
export const openAskedQuestionIdsOn = port('openAskedQuestionIdsOn');
export const openQuestionSubjectsOn = port('openQuestionSubjectsOn');
export const answeredSince = port('answeredSince');
export const answeredSinceSql = port('answeredSinceSql');
export const postIssueNotice = port('postIssueNotice');
export const keepCorrection = port('keepCorrection');

export const readProjectDocument = port('readProjectDocument');
export const readJudge = port('readJudge');
export const changedTracedOf = port('changedTracedOf');
export const readLandingBranches = port('readLandingBranches');
export const settleChangeRequestRelease = port('settleChangeRequestRelease');
export const issueRefPattern = port('issueRefPattern');
export const declaredIssueSeqs = port('declaredIssueSeqs');
export const subjectOf = port('subjectOf');
export const liveReachOfIssue = port('liveReachForIssue');
export const judgedBuildOf = port('judgedBuildOf');
export const criteriaWeighingOf = port('criteriaWeighingOf');
export const unobservedBuildOf = port('unobservedBuildOf');
export const releasesCarryingAt = port('releasesCarryingAt');
export const deliveryHeadsOf = port('deliveryHeadsOf');

export const getLoopThresholds = port('getLoopThresholds');
export const extractStageStatus = port('extractStageStatus');
export const freshRunnerAvailability = port('freshRunnerAvailability');
export const usageSessionMatch = port('usageSessionMatch');
export const usageTotalsSelection = port('usageTotalsSelection');
export const emptyUsageTotals = (): UsageTotals => issuePorts().emptyUsageTotals;
export const fireOfCaller = port('fireOfCaller');
export const chatDoorOfToken = port('chatDoorOfToken');
export const issueDeleteRefusal = port('issueDeleteRefusal');

export const buildsWorkflowOf = port('buildsWorkflowOf');
export const settlingContractVersion = port('settlingContractVersion');
export const proposesWorkflowsOf = port('proposesWorkflowsOf');
export const requirementOfIssue = port('requirementOfIssue');
export const traceWordingsOf = port('traceWordingsOf');
export const tracedCodesOf = port('tracedCodesOf');
export const shippedReleaseOf = port('shippedReleaseOf');
export const releaseHoldsOf = port('releaseHoldsOf');
export const landedRecordOf = port('landedRecordOf');
export const plannedRevisionFor = port('plannedRevisionFor');
export const approvalRequired = port('approvalRequired');
export const approvalAskedSql = port('approvalAskedSql');
export const releaseApproversWaited = port('releaseApproversWaited');
export const policyGapsOf = port('policyGapsOf');
export const contractDrift = port('contractDrift');
export const contractLag = port('contractLag');
export const contractAboutRefusal = port('contractAboutRefusal');
export const adoptionRecord = port('adoptionRecord');

export const guideRef = port('guideRef');
export const deleteMemory = port('deleteMemory');

export const getStorage = port('getStorage');
export const isEnoent = port('isEnoent');
export const resolveSourceHost = port('resolveSourceHost');
export const isSourceHostUnavailable = port('isSourceHostUnavailable');
export const readStorefrontDrafts = port('readStorefrontDrafts');
export const handoffContextsOf = port('handoffContextsOf');
export const closeOpenRunForIssue = port('closeOpenRunForIssue');
export const triggerPipelineStepManual = port('triggerPipelineStepManual');
export const fastLaneMergeRefusal = port('fastLaneMergeRefusal');
export const lessonsForCase = port('lessonsForCase');
export const recordMergeCheckCleanup = port('recordMergeCheckCleanup');
