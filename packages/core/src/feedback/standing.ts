import type {
  FeedbackAttentionGroup,
  FeedbackPhase,
  FeedbackRoute,
  FeedbackRowChip,
  FeedbackStatus,
  FeedbackWaitingKind,
} from '@forge/contracts/feedback';
import type { ReleaseMode } from '@forge/contracts/forecast';
import type { ProjectPermission } from '@forge/contracts/permissions';
import { type Said, say } from '@forge/contracts/said';
import { type Standing, type WaitingOn, waitingOn } from '@forge/contracts/standing';
import type { MasterServing, StandingTimes } from '@forge/contracts/steward';
import type { SuggestionStatus } from '@forge/contracts/suggestions';
import type { OwedBy } from '@forge/contracts/who-owes';
import { attentionGroupOf, type TurnGroup } from '../lib/attention-group.js';
import { withTimes } from '../lib/standing-times.js';
import type { OpenClarification } from './clarification-open.js';
import type { CarryingRelease } from './dependents.js';
import {
  type CarrierStanding,
  carrierWait,
  draftCarrierWait,
  issuePhaseOf,
  issueWait,
  type RoutedIssueFacts,
  relayWait,
  settledWait,
  shippedOwedWait,
} from './standing-carrier.js';
import {
  type RequirementOwed,
  type RoutedRequirementFacts,
  requirementGoneRule,
  requirementOwedWait,
  requirementPhaseOf,
} from './standing-requirement.js';
import { revisionAct } from './standing-revision.js';
import { clarificationWait, MASTER, masterTakesTriage, triageWait } from './standing-triage.js';

export { type CarrierStanding, carriersPhrase } from './standing-carrier.js';

type FeedbackWaitingOn = WaitingOn<FeedbackWaitingKind>;

export interface PhaseFacts {
  status: FeedbackStatus;
  route: FeedbackRoute | null;
  routedIssues: readonly RoutedIssueFacts[];
  suggestion: {
    status: SuggestionStatus;
    revisionLive: boolean;
    delivered: boolean;
    requirementAccepted: boolean;
  } | null;
  routedRequirement: RoutedRequirementFacts | null;
  rootPhase: FeedbackPhase | null;
}

// An issue route reads every carrier: a dropped one carries nothing, a draft plans nothing, and the item resolves only once each carrier is closed and released, so the reporter is asked to confirm once the work is live; verified is only ever a person's stored decision.
export function phaseOf(f: PhaseFacts): FeedbackPhase {
  if (f.status !== 'triaged') return f.status;
  switch (f.route) {
    case 'issue':
      return issuePhaseOf(f.routedIssues);
    case 'revision':
      if (!f.suggestion) return 'triaged';
      if (f.suggestion.status === 'accepted') {
        const done = f.suggestion.delivered || f.suggestion.requirementAccepted;
        return f.suggestion.revisionLive && done ? 'resolved' : 'planned';
      }
      return f.suggestion.status === 'proposed' ? 'planned' : 'triaged';
    // an accept that shipped nothing reads planned
    case 'new_requirement':
      return requirementPhaseOf(f.routedRequirement);
    case 'answer':
      return 'resolved';
    // a duplicate reads its original's own phase; a verified original leaves its duplicate's reporter to verify
    case 'duplicate':
      if (f.rootPhase === 'verified') return 'resolved';
      return f.rootPhase ?? 'planned';
    default:
      return 'triaged';
  }
}

export type RevisionStage =
  | { stage: 'proposal' }
  | { stage: 'none' }
  | {
      stage: 'acceptance' | 'drafted' | 'delivery';
      revision: number | null;
      requirement: string | null;
    };

export function revisionStageOf(
  s: {
    status: string;
    revisionState: string | null;
    delivered: boolean;
    requirement: string | null;
    revision: number | null;
  } | null,
): RevisionStage | null {
  // routed as a revision with no proposal read: it says so, never waits on accepting one (FB-1756)
  if (!s) return { stage: 'none' };
  if (s.status !== 'accepted') return { stage: 'proposal' };
  const live = s.revisionState === 'current' || s.revisionState === 'superseded';
  return {
    stage: live ? 'delivery' : s.revisionState === 'draft' ? 'drafted' : 'acceptance',
    revision: s.revision,
    requirement: s.requirement,
  };
}

const wait = (
  kind: FeedbackWaitingKind,
  who: Said,
  act: Said,
  rule: Said,
  extra: { ref?: string | null; dueAt?: string | null } = {},
): FeedbackWaitingOn => waitingOn(kind, { who, act, rule }, extra);

const named = (name: string) => say('standing.who.named', { name });

export interface StandingViewer {
  isReporter: boolean;
  canTriage: boolean;
  routeAsks: ProjectPermission;
  canRoute: boolean;
  canApproveRelease: boolean;
  canWrite: boolean;
  canAdmin: boolean;
}

export type CarrierRelease = ReleaseMode;

export interface StandingFacts {
  masterTriages: boolean;
  runnerBound?: boolean;
  masterVerifies?: boolean;
  carrierRelease: CarrierRelease | null;
  carrierRun?: CarryingRelease | null;
  carrierVersion?: string | null;
  releaseHolders?: readonly string[];
  releaseCut?: OwedBy | null;
  clarification?: OpenClarification | null;
  snoozedUntil?: string | null;
  recordCheckAt?: string | null;
  recordCanSay?: boolean;
  verifyHeld?: string | null;
  relayOwed?: boolean;
  relayHolders?: readonly string[];
  reporterIsAgent?: boolean;
  draftCarrier?: string | null;
  specOnlyCarriers?: readonly string[];
  carrierRunning?: boolean;
  carrier?: CarrierStanding | null;
  shippedFailing?: readonly string[];
  shippedOwed?: readonly string[];
  reopenedCarriers?: readonly string[];
  requirement?: RequirementOwed | null;
  /** The decision holding the requirement this item waits on, where one does now (FB-1756). */
  requirementHeld?: { key: string; why: string; until: string } | null;
}

export interface FeedbackTimesFacts {
  since: Date;
  master: MasterServing;
  now: Date;
  settled?: boolean;
}

export type Owed = { wait: FeedbackWaitingOn; yours: boolean };

const TRIAGER = say('standing.who.holderOf', { perm: 'feedback.approve' });
const routerOf = (viewer: StandingViewer) =>
  say('standing.who.holderOf', { perm: viewer.routeAsks });

function waitingOf(
  phase: FeedbackPhase,
  route: FeedbackRoute | null,
  carriers: readonly string[],
  reporter: string,
  revision: RevisionStage | null,
  viewer: StandingViewer,
  facts: StandingFacts,
  clock: { since: Date; now: Date },
): Owed {
  const theirs = (w: FeedbackWaitingOn): Owed => ({ wait: w, yours: false });
  switch (phase) {
    case 'new':
    case 'reopened':
      return clarificationWait(phase, reporter, viewer, facts) ?? triageWait(phase, viewer, facts);
    case 'triaged': {
      if (facts.draftCarrier) return draftCarrierWait(facts.draftCarrier);
      const asked = clarificationWait(phase, reporter, viewer, facts);
      if (asked) return asked;
      const act = route === null ? say('feedback.act.route') : say('standing.act.triageAgain');
      const rule =
        route === null
          ? say('feedback.rule.noRoute')
          : route === 'revision'
            ? say('feedback.rule.noProposal')
            : facts.requirement
              ? requirementGoneRule(facts.requirement)
              : facts.specOnlyCarriers?.length
                ? say('feedback.rule.carrierSpecOnly', { keys: facts.specOnlyCarriers.join(', ') })
                : say('feedback.rule.carrierGone');
      if (masterTakesTriage(facts)) return theirs(wait('agent', MASTER, act, rule));
      return { wait: wait('person', routerOf(viewer), act, rule), yours: viewer.canRoute };
    }
    case 'planned':
      if (route === 'issue') {
        return facts.carrierRelease
          ? issueWait(carriers, viewer, { ...facts, carrierRelease: facts.carrierRelease }, clock)
          : carrierWait(facts.carrier ?? null, carriers, facts.shippedFailing);
      }
      if (route === 'new_requirement' && facts.requirement) {
        const owed = requirementOwedWait(facts.requirement, viewer, facts, clock);
        if (owed) return owed;
      }
      if (route === 'revision' && (!revision || revision.stage === 'none')) {
        const [act, rule] = [say('standing.act.triageAgain'), say('feedback.rule.noProposal')];
        if (masterTakesTriage(facts)) return theirs(wait('agent', MASTER, act, rule));
        return { wait: wait('person', routerOf(viewer), act, rule), yours: viewer.canRoute };
      }
      return theirs(plannedWait(route, carriers[0] ?? null, revision));
    case 'resolved':
      // a carrier shipped with a criterion owed its live verdict: the ship proves nothing yet (ISS-1234)
      if (facts.shippedOwed && facts.shippedOwed.length > 0)
        return theirs(shippedOwedWait(facts.shippedOwed));
      // outside strict, the shipped carrier or the answer is the verify; nothing waits on the reporter or the master
      if (facts.masterVerifies) {
        return theirs(
          wait(
            'none',
            say('standing.who.nobody'),
            say('standing.act.none'),
            say('feedback.rule.shippedSettles'),
            { ref: facts.carrierVersion ?? null },
          ),
        );
      }
      if (route === 'answer') {
        return {
          wait: wait(
            'person',
            named(reporter),
            say('standing.act.confirmAnswer'),
            say('feedback.rule.answered'),
          ),
          yours: viewer.isReporter,
        };
      }
      if (facts.relayOwed) return relayWait(reporter, viewer, facts);
      if (facts.verifyHeld) {
        return {
          wait: wait(
            'person',
            TRIAGER,
            say('standing.act.sayIfGone'),
            say('feedback.rule.verifyHeld', { why: facts.verifyHeld }),
            { ref: facts.carrierVersion ?? null },
          ),
          yours: viewer.canTriage,
        };
      }
      return {
        wait: wait(
          facts.reporterIsAgent ? 'agent' : 'person',
          named(reporter),
          facts.carrierVersion
            ? say('standing.act.verifyFixIn', { v: facts.carrierVersion })
            : say('standing.act.verifyFix'),
          say(
            facts.reporterIsAgent
              ? 'feedback.rule.agentConfirms'
              : facts.recordCanSay
                ? 'feedback.rule.verifyByRecord'
                : 'feedback.rule.verifyByPerson',
          ),
          { ref: facts.carrierVersion ?? null, dueAt: facts.recordCheckAt ?? null },
        ),
        // owner, 2026-10-07: nobody is owed this act, so it is on no one's Needs you; any member may take it
        yours: false,
      };
    default:
      return theirs(settledWait(phase, facts.reopenedCarriers ?? []));
  }
}

function plannedWait(
  route: FeedbackRoute | null,
  carrier: string | null,
  revision: RevisionStage | null,
): FeedbackWaitingOn {
  switch (route) {
    case 'revision':
      return revisionWait(revision);
    case 'new_requirement':
      return wait(
        'issue',
        carrier ? named(carrier) : say('standing.who.newRequirement'),
        say('standing.act.beAgreedDelivered'),
        say('feedback.rule.newRequirement'),
        { ref: carrier },
      );
    case 'duplicate':
      return wait(
        'issue',
        carrier
          ? say('standing.who.itsRoot', { root: carrier })
          : say('standing.who.itsRootUnnamed'),
        say('standing.act.beResolved'),
        say('feedback.rule.duplicate'),
        { ref: carrier },
      );
    default:
      return wait(
        'issue',
        say('standing.who.linkedWork'),
        say('standing.act.none'),
        say('feedback.rule.linkedWork'),
      );
  }
}

/** A resolved item outside strict is done; under strict it waits on its confirm, someone else's turn even where an agent owes it: never Running. */
function groupOf(phase: FeedbackPhase, owed: Owed, facts: StandingFacts): TurnGroup {
  if (owed.yours) return 'needs_you';
  if (phase === 'resolved') return facts.masterVerifies ? 'done' : 'waiting';
  if (phase === 'planned' || owed.wait.kind === 'agent') return 'moving';
  if (phase === 'declined' || (phase === 'verified' && owed.wait.kind === 'none')) return 'done';
  return 'waiting';
}

// a revision-routed item waits on a person only while a person owes its revision an act; once the revision is current, the work delivers it
function revisionWait(revision: RevisionStage | null): FeedbackWaitingOn {
  if (!revision || revision.stage === 'none') {
    return wait('agent', MASTER, say('standing.act.triageAgain'), say('feedback.rule.noProposal'));
  }
  if (revision.stage === 'proposal') {
    return wait(
      'person',
      say('standing.who.revisionProposal'),
      say('standing.act.beAccepted'),
      say('feedback.rule.proposal'),
    );
  }
  if (revision.stage === 'acceptance') {
    return wait(
      'person',
      say('standing.who.baOrOwner'),
      revisionAct('accept', revision),
      say('feedback.rule.acceptance'),
      { ref: revision.requirement },
    );
  }
  if (revision.stage === 'drafted') {
    return wait(
      'person',
      say('standing.who.itsAuthor'),
      revisionAct('propose', revision),
      say('feedback.rule.drafted'),
      { ref: revision.requirement },
    );
  }
  return wait(
    'issue',
    revision.requirement && revision.revision !== null
      ? say('feedback.who.revision', { req: revision.requirement, r: revision.revision })
      : say('standing.who.currentRevision'),
    say('standing.act.beDelivered'),
    say('feedback.rule.delivery'),
    { ref: revision.requirement },
  );
}

/**
 * An item waiting on its requirement follows that requirement's hold: its wait leads with the
 * decision and its date, is owed by nobody now and so is never overdue (FB-1756).
 */
function heldOwed(
  phase: FeedbackPhase,
  route: FeedbackRoute | null,
  held: { key: string; why: string; until: string } | null,
  owed: Owed,
): Owed & { held: boolean } {
  const onRequirement = route === 'revision' || route === 'new_requirement';
  if (!held || !onRequirement || (phase !== 'triaged' && phase !== 'planned')) {
    return { ...owed, held: false };
  }
  const w = owed.wait;
  const act = say('standing.act.heldByDecision', { until: held.until, act: w.says.act });
  const rule = say('requirements.rule.heldByDecision', {
    rule: w.says.rule,
    until: held.until,
    why: held.why,
  });
  return {
    wait: wait(w.kind, w.says.who, act, rule, { ref: held.key, dueAt: null }),
    yours: false,
    held: true,
  };
}

export function feedbackStandingOf(
  phase: FeedbackPhase,
  route: FeedbackRoute | null,
  carriers: readonly string[],
  reporter: string,
  viewer: StandingViewer,
  revision: RevisionStage | null,
  facts: StandingFacts,
  at: FeedbackTimesFacts,
): Standing<FeedbackAttentionGroup, FeedbackWaitingKind> & {
  times: StandingTimes;
  chip: FeedbackRowChip;
} {
  const carrier = phase === 'planned' && route === 'issue' ? (facts.carrier ?? null) : null;
  const since = facts.clarification?.askedAt ?? carrier?.since ?? at.since;
  const owed = heldOwed(
    phase,
    route,
    facts.requirementHeld ?? null,
    waitingOf(phase, route, carriers, reporter, revision, viewer, facts, { since, now: at.now }),
  );
  const waiting = owed.yours
    ? waitingOn(
        'you',
        { ...owed.wait.says, who: say('standing.who.you') },
        { ref: owed.wait.ref, dueAt: owed.wait.dueAt },
      )
    : owed.wait;
  const carried =
    carrier?.stuck && carrier.stuck.code !== 'blocked'
      ? { key: carrier.key, stuck: carrier.stuck }
      : null;
  const { group, times } = withTimes(
    { group: groupOf(phase, owed, facts), waitingOn: waiting },
    {
      since,
      master: at.master,
      draftCarrier: phase === 'triaged' ? (facts.draftCarrier ?? null) : null,
      carried,
      now: at.now,
      settled: at.settled === true || owed.held,
    },
    'waiting',
  );
  const attentionGroup = attentionGroupOf(group, waiting, {
    running: phase === 'planned' && facts.carrierRunning === true,
    dropped: phase === 'declined',
  }) as FeedbackAttentionGroup;
  return { attentionGroup, waitingOn: waiting, times, chip: chipOf(phase, attentionGroup) };
}

export function chipOf(phase: FeedbackPhase, group: FeedbackAttentionGroup): FeedbackRowChip {
  switch (phase) {
    case 'new':
    case 'reopened':
    case 'triaged':
      return 'new';
    case 'planned':
      return group === 'running' ? 'running' : 'planned';
    case 'resolved':
    case 'verified':
      return phase === 'verified' && group === 'waiting' ? 'planned' : 'done';
    case 'declined':
      return 'declined';
  }
}
