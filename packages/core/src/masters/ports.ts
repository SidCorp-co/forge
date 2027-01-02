import type { FeedbackConfirmWaitMetView } from '@forge/contracts/feedback';
import type { GateProfile, ResolvedGate } from '@forge/contracts/gate-profiles';
import type { MasterMode } from '@forge/contracts/master-mode';
import type { AnswerResume } from '@forge/contracts/questions';
import type { ReleaseNamer } from '@forge/contracts/release-naming';
import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import type { StandingSubject, StandingSubjectKind } from '@forge/contracts/steward';
import { portSlot } from '../lib/port-slot.js';

export interface StoppedDeployOwed {
  environment: string;
  bindingId: string;
  openedAt: string;
  failures: number;
  failure: string;
  closes: string;
}

export interface ReleaseRunEndedOwed {
  runId: string;
  version: string;
  endedAt: string;
  code: string;
  detail: string;
  step: string | null;
}

export interface IssueHold {
  decision: string | null;
  why: string;
  until: string | null;
  condition: string | null;
  by: string | null;
  watch?: EventWatched[];
  heldSince?: string | null;
  read?: boolean;
}

export interface ReleaseWatched {
  version: string;
  state: string;
  open: boolean;
}

export type HeldEventKind =
  | 'question'
  | 'case'
  | 'variable'
  | 'secret'
  | 'merge'
  | 'branch'
  | 'issue';
export type HeldEvents = Record<HeldEventKind, string[]>;

export interface EventWatched {
  what: string;
  state: string;
  open: boolean;
  said?: string;
  unread?: string;
}

export interface UnhandledRoomMessages {
  roomId: string;
  rid: string;
  code: string;
  count: number;
  lastAt: string;
  threads?: string[];
  /** Set where this is a history read that could not run, never a message nobody answered. */
  check?: { answered: string; putRight?: string };
}

export interface CaseOwed {
  id: string;
  projectId: string;
  title: string;
  why: 'waiting' | 'follow_up' | 'stalled';
  due: boolean;
  messages: number;
  sinceMs: number;
}

export interface CaseUntold {
  id: string;
  title: string;
  rid: string;
  thread: string;
  message: string;
}

interface PushedTreePoint {
  node: string;
  kind: string;
  state: string;
  statement: string;
  fields?: Record<string, string | number | boolean>;
}

export interface PushedRoomContext {
  readAt?: string;
  posts: {
    by: string;
    name?: string;
    project?: string;
    at: string;
    text: string;
    message?: string;
    images?: { name: string; mime: string; ref: string }[];
    imagesOmitted?: number;
    files?: { n: number; name: string; mime: string; size?: number }[];
    filesOmitted?: number;
    tree?: { conversation: string; message: string; placed: boolean };
    claimedBy?: string;
  }[];
  treeDoor?: string;
  tree?: {
    conversation: string;
    messages: {
      message: string;
      path: PushedTreePoint[];
      details: PushedTreePoint[];
      nextStep: string;
    }[];
    unplaced: string[];
    openAsks: {
      ask: string;
      person: string;
      subject: string;
      asked: string;
      since: string;
      sent: boolean;
    }[];
    decisions: { decision: string; by: string; subject: string; decided: string; at: string }[];
    leftOut?: { openAsks: number; decisions: number };
  };
  linked: {
    key: string;
    title: string;
    kind: 'feedback' | 'issue';
    status: string | null;
    files: { id: string; name: string; attachedAt: string }[];
  }[];
  decisions: { item: string; key: string; value: string; by: string; at: string }[];
}

export interface PersonQuestionOwed {
  id: string;
  on: string | null;
  facts: {
    ageHours: number;
    duplicateOf: string | null;
    owedBy: 'person' | 'master_or_peer' | 'machine';
    namedDecider: boolean;
    onIssue: boolean;
    heardSince: number | null;
    posts: { at: string; rid: string; thread: string; messageId: string }[];
    answeredOnRecord: { by: 'question' | 'decision' | 'issue'; ref: string; at: string } | null;
    asked: {
      at: string;
      rid: string;
      thread: string;
      messageId: string | null;
      to: string | null;
      ask?: string;
      replied: boolean;
      reply?: { message: string; by: string | null };
      keptAgainst?: string[];
    } | null;
    notAnAsk?: boolean;
  };
}

export interface RoomAskOwed {
  id: string;
  rid: string;
  thread: string;
  question: string;
  sinceMs: number;
  promise?: true;
  /** Core woke the masters of the projects the binding names; who answers first is their convention. `edit`: a later version of a message already heard. */
  heard?: {
    author: string | null;
    messageId: string | null;
    edit: boolean;
    basis?: 'only' | 'thread' | 'named' | 'clarifier' | 'placed' | 'reconstructed';
    pushed?: PushedRoomContext;
    statusDue?: true;
    /** Set where it waited past 2 hours: core never drops it, and says it is overdue. */
    overdue?: true;
    core?: true;
    asked?: { at: string; messageId: string | null; sinceMs: number; noAnswer?: true };
    answeredBy?: { project: string; at: string };
    claimedBy?: string[];
    undeliverable?: string;
  };
}

export interface RequestSlipOwed {
  id: string;
  rid: string;
  thread: string;
  at: string;
  messageId?: string | null;
  author?: string | null;
  text?: string;
  slips: ('no-reaction-in-10-min' | 'no-result-yet' | 'more-than-one-result')[];
}

export interface ProductDebtOwed {
  day: string;
  total: number;
  figures: string;
}

export interface OwnerWaitOwed {
  wait: string;
  ask: string;
  link: string;
  since: string;
  owes: string[];
  surfaced: { row: string; rid: string; thread: string; at: string };
  raisedAt: string | null;
  raisedBy?: string | null;
}

export interface StaleWorkOwed {
  issueId: string;
  key: string;
  status: string;
  hours: number;
  lastActivityAt: string;
  holder: string;
  heldUntil?: string | null;
  parkUnasked?: boolean;
}

/** A row waiting on a named person nobody asked (REQ-130 BC-8): the rule it names is `person-wait-unasked`. */
export interface UnaskedWaitOwed {
  profile?: GateProfile | undefined;
  issueId: string;
  key: string;
  status: string;
  who: string;
  hours: number;
  since: string;
  rule: string;
}

/** A slot left free beside the queue past 10 minutes (REQ-148 BC-2): `since` is when the count last moved. */
export interface SlotShortfallOwed {
  live: number;
  max: number;
  queued: number;
  counts: 'builders' | 'slots';
  since: string;
  minutes: number;
}

export interface IdleOwed {
  idleSince: string;
  minutes: number;
  top: { issueId: string; key: string; title: string | null; hold?: IssueHold };
}

export interface ParkAnswerOwed {
  issueId: string;
  key: string;
  questionIds: string[];
  parkedAt: string;
  lastCommentAt: string;
  comments: number;
  held?: boolean;
}

export interface RuleFindingOwed {
  slug: string;
  firstSeen: string;
}

export interface ReleaseMergeOwed {
  runId: string;
  version: string | null;
  next: { label: string; number: number; issueId: string; issueKey: string };
  merged: number;
  total: number;
}

export interface AgentConfirmOwed {
  key: string;
  feedbackId: string;
  reporter: string;
  itemProjectId: string;
  home: boolean;
  reportedFrom: string;
  waitEnded: 'met' | 'withdrawn' | 'lapsed' | null;
  waitMet: FeedbackConfirmWaitMetView | null;
}

export interface LiveCheckOwed {
  version: string;
  issueId: string;
  key: string;
  unreached?: string[];
  judgedAt?: string;
  build?: string;
  onBox?: string;
}

export type LiveCheckWait =
  | { kind: 'no_testing_profile'; environment: string | null }
  | { kind: 'question' }
  | { kind: 'skipped'; missing: string[] };

export interface LiveCheckWaiting extends LiveCheckOwed {
  waits: LiveCheckWait;
}

export interface JudgingEnvironmentRead {
  name: string;
  testing: string | null;
  boxLogins?: { name: string; role: string; box: string; path: string }[];
}

export interface ReleaseActOwed {
  version: string;
  key: string;
  act: string;
}

export interface ReleaseActHeld extends ReleaseActOwed {
  condition: string;
}

export interface StandingActOwed {
  subject: StandingSubject;
  key: string;
  act: string;
}

export interface MarkOwed {
  issueId: string;
  key: string;
  number: number;
  commit: string;
}

export interface FilingOwed {
  number: number;
  commit: string;
  title: string;
  url: string | null;
}

export interface FilingRecordOwed {
  issueId: string;
  key: string;
  number: number;
  commit: string;
  release: string | null;
}

export interface ReviewOwed {
  issueId: string;
  key: string;
  status: 'in_progress' | 'awaiting_release';
  criteria: number[];
}

export interface ReleaseHoldOwed {
  issueId: string;
  key: string;
  code: string;
  waitingFor: string;
  hold?: IssueHold;
  closed?: boolean;
}

export interface DesignApprovalOwed {
  workflowId: string;
  flow: string;
  revision: number;
}

export interface WaitingRequest {
  kind: 'issue' | 'requirement';
  key: string;
}

export interface StewardAsk {
  actId: string;
  ask: string;
  subject: { kind: StandingSubjectKind; key: string };
  answeredOn: { kind: StandingSubjectKind; key: string }[];
}

/** What the owner-waits part keeps between its reads; opaque here, owned by the reader that fills it. */
export interface OwnerWaitsKeep {
  waits?: Promise<unknown>;
}

export interface MastersPorts {
  channelOwed(projectId: string): Promise<{
    documents: { id: string; number: string | null }[];
    builderRuns: { id: string; ecosystem: string }[];
  }>;
  openBuilderRunIds(projectId: string): Promise<string[]>;
  breakdownsOwed(projectId: string): Promise<{ key: string; overdue: boolean }[]>;
  revisionsOwed(projectId: string): Promise<{ key: string; revision: number }[]>;
  triagesOwed(projectId: string): Promise<{ key: string; proposed: string | null }[]>;
  /** `accept` where an account the master acts as holds what the accept door checks, else `route`, else null: the item waits on whoever can. */
  proposedTriageAct(projectId: string): Promise<'accept' | 'route' | null>;
  confirmsOwed(projectId: string): Promise<AgentConfirmOwed[]>;
  designsOwed(projectId: string): Promise<{ workflowId: string; flow: string; revision: number }[]>;
  designApprovalsOwed(projectId: string): Promise<DesignApprovalOwed[]>;
  releaseNotesOwed(projectId: string): Promise<{ issueId: string; key: string }[]>;
  releaseNotesWarned(
    projectId: string,
    language: string,
  ): Promise<{ issueId: string; key: string; release: string | null; problems: string[] }[]>;
  releasesUnnamed(projectId: string): Promise<{ version: string }[]>;
  releaseNamer(projectId: string): Promise<ReleaseNamer>;
  releaseMergesOwed(projectId: string): Promise<ReleaseMergeOwed[]>;
  releaseActsOwed(projectId: string): Promise<ReleaseActOwed[]>;
  offerReleaseRosters?(projectId: string): Promise<void>;
  releaseActsHeld?(projectId: string): Promise<ReleaseActHeld[]>;
  masterStandingsOwed(projectId: string): Promise<{
    acts: StandingActOwed[];
    heldIssues: ReadonlySet<string>;
    holds: ReadonlyMap<string, IssueHold>;
  }>;
  releaseApprovalsOwed(
    projectId: string,
  ): Promise<{ runId: string; version: string | null; namesNoEnvironment?: boolean }[]>;
  releasesNamed?(projectId: string, versions: readonly string[]): Promise<ReleaseWatched[]>;
  eventsNamed?(projectId: string, named: HeldEvents, now: Date): Promise<EventWatched[]>;
  answersSince(
    projectId: string,
    after: Date,
  ): Promise<{ issueKey: string; questionId: string; outcome: AnswerResume | null }[]>;
  contentLanguageOf(projectId: string): Promise<string>;
  stewardAsks(projectId: string): Promise<StewardAsk[]>;
  questionsOwed(
    projectId: string,
  ): Promise<{ id: string; on: string | null; waitsOn?: string | null }[]>;
  /** Open questions a person owes, with their facts (ISS-2228); absent on a port that reads none. */
  personQuestionsOwed?(projectId: string): Promise<PersonQuestionOwed[]>;
  landedWorkOwed(projectId: string): Promise<
    {
      issueId: string;
      key: string;
      commit: string | null;
      mergedAt: string;
      status: 'in_progress' | 'open';
      recordBy?: string;
    }[]
  >;
  wedgedWorkOwed(projectId: string): Promise<{ issueId: string; key: string; since: string }[]>;
  /** Merges the host reported that no Forge record carries; Forge writes neither the mark nor the issue. */
  mergesOwed(
    projectId: string,
  ): Promise<{ marks: MarkOwed[]; filings: FilingOwed[]; recordings: FilingRecordOwed[] }>;
  breakdownsHeldBySteward(projectId: string): Promise<string[]>;
  masterGate(projectId: string): Promise<ResolvedGate>;
  masterMode(projectId: string): Promise<MasterMode>;
  requestsWaiting(projectId: string): Promise<WaitingRequest[]>;
  draftCarriersWaiting(projectId: string): Promise<{ key: string }[]>;
  intakeFailuresOwed(projectId: string): Promise<{ key: string; code: string }[]>;
  unhandledRoomMessagesOwed?(projectId: string): Promise<UnhandledRoomMessages[]>;
  casesOwed?(projectId: string): Promise<CaseOwed[]>;
  casesUntoldOwed?(projectId: string): Promise<CaseUntold[]>;
  roomAsksOwed?(projectId: string, signal?: AbortSignal): Promise<RoomAskOwed[]>;
  requestSlipsOwed?(projectId: string): Promise<RequestSlipOwed[]>;
  productDebtOwed?(projectId: string): Promise<ProductDebtOwed[]>;
  ownerWaitsOwed?(projectId: string, keep?: OwnerWaitsKeep): Promise<OwnerWaitOwed[]>;
  parkAnswersOwed?(projectId: string): Promise<ParkAnswerOwed[]>;
  staleWorkOwed?(projectId: string): Promise<StaleWorkOwed[]>;
  unaskedWaitsOwed?(projectId: string): Promise<UnaskedWaitOwed[]>;
  idleStretch?(projectId: string): Promise<Pick<IdleOwed, 'idleSince' | 'minutes'> | null>;
  slotShortfallOwed?(
    deviceId: string,
    projectId: string,
    queued: number,
  ): Promise<SlotShortfallOwed[]>;
  ruleFindingsOwed?(projectId: string): Promise<RuleFindingOwed[]>;
  stoppedDeploysOwed?(projectId: string): Promise<StoppedDeployOwed[]>;
  releaseRunsEndedOwed?(projectId: string, since: Date): Promise<ReleaseRunEndedOwed[]>;
  reviewsOwed(projectId: string): Promise<ReviewOwed[]>;
  liveChecksOwed(projectId: string): Promise<{
    checks: LiveCheckOwed[];
    judging: JudgingEnvironmentRead | null;
    questioned: string[];
  }>;
  releaseHoldsOwed(projectId: string): Promise<ReleaseHoldOwed[]>;
  endedRunHolds(projectId: string): Promise<ReleaseEndedRunHold[]>;
  replyMetricsLine(projectId: string, since: Date, until: Date): Promise<string>;
}

const slot = portSlot<MastersPorts>('masters', 'provideMastersPorts');
export const provideMastersPorts = slot.provide;
export const mastersPorts = slot.get;
