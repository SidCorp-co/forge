import type { FeedbackConfirmWaitMetView } from '@forge/contracts/feedback';
import type { ResolvedGate } from '@forge/contracts/gate-profiles';
import type { MasterMode } from '@forge/contracts/master-mode';
import type { AnswerResume } from '@forge/contracts/questions';
import type { ReleaseNamer } from '@forge/contracts/release-naming';
import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import type { StandingSubject, StandingSubjectKind } from '@forge/contracts/steward';
import { portSlot } from '../lib/port-slot.js';

/** The decision holding an issue: what it says, why, and what ends it (`standing/master-owed.ts:IssueHold`). */
export interface IssueHold {
  decision: string | null;
  why: string;
  until: string | null;
  condition: string | null;
  /** Who recorded it, as `<actor type>:<actor id>`; null where the read did not carry it. */
  by: string | null;
}

/**
 * Member messages one room could not take, for one cause (ISS-1046), or dropped with no turn taking
 * them (`HELD_TOO_LONG`, ISS-1417), with the threads they wait in where known.
 */
export interface UnhandledRoomMessages {
  rid: string;
  code: string;
  count: number;
  lastAt: string;
  threads?: string[];
}

/** A case waiting on this master, or past a follow-up time it holds (ISS-1536 phase 3, `masters/owed-cases.ts`). */
export interface CaseOwed {
  id: string;
  projectId: string;
  title: string;
  why: 'waiting' | 'follow_up';
  due: boolean;
  messages: number;
  sinceMs: number;
}

interface PushedTreePoint {
  node: string;
  kind: string;
  state: string;
  statement: string;
  fields?: Record<string, string | number | boolean>;
}

/** What a voiced master is handed with a room message (`support/master-voice-push.ts`): its thread's turns, linked records with files, and recorded decisions. */
export interface PushedRoomContext {
  posts: {
    by: string;
    name?: string;
    project?: string;
    at: string;
    text: string;
    message?: string;
    images?: { name: string; mime: string; ref: string }[];
    imagesOmitted?: number;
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

/** A direct question a room session put to this master, still unanswered (ISS-1678, `masters/owed-room-asks.ts`). */
export interface RoomAskOwed {
  id: string;
  rid: string;
  thread: string;
  question: string;
  sinceMs: number;
  /**
   * Set where this is a promise the master made in a room thread and no delivered post has kept
   * (ISS-1885, `support/master-promise.ts`): `question` holds what it promised, `sinceMs` the time past its due.
   */
  promise?: true;
  /**
   * Set where this is a member's message in a room this project's master voices (ISS-1885): core woke
   * the masters of the projects the binding names, and each reads it; who answers first is their convention.
   * `edit` where it is a later version of a message already heard.
   */
  heard?: {
    author: string | null;
    messageId: string | null;
    edit: boolean;
    /** Why core chose this master (`support/master-voice-reach.ts`); absent on a message recorded before it was kept. */
    basis?: 'only' | 'thread' | 'named' | 'clarifier' | 'placed';
    /** The context pushed with the message, so no pull stands between the master and the thread (ISS-1885). */
    pushed?: PushedRoomContext;
    /** Set where the message waited past 10 minutes with no post in its thread: a status line is due (ISS-1885, BC-6). */
    statusDue?: true;
    /** Set where it waited past 2 hours: core never drops it, and says it is overdue. */
    overdue?: true;
    /** Set where this is a fact core recorded for the thread, not a member's message. */
    core?: true;
    /** Set where the master already asked the person about it and neither an answer nor the reminder time has come (ISS-1985). */
    asked?: { at: string; messageId: string | null; sinceMs: number; noAnswer?: true };
  };
}

/** An unblocked issue silent for 12 hours or more (`issues/stale.ts`, REQ-130 BC-2), owed a move by the master. */
export interface StaleWorkOwed {
  issueId: string;
  key: string;
  status: string;
  hours: number;
  /** ISO 8601 of its last move or comment: a new one is a new stretch. */
  lastActivityAt: string;
  holder: string;
}

export interface IdleOwed {
  idleSince: string;
  minutes: number;
  top: { issueId: string; key: string; title: string | null; hold?: IssueHold };
}

/** A park holding an open question with a comment written since it began (`issues/park-answer-landed.ts`, REQ-130 BC-3). */
export interface ParkAnswerOwed {
  issueId: string;
  key: string;
  questionIds: string[];
  parkedAt: string;
  lastCommentAt: string;
  comments: number;
  /** The question was answered `stillWaits`: no open question, the park is kept by that hold. */
  held?: boolean;
}

/** A rule the daily run found with no spec card, still standing (ISS-1539, `masters/owed-rules.ts`). */
export interface RuleFindingOwed {
  slug: string;
  firstSeen: string;
}

/** The next merge an accepted change-request release waits on (`release-batch/merges-owed.ts`). */
export interface ReleaseMergeOwed {
  runId: string;
  version: string | null;
  next: { label: string; number: number; issueId: string; issueKey: string };
  merged: number;
  total: number;
}

/** A shipped feedback item an agent of this project reported, owing its confirm (`feedback/owed-verify.ts`). */
export interface AgentConfirmOwed {
  key: string;
  feedbackId: string;
  reporter: string;
  itemProjectId: string;
  home: boolean;
  /** The project its agent reported it from: the master owed the confirm is this one's. */
  reportedFrom: string;
  /** A wait set on its confirm that ended, and how (ISS-902): named again with it. */
  waitEnded: 'met' | 'withdrawn' | 'lapsed' | null;
  /** The room message that ended it (ISS-1038): which, where, by whom, when, and its words. */
  waitMet: FeedbackConfirmWaitMetView | null;
}

/** An issue the project's latest shipped release closed, owing its live verdict (`owed-live-checks.ts`, ISS-1200). */
export interface LiveCheckOwed {
  version: string;
  issueId: string;
  key: string;
  /** What its skips name missing, where every criterion still open was skipped at the build (ISS-1218). */
  unreached?: string[];
}

/**
 * Why no judge can get in to take a live check (FB-611): the environment judged on names no testing
 * profile (`environment` null where the project names none to judge on), or a person owes an open
 * question on the issue.
 */
export type LiveCheckWait =
  | { kind: 'no_testing_profile'; environment: string | null }
  | { kind: 'question' }
  /** ISS-1218: every criterion still open was recorded skipped at the build, each naming what is missing. */
  | { kind: 'skipped'; missing: string[] };

/** A live check that waits on a person, never on the master: no master work, said as a wait. */
export interface LiveCheckWaiting extends LiveCheckOwed {
  waits: LiveCheckWait;
}

/** The environment released work is judged on and the testing profile it names (`project-config/judged-environment.ts`). */
export interface JudgingEnvironmentRead {
  name: string;
  testing: string | null;
}

/** A release act its release's standing names the master for, whatever the act (`release-batch/master-owed-acts.ts`). */
export interface ReleaseActOwed {
  version: string;
  /** The said key of the act its wait names: the act's identity. */
  key: string;
  /** The act as the release page says it. */
  act: string;
}

/**
 * An act an open issue's, requirement's, feedback item's or workflow's standing names the master for
 * (`standing/master-owed.ts`, ISS-1278), read by the same test as a release's.
 */
export interface StandingActOwed {
  subject: StandingSubject;
  /** The said key of the act its wait names: the act's identity. */
  key: string;
  /** The act as the item's page says it. */
  act: string;
}

/** A merged change request delivering an issue that holds no merged mark (`issues/owed-merges.ts`). */
export interface MarkOwed {
  issueId: string;
  key: string;
  number: number;
  commit: string;
}

/** A merge into the default branch delivering no issue, owed its filing (REQ-76 BC-8, ISS-774). */
export interface FilingOwed {
  number: number;
  commit: string;
  title: string;
  url: string | null;
}

/**
 * A draft filed for an owed merge and marked at it, owed its record on the shipped release holding
 * that merge (ISS-774): no cut claims a draft.
 */
export interface FilingRecordOwed {
  issueId: string;
  key: string;
  number: number;
  commit: string;
  /** The oldest shipped release cut after the merge landed, which the record checks; null while none has shipped. */
  release: string | null;
}

/**
 * An issue waiting on the project's independent judge, at `in_progress` on its test step or at
 * `awaiting_release`, with the criteria the verified rule does not hold proven (`issues/reviews-owed.ts`).
 */
export interface ReviewOwed {
  issueId: string;
  key: string;
  status: 'in_progress' | 'awaiting_release';
  criteria: number[];
}

/**
 * A standing release hold on a waiting issue whose act is the master's (ISS-888,
 * `release-batch/agent-owed-holds.ts:agentOwedHolds`): owed by the agent, and not one the release clears itself.
 */
export interface ReleaseHoldOwed {
  issueId: string;
  key: string;
  code: string;
  waitingFor: string;
}

/** A proposed design the master decides, at the revision waiting (`workflows/owed-designs.ts:owedDesignApprovals`). */
export interface DesignApprovalOwed {
  workflowId: string;
  flow: string;
  revision: number;
}

/** A request a person left waiting: a draft issue they filed, or a draft requirement proposed from a chat. */
export interface WaitingRequest {
  kind: 'issue' | 'requirement';
  key: string;
}

// What a master is owed from the modules above execution, handed in by the process entry at boot
// (ADR 0008: a domain imports only its own context or one before it). Read only inside a call.

/** An ask of the master the steward made, the item it is about, and every item a decision on answers it. */
export interface StewardAsk {
  actId: string;
  ask: string;
  subject: { kind: StandingSubjectKind; key: string };
  /** The item it is about, then the item whose run asked where that is another (ISS-739). */
  answeredOn: { kind: StandingSubjectKind; key: string }[];
}

export interface MastersPorts {
  /** What the project's ecosystem channel owes a reply to, and the builder runs open for it. */
  channelOwed(projectId: string): Promise<{
    documents: { id: string; number: string | null }[];
    builderRuns: { id: string; ecosystem: string }[];
  }>;
  /** Agreed requirements owed a breakdown, due or overdue. */
  breakdownsOwed(projectId: string): Promise<{ key: string; overdue: boolean }[]>;
  /** Agent-written requirement revisions a signer returned, owed a revise. */
  revisionsOwed(projectId: string): Promise<{ key: string; revision: number }[]>;
  /** Feedback items owed a triage, each naming the feedback_triage suggestion proposed on it where the master decides one (ISS-1132). */
  triagesOwed(projectId: string): Promise<{ key: string; proposed: string | null }[]>;
  /**
   * What the master's own credential may do about a proposed feedback triage (ISS-1273): `accept`
   * where an account it acts as holds what the accept door checks, else `route` where it holds what
   * routing the item takes, else null: the item waits on whoever can.
   */
  proposedTriageAct(projectId: string): Promise<'accept' | 'route' | null>;
  /** Shipped feedback items an agent of this project reported, owing that agent's confirm or reopen (REQ-66 BC-8). */
  confirmsOwed(projectId: string): Promise<AgentConfirmOwed[]>;
  /** Returned workflow designs no live issue carries, owed a revision. */
  designsOwed(projectId: string): Promise<{ workflowId: string; flow: string; revision: number }[]>;
  /** Proposed workflow designs owed the master's approval or return, none where a person decides designs (ISS-1158). */
  designApprovalsOwed(projectId: string): Promise<DesignApprovalOwed[]>;
  /** Issues waiting at the release gate with no release note, which the draft release refuses. */
  releaseNotesOwed(projectId: string): Promise<{ issueId: string; key: string }[]>;
  /**
   * Issues waiting to ship, at the gate or in a release not yet ended, whose note reads wrong to a
   * user (not in the content language, an engineer's reference, no short title, more than one
   * sentence); each names the release holding it, if any, and says what to fix.
   */
  releaseNotesWarned(
    projectId: string,
    language: string,
  ): Promise<{ issueId: string; key: string; release: string | null; problems: string[] }[]>;
  /** Releases cut and not yet out that carry no name and summary (REQ-40 BC-14), oldest first. */
  releasesUnnamed(projectId: string): Promise<{ version: string }[]>;
  /** Who names them: naming takes project.admin, so the master only where an account it acts as holds it (ISS-590). */
  releaseNamer(projectId: string): Promise<ReleaseNamer>;
  /**
   * Accepted change-request releases with a merge still to make, each naming the next request in its
   * declared order: such a release runs no job, so its merges are the master's (REQ-71 BC-4).
   */
  releaseMergesOwed(projectId: string): Promise<ReleaseMergeOwed[]>;
  /**
   * The release acts the project's releases wait on its master for, as each release's standing names
   * them by the one rule (`release-batch/master-owed-acts.ts`, ISS-1058): a cut, a split, a recorded
   * landing, each routine and the master's whether or not one stands.
   */
  releaseActsOwed(projectId: string): Promise<ReleaseActOwed[]>;
  /**
   * The acts the project's open issues, requirements, feedback items and workflows wait on its master
   * for, as the one standing read names them (`standing/master-owed.ts`, ISS-1278), and the issues
   * a decision of the master holds, which the admissible line withholds (ISS-1297).
   */
  masterStandingsOwed(projectId: string): Promise<{
    acts: StandingActOwed[];
    heldIssues: ReadonlySet<string>;
    holds: ReadonlyMap<string, IssueHold>;
  }>;
  /** Running releases the project requires approval for that have asked none (ISS-591). */
  releaseApprovalsOwed(projectId: string): Promise<{ runId: string; version: string | null }[]>;
  /** Questions on the project's issues answered after `after`, with what each answer did to its park. */
  answersSince(
    projectId: string,
    after: Date,
  ): Promise<{ issueKey: string; questionId: string; outcome: AnswerResume | null }[]>;
  /** The language the project writes the prose it stores in Forge in (a BCP-47 tag), `en` where its document declares none. */
  contentLanguageOf(projectId: string): Promise<string>;
  /**
   * What the project's steward asked its master to act on, standing until the item's standing moves
   * (REQ-48 BC-5), each with the item whose decision answers it (ISS-654).
   */
  stewardAsks(projectId: string): Promise<StewardAsk[]>;
  /**
   * Open questions the project's master or a peer agent owes, which no person's Needs you lists (REQ-79
   * BC-14), but those a decision on their issue holds (ISS-1401).
   */
  questionsOwed(projectId: string): Promise<{ id: string; on: string | null }[]>;
  /**
   * `in_progress` issues the wedge pass left because their work landed and nothing has taken up
   * since, each owed its move to `awaiting_release` (ISS-564).
   */
  landedWorkOwed(projectId: string): Promise<
    {
      issueId: string;
      key: string;
      commit: string | null;
      mergedAt: string;
      /** `open` for an issue a merge filed under a profile with issue_before_code off (REQ-76 BC-8). */
      status: 'in_progress' | 'open';
    }[]
  >;
  /**
   * `in_progress` issues the wedge pass found nothing holding and left where they stand, told once
   * per stretch at `in_progress`, each owed the master's decision (ISS-1104).
   */
  wedgedWorkOwed(projectId: string): Promise<{ issueId: string; key: string; since: string }[]>;
  /**
   * The merges the host reported that no Forge record carries (ISS-774): issues owing their mark, and,
   * under a profile with `issue_before_code` off, merges owing an issue. Forge writes neither.
   */
  mergesOwed(
    projectId: string,
  ): Promise<{ marks: MarkOwed[]; filings: FilingOwed[]; recordings: FilingRecordOwed[] }>;
  /** Agreed requirements whose steward intake question nobody has answered yet, held out of the breakdowns owed (REQ-48 BC-2). */
  breakdownsHeldBySteward(projectId: string): Promise<string[]>;
  /** The project's gate `master_admitted_only` (REQ-76): off, a master is placed for a waiting request too. */
  masterGate(projectId: string): Promise<ResolvedGate>;
  /** How the project's master works: `direct` with fast delivery on outside `strict`, else `dispatch` (REQ-79 r6). */
  masterMode(projectId: string): Promise<MasterMode>;
  /**
   * The chat or direct requests waiting on a person (REQ-76 BC-9): draft issues a person filed, and
   * draft requirements whose revision is proposed. Asked only where `masterGate` is off.
   */
  requestsWaiting(projectId: string): Promise<WaitingRequest[]>;
  /**
   * The drafts a feedback triage routed an item to, whoever filed them (ISS-840): master work under
   * every profile, since the item names the master as the one to take each on (REQ-68 BC-6).
   */
  draftCarriersWaiting(projectId: string): Promise<{ key: string }[]>;
  /**
   * Draft requirements the intake assistant could not draft and will not try again, each with the
   * failure's code (ISS-772): master work under every profile, since nobody else is asked for them.
   */
  intakeFailuresOwed(projectId: string): Promise<{ key: string; code: string }[]>;
  /**
   * Member messages a room of the project could not take in the last day, one per room and cause
   * (ISS-1046): the master is told once per cause, never per message.
   */
  unhandledRoomMessagesOwed?(projectId: string): Promise<UnhandledRoomMessages[]>;
  /** A room agent's asks of this master still unanswered, oldest first (ISS-1243). */
  casesOwed?(projectId: string): Promise<CaseOwed[]>;
  /** The direct questions room sessions asked this master and it has not yet answered, oldest first (ISS-1678). */
  roomAsksOwed?(projectId: string): Promise<RoomAskOwed[]>;
  /** Parks whose open question has a comment since the park began, oldest first (REQ-130 BC-3). */
  parkAnswersOwed?(projectId: string): Promise<ParkAnswerOwed[]>;
  /** Unblocked issues silent past 12 hours, longest first (REQ-130 BC-2). */
  staleWorkOwed?(projectId: string): Promise<StaleWorkOwed[]>;
  idleStretch?(projectId: string): Promise<Pick<IdleOwed, 'idleSince' | 'minutes'> | null>;
  /** The rules the daily run found with no spec card and that still hold none (ISS-1539). */
  ruleFindingsOwed?(projectId: string): Promise<RuleFindingOwed[]>;
  /**
   * The reviews the project's independent judge owes, which only the master declares (ISS-870): none
   * where its gate profile declares no independent judge.
   */
  reviewsOwed(projectId: string): Promise<ReviewOwed[]>;
  /**
   * The issues the project's latest shipped release closed whose live verdict nothing has recorded
   * (`owed-live-checks.ts:liveChecksOf`, ISS-1200): none where no release has shipped. Beside them,
   * what decides whether a judge can get in (FB-611): the environment released work is judged on,
   * `delivery.judgedOn` else production, with its testing profile
   * (`project-config/judged-environment.ts:judgingEnvironmentOf`), null where none is named; and of
   * their issues, those a person owes an open question on (`questions/issue-coupling.ts:issuesAPersonOwes`).
   */
  liveChecksOwed(projectId: string): Promise<{
    checks: LiveCheckOwed[];
    judging: JudgingEnvironmentRead | null;
    questioned: string[];
  }>;
  /** The release holds on waiting issues that name an act the master owes (ISS-888). */
  releaseHoldsOwed(projectId: string): Promise<ReleaseHoldOwed[]>;
  /**
   * The ended release runs still claiming gate issues, each with the act that frees them
   * (`release-batch/ended-claims.ts:readEndedRunHolds`, ISS-961).
   */
  endedRunHolds(projectId: string): Promise<ReleaseEndedRunHold[]>;
  /**
   * The project's reply metrics line over `[since, until)` (`support/reply-metrics.ts`, ISS-1524),
   * counted from reply and audit rows: the daily review carries it.
   */
  replyMetricsLine(projectId: string, since: Date, until: Date): Promise<string>;
}

const slot = portSlot<MastersPorts>('masters', 'provideMastersPorts');
export const provideMastersPorts = slot.provide;
export const mastersPorts = slot.get;
