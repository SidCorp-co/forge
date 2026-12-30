import type { ReleaseLeg } from '@forge/contracts/forecast';
import type { IssueStatusTone } from '@forge/contracts/issue-vocabulary';
import type { Approvals } from '@forge/contracts/person-gates';
import {
  BREAKDOWN_SLA_WORKING_DAYS,
  CHECK_SLA_WORKING_DAYS,
  criteriaCoverageOf,
  draftIssuesToPromote,
  type OtherProject,
  type RequirementAcceptanceDecision,
  type RequirementCoverage,
  type RequirementDelivery,
  type RequirementStanding,
  type RequirementWaitingKind,
  type RequirementWaitingOn,
} from '@forge/contracts/requirements';
import { type Said, say } from '@forge/contracts/said';
import { type WaitingSays, waitingOn } from '@forge/contracts/standing';
import type { MasterServing } from '@forge/contracts/steward';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import type { OwedPolicy } from '@forge/contracts/who-owes';
import type { RequirementStatus } from '../db/schema-requirements.js';
import { attentionGroupOf } from '../lib/attention-group.js';
import { actClassOf } from '../lib/standing-act-class.js';
import { withTimes } from '../lib/standing-times.js';
import { stateSinceOf, touchedAt } from './standing-age.js';
import {
  coverageOf,
  type LiveBuildHolds,
  type StandingIssueCriterion,
  type StandingRequirementVerdict,
} from './standing-coverage.js';
import {
  designTurn,
  draftTurn,
  type RequirementViewer,
  type StandingRevision,
} from './standing-draft.js';
import { pinBehindTurn, reviseForDesignAct, type TracedChange } from './standing-follow.js';
import {
  actWait,
  askedTurn,
  isIssueAct,
  nextStepOf,
  ownerWait,
  signerInsteadOfMaster,
  signerWait,
} from './standing-gates.js';
import { type DeliveryHold, heldByDecision, heldWait } from './standing-held.js';
import { moveTurn, ruleTurn } from './standing-moves.js';
import { issuesNamed } from './standing-names.js';
import { criteriaNamed, proofTurn, releaseAsksOf } from './standing-proof.js';
import { restsOnShipped, shippedTurn } from './standing-shipped.js';
import { breakdownTaskOf, byRule, checkTaskOf, replanTasksOf, tasksOf } from './standing-tasks.js';
import { type ClaimingRun, type ParkedWait, type WorkTurn, workTurn } from './standing-work.js';

export type {
  LiveBuildHolds,
  StandingIssueCriterion,
  StandingRequirementVerdict,
  StandingVerdict,
} from './standing-coverage.js';

interface StandingCriterion {
  id: string;
  code: string;
  body: string;
  title?: string | null;
  sinceRevision: number;
  retiredRevision: number | null;
}

export interface StandingIssue {
  id: string;
  displayId: string;
  otherProject?: OtherProject | null;
  title: string;
  status: string;
  tone: IssueStatusTone;
  updatedAt: Date;
  closedAt: Date | null;
  changedSincePlan: boolean;
  plannedRevision?: number | null;
  parkedOn: ParkedWait | null;
  claimedBy?: string | null;
}

export interface StandingInput {
  status: RequirementStatus;
  owner: RequirementStanding['owner'];
  viewer: RequirementViewer | null;
  approvals?: Approvals | null;
  revisions: readonly StandingRevision[];
  currentRevision: number | null;
  criteria: readonly StandingCriterion[];
  issues: readonly StandingIssue[];
  issueCriteria: readonly StandingIssueCriterion[];
  requirementVerdicts?: readonly StandingRequirementVerdict[];
  openSuggestionKinds: readonly string[];
  uncovered?: ReadonlyMap<string, string>;
  liveBuild?: LiveBuildHolds | null;
  stalePins: readonly { flow: string; title: string; pinned: number | null; approved: number }[];
  staleContractPins: readonly { contract: string; pinned: string | null; current: string }[];
  tracedChanges?: readonly TracedChange[];
  stewardAsked?: boolean;
  questionAsked?: boolean;
  deliveryHold?: DeliveryHold | null;
  unapprovedDesigns: readonly { flow: string; title: string; designStatus: string | null }[];
  feedback: { open: number; untriaged: readonly string[] };
  judge: VerifiedJudge | null;
  // False reads a wait on "Master" as the signer's; absent reads as bound.
  runnerBound?: boolean;
  agreedAt: Date | null;
  release: ReleaseLeg | null;
  releaseClaims?: ReadonlyMap<string, ClaimingRun> | null;
  updatedAt: Date;
  // Never `updatedAt`: a placement or short-name edit moves that and must not restart AGE.
  statusSince: Date;
  master: MasterServing;
  acceptedByDecision?: RequirementAcceptanceDecision | null;
  owed?: OwedPolicy;
  // Where the release asks no verdict, a verdict owed is audit cleanup, not a delivery wait.
  verdictsRequired?: boolean;
  decision?: { at: Date; why: string; until: Date | null; condition: string | null } | null;
  now: Date;
}

export type ProofIssue = Omit<StandingIssue, 'parkedOn'>;

type ProofInput<I extends ProofIssue = ProofIssue> = Pick<
  StandingInput,
  | 'status'
  | 'criteria'
  | 'issueCriteria'
  | 'requirementVerdicts'
  | 'uncovered'
  | 'liveBuild'
  | 'judge'
> & { issues: readonly I[] };

const wait = (
  kind: RequirementWaitingKind,
  who: Said,
  act: Said,
  rule: Said,
  more: Partial<Pick<WaitingSays, 'effect'>> & { dueAt?: string | null } = {},
): RequirementWaitingOn =>
  waitingOn(
    kind,
    { who, act, rule, ...(more.effect ? { effect: more.effect } : {}) },
    { dueAt: more.dueAt ?? null },
  );

const MASTER = say('standing.who.master');
const NONE = say('standing.who.dash');
const BA = say('requirements.who.ba');

type Turn = WorkTurn;

function feedbackTurn(input: StandingInput): Turn | null {
  const untriaged = input.feedback.untriaged;
  if (untriaged.length === 0) return null;
  const [one] = untriaged;
  return signerWait(
    input.viewer,
    untriaged.length === 1 && one !== undefined
      ? say('standing.act.triage', { what: one })
      : say('standing.act.triageMany', { n: untriaged.length }),
    say('requirements.rule.feedbackWaits', { keys: untriaged.join(', ') }),
  );
}

export const TURN_BEFORE_PROOF: ReadonlySet<string> = new Set([
  'accepted',
  'dropped',
  'refused',
  'deferred',
]);

// Whose turn it is: the first rule that matches wins, so the order of the checks is the contract.
function turnOf(
  input: StandingInput,
  live: readonly StandingIssue[],
  coverage: readonly RequirementCoverage[],
): Turn {
  const { status, viewer } = input;
  if (status === 'accepted' || status === 'dropped' || status === 'refused') {
    const triage = status === 'accepted' ? feedbackTurn(input) : null;
    return (
      triage ?? {
        group: 'done',
        waitingOn: wait(
          'none',
          NONE,
          say('standing.act.none'),
          say('requirements.rule.ended', { status }),
        ),
      }
    );
  }
  if (status === 'deferred') {
    return {
      group: 'deferred',
      waitingOn: wait('none', NONE, say('standing.act.none'), say('requirements.rule.deferred')),
    };
  }
  const proposed = input.revisions.find((r) => r.state === 'proposed');
  if (proposed) {
    return actWait(
      input,
      'revisions',
      say('standing.act.acceptR', { r: proposed.revision }),
      say('requirements.rule.proposed'),
    );
  }
  const draft = input.revisions.find((r) => r.state === 'draft');
  const asked = askedTurn(input, Boolean(draft) || status === 'draft');
  if (asked) return asked;
  if (draft) return draftTurn(draft, viewer);
  if (status === 'draft') {
    const head = input.currentRevision;
    // With no head there is nothing to agree: its owner writes a revision, never a decision.
    if (head === null) {
      return ownerWait(
        input,
        say('standing.act.writeRevision'),
        say('requirements.rule.noRevision'),
      );
    }
    const designs = designTurn(input.unapprovedDesigns, head);
    if (designs) return designs;
    return actWait(
      input,
      'agree',
      say('standing.act.agreeR', { r: head }),
      say('requirements.rule.unagreed'),
    );
  }
  const triage = feedbackTurn(input);
  if (triage) return triage;
  const traced = input.tracedChanges ?? [];
  if (traced.length > 0) {
    if (input.openSuggestionKinds.includes('revision_diff')) {
      return signerWait(
        viewer,
        say('standing.act.reviewSuggestedRevision'),
        say('requirements.rule.revisionSuggested'),
      );
    }
    return {
      group: 'waiting',
      waitingOn: wait(
        'agent',
        MASTER,
        reviseForDesignAct(traced),
        say('requirements.rule.tracedStepChanged'),
      ),
    };
  }
  const pinned = pinBehindTurn(input, viewer);
  if (pinned) return pinned;
  const move = moveTurn(input, live, coverage);
  if (move) return move;
  // Where no person gate asks the accept, a delivered requirement whose criteria all pass is accepted by rule.
  if (
    input.status === 'delivered' &&
    byRule(input) &&
    coverage.length > 0 &&
    coverage.every((c) => c.verdict === 'passing')
  ) {
    return ruleTurn(say('standing.act.acceptByRule'));
  }
  const check = checkTaskOf(input, live);
  if (check) {
    const date = check.dueAt.slice(0, 10);
    const act = say('standing.act.check', {
      ...criteriaNamed(coverage),
      when: say(check.overdue ? 'standing.overdueSince' : 'standing.due', { date }),
    });
    const rule = say('requirements.rule.check', {
      r: check.revision,
      date,
      days: CHECK_SLA_WORKING_DAYS,
      overdue: check.overdue ? say('requirements.rule.overdue') : null,
    });
    return actWait(input, 'accept', act, rule, { dueAt: check.dueAt, holder: BA });
  }
  const proof = proofTurn(input.judge, live, coverage, ...releaseAsksOf(input.liveBuild), input);
  if (proof) return proof;
  if (input.openSuggestionKinds.includes('breakdown')) {
    return actWait(
      input,
      'breakdown',
      say('standing.act.reviewBreakdown'),
      say('requirements.rule.breakdownWaits'),
    );
  }
  const replan = replanTasksOf(input, live);
  if (replan.length > 0) {
    return {
      group: 'waiting',
      waitingOn: wait(
        'agent',
        MASTER,
        say('standing.act.replan', {
          issues: issuesNamed(
            replan.map((t) => live.find((i) => i.id === t.issueId)?.title ?? t.displayId),
          ),
        }),
        input.currentRevision === null
          ? say('requirements.rule.replanUnknown')
          : say('requirements.rule.replan', { r: input.currentRevision }),
      ),
    };
  }
  if (restsOnShipped(live, coverage)) {
    return shippedTurn(input, coverage, breakdownTaskOf(input, live, coverage)?.dueAt ?? null);
  }
  if (live.length === 0) {
    const task = breakdownTaskOf(input, live, coverage);
    return {
      group: 'waiting',
      waitingOn: wait(
        'agent',
        MASTER,
        task
          ? say('standing.act.breakDownBy', {
              when: say(task.overdue ? 'standing.overdueSince' : 'standing.due', {
                date: task.dueAt.slice(0, 10),
              }),
            })
          : say('standing.act.breakDown'),
        task
          ? say('requirements.rule.breakdownDue', {
              date: task.dueAt.slice(0, 10),
              days: BREAKDOWN_SLA_WORKING_DAYS,
            })
          : say('requirements.rule.noIssue'),
        { dueAt: task?.dueAt ?? null },
      ),
    };
  }
  const drafts = draftIssuesToPromote(status, live);
  if (drafts.length === live.length) {
    const act =
      drafts.length === 1
        ? say('standing.act.promoteDraft')
        : say('standing.act.promoteDrafts', { n: drafts.length });
    const rule = say('requirements.rule.onlyDrafts');
    const draftCarrier = drafts[0]?.displayId ?? null;
    return { group: 'waiting', waitingOn: wait('agent', MASTER, act, rule), draftCarrier };
  }
  return workTurn(live, input.release, input.releaseClaims ?? null);
}

// Which step the requirement stands at is its stored status alone; nothing here reads one.
function deliveryOf(
  live: readonly ProofIssue[],
  coverage: readonly RequirementCoverage[],
): RequirementDelivery {
  return {
    liveIssues: live.length,
    startedIssues: live.filter((i) => i.status !== 'draft' && i.status !== 'open').length,
    closedIssues: live.filter((i) => i.status === 'closed').length,
    criteriaCoverage: criteriaCoverageOf(coverage),
  };
}

export function deliveryAt<I extends ProofIssue>(input: ProofInput<I>, revision: number | null) {
  const live = input.issues.filter((i) => i.status !== 'dropped');
  const coverage = coverageOf(input, revision);
  return { live, coverage, delivery: deliveryOf(live, coverage) };
}

export function deriveStanding(raw: StandingInput): RequirementStanding {
  const shownRevision = raw.currentRevision ?? raw.revisions[0]?.revision ?? null;
  const { live, coverage, delivery } = deliveryAt(raw, shownRevision);
  const input = raw;
  const touched = touchedAt(input);
  const turn = turnOf(input, live, coverage);
  let { group, waitingOn } = turn;
  const mastersAlone = waitingOn.says.who.key === MASTER.key && !isIssueAct(waitingOn);
  if (input.runnerBound === false && mastersAlone) {
    ({ group, waitingOn } = signerInsteadOfMaster(input.viewer, waitingOn));
  }
  const ownerless = input.owner === null && !['needs_you', 'done', 'deferred'].includes(group);
  if (ownerless) {
    waitingOn = wait(
      'none',
      say('requirements.who.noOwner'),
      say('requirements.act.assignOwner'),
      say('requirements.rule.noOwner'),
    );
  }
  const since = turn.since ?? input.statusSince;
  const held = heldByDecision(input.decision ?? null, since, input.now);
  if (held) waitingOn = heldWait(waitingOn, held);
  const timed = withTimes(
    { group, waitingOn },
    {
      since,
      settled: held !== null,
      master: input.master,
      ownerless,
      draftCarrier: turn.draftCarrier ?? null,
      carried: turn.carried ?? null,
      cleanupOnly: input.verdictsRequired === false && actClassOf(waitingOn) === 'judge',
      now: input.now,
    },
    'waiting',
  );
  const state = input.status;
  return {
    state,
    // A requirement resting on its shipped capability has no issue to move it into delivery.
    next:
      state === 'agreed' && restsOnShipped(live, coverage)
        ? 'accepted'
        : nextStepOf(state, input.agreedAt),
    delivery,
    attentionGroup: attentionGroupOf(timed.group, waitingOn, {
      running: timed.group === 'moving' && live.some((i) => i.status === 'in_progress'),
      dropped: state === 'dropped' || state === 'refused',
    }),
    waitingOn,
    times: timed.times,
    facts: {
      ...delivery.criteriaCoverage,
      issuesRunning: live.filter((i) => i.status === 'in_progress').length,
      issuesTotal: live.length,
      proposedRevision: input.revisions.find((r) => r.state === 'proposed')?.revision ?? null,
      draftRevision: input.revisions.find((r) => r.state === 'draft')?.revision ?? null,
      stalePins: [...input.stalePins],
      staleContractPins: [...input.staleContractPins],
      unapprovedDesigns: [...input.unapprovedDesigns],
      feedbackOpen: input.feedback.open,
      feedbackUntriaged: input.feedback.untriaged.length,
    },
    tasks: tasksOf(input, live, coverage).map((t) =>
      held && t.overdue ? { ...t, overdue: false } : t,
    ),
    shownRevision,
    coverage,
    owner: input.owner,
    touchedAt: touched.toISOString(),
    stateSince: stateSinceOf(input).toISOString(),
    acceptedByDecision: input.acceptedByDecision ?? null,
  };
}
