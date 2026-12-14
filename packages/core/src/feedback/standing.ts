/**
 * Where a feedback item stands for one viewer (workflows `feedback-lifecycle`, `feedback-triage` r4,
 * requirement-to-delivery step `fb-case`: the row and its group are the case): the group the list draws it under and whom it waits
 * on, and the phase a reader sees. Pure over what `read.ts` read.
 */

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

/** What the linked work reads, for the phase of a triaged item. */
export interface PhaseFacts {
  status: FeedbackStatus;
  route: FeedbackRoute | null;
  /**
   * Every issue an issue route names, by its own status (ISS-265), and whether it is closed met in
   * scope with no shipped release holding it yet (`issues/waiting-for-release.ts:closedUnreleasedSql`);
   * empty on any other route; `failing`, its live criteria whose latest verdict is `fail` (ISS-1159).
   */
  routedIssues: readonly RoutedIssueFacts[];
  /** `requirementAccepted`: its requirement stands accepted, by a decision too (FB-629). */
  suggestion: {
    status: SuggestionStatus;
    revisionLive: boolean;
    delivered: boolean;
    requirementAccepted: boolean;
  } | null;
  /** The requirement a `new_requirement` route names, with the issues linked to it (ISS-1332); else null. */
  routedRequirement: RoutedRequirementFacts | null;
  rootPhase: FeedbackPhase | null;
}

// planned and resolved are computed on read from the linked work (Q1); a route whose
// carrier died (issue dropped, suggestion rejected, requirement dropped) reads triaged, so a person
// routes it again. An issue route reads every carrier: a dropped one carries nothing, a draft one
// plans nothing yet (nothing takes a draft on by itself), and the item is resolved once each that
// still carries it is closed and released: `closed` says its criteria were met in scope, and one its
// holder closed waits for the release that carries it, so its reporter is asked to confirm only once
// the work is live (ISS-1062); one shipped with a failing criterion resolves nothing (ISS-1159,
// `standing-carrier.ts:issuePhaseOf`). verified is only ever the stored decision of a person
export function phaseOf(f: PhaseFacts): FeedbackPhase {
  if (f.status !== 'triaged') return f.status;
  switch (f.route) {
    case 'issue':
      return issuePhaseOf(f.routedIssues);
    case 'revision':
      if (!f.suggestion) return 'triaged';
      // an accept by decision is done for the reporter, as on a requirement route (FB-629)
      if (f.suggestion.status === 'accepted') {
        const done = f.suggestion.delivered || f.suggestion.requirementAccepted;
        return f.suggestion.revisionLive && done ? 'resolved' : 'planned';
      }
      return f.suggestion.status === 'proposed' ? 'planned' : 'triaged';
    // workflow feedback-lifecycle r18 edge planned → resolved: the requirement stands delivered or
    // accepted and what delivers it shipped; an accept that shipped nothing reads planned (ISS-1332)
    case 'new_requirement':
      return requirementPhaseOf(f.routedRequirement);
    case 'answer':
      return 'resolved';
    // a duplicate reads its original's own phase (K61 on dev.299: FB-271 read planned while FB-153,
    // held on a draft, read triaged); a verified original leaves its duplicate's reporter to verify
    case 'duplicate':
      if (f.rootPhase === 'verified') return 'resolved';
      return f.rootPhase ?? 'planned';
    default:
      return 'triaged';
  }
}

/**
 * Which act a revision-routed item's revision owes next: a person deciding the proposal, a signer
 * accepting the proposed revision the accept wrote, its author proposing a revision that is a draft
 * (a signer returned it), or the work that delivers the current revision.
 */
export type RevisionStage =
  | { stage: 'proposal' }
  | {
      stage: 'acceptance' | 'drafted' | 'delivery';
      revision: number | null;
      requirement: string | null;
    };

/** The stage read off the routed suggestion and its revision; null where none was read. */
export function revisionStageOf(
  s: {
    status: string;
    revisionState: string | null;
    delivered: boolean;
    requirement: string | null;
    revision: number | null;
  } | null,
): RevisionStage | null {
  if (!s) return null;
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

/** What the viewer's own permissions let them do to an item, by the checks its `can` reads. */
export interface StandingViewer {
  isReporter: boolean;
  /** `feedback.approve`. */
  canTriage: boolean;
  /** What the project's `approvals.triage` asks of whoever routes an item (ISS-639). */
  routeAsks: ProjectPermission;
  /** `routeAsks`. */
  canRoute: boolean;
  /** `releases.approve`. */
  canApproveRelease: boolean;
  /** `project.write`. */
  canWrite: boolean;
  /** `project.admin`. */
  canAdmin: boolean;
}

/** How the release a planned item's carrier issue waits at is made (`project-config/release-path.ts:releaseModeOf`). */
export type CarrierRelease = ReleaseMode;

export interface StandingFacts {
  /** The one rule gives a new item's triage to the master (`who-owes.ts:whoOwes`, ISS-1132), live or not. */
  masterTriages: boolean;
  /** A runner is bound, so a master can be placed (FB-77); false, a holder triages instead. Absent reads bound. */
  runnerBound?: boolean;
  /**
   * Whether a resolved item's confirm is routine, by the one rule (`@forge/contracts/who-owes:whoOwes`,
   * `feedback.verify`, ISS-1058): outside strict the shipped carrier or the answer settles it (owner
   * 2026-11-08, D5) and nothing waits on anyone; under strict its reporter or a triager confirms it.
   */
  masterVerifies?: boolean;
  /**
   * Set only where the item is planned on issues every one still owed of which waits for a release: at
   * `awaiting_release`, or closed met in scope and not shipped yet.
   */
  carrierRelease: CarrierRelease | null;
  /**
   * The cut release still holding an act that carries every carrier owed, as its own page reads its
   * wait (`release-batch/carrying-release.ts:releaseRunsCarrying`); null where a carrier owed is in
   * no cut release, which then waits on its cut (ISS-1295).
   */
  carrierRun?: CarryingRelease | null;
  /** The version of the release a carrier issue is already cut into, when one is; else null. */
  carrierVersion?: string | null;
  /** Who holds the permission the carrier's release act takes (`RELEASE_ACT_PERMISSION`), by name. */
  releaseHolders?: readonly string[];
  /**
   * Who owes the `manual` model's cut by the one rule (`who-owes.ts:whoOwes`, `release.cut`), read with
   * the project's policy and what the carriers at the gate carry that cannot be undone, as the release
   * page reads its draft's cut (ISS-1232, ISS-1244). Read wherever `carrierRelease` is `manual`.
   */
  releaseCut?: OwedBy | null;
  /** The clarification open on it: its reporter owes the answer since it was asked (ISS-1382). */
  clarification?: OpenClarification | null;
  /** Set while a snooze has not run out: the item is parked out of New until then. */
  snoozedUntil?: string | null;
  /** While it reads resolved, names a criterion and a sweep has dated it: when the record is read if nobody has answered. */
  recordCheckAt?: string | null;
  /** It names a violated criterion, so after the window the record can say whether the problem reads gone. */
  recordCanSay?: boolean;
  /** Past its window, what the record reads, as the sweep wrote it on the item for a person to answer from. */
  verifyHeld?: string | null;
  /** It reads resolved and nothing told its reporter the work shipped (`ship-notice.ts`): a person relays it. */
  relayOwed?: boolean;
  /** Who holds feedback.approve, by name: those who owe the relay. */
  relayHolders?: readonly string[];
  /** Its reporter is an agent: a shipped fix waits on that agent to confirm or reopen it with evidence. */
  reporterIsAgent?: boolean;
  /** The first draft issue carrying it, where one does: it reads triaged and stuck (draft_carrier). */
  draftCarrier?: string | null;
  /** The spec, plan or design issues that alone carry it, closed: it reads triaged on them (ISS-1818). */
  specOnlyCarriers?: readonly string[];
  /** An issue carrying it is in progress: the item reads Running (FB-583). */
  carrierRunning?: boolean;
  /** An owed carrier's own standing, a stuck one first: what a planned item rolls up (REQ-48 BC-9). */
  carrier?: CarrierStanding | null;
  /** The criteria its carriers shipped failing (`ISS-18 c2`): it stays planned on them (ISS-1159). */
  shippedFailing?: readonly string[];
  /** The criteria its carriers shipped owed live (`ISS-382 c3`): resolved, verified once they pass (ISS-1234). */
  shippedOwed?: readonly string[];
  /** A verified item's carriers that reopened since (ISS-1453). */
  reopenedCarriers?: readonly string[];
  /** Its requirement route stands delivered or accepted: what its shipping still owes (ISS-1332). */
  requirement?: RequirementOwed | null;
}

/** What the times read beyond the turn (`lib/standing-times.ts:withTimes`). */
export interface FeedbackTimesFacts {
  /** Its newest triage decision, else its filing; a rolled-up carrier's own since replaces it. */
  since: Date;
  master: MasterServing;
  now: Date;
  /**
   * Its work is settled (`lib/standing-times.ts:TimesFacts.settled`): it reads resolved, its delivery
   * shipped and only its confirm is owed, or every report of it came from a project since archived.
   */
  settled?: boolean;
}

export type Owed = { wait: FeedbackWaitingOn; yours: boolean };

const TRIAGER = say('standing.who.holderOf', { perm: 'feedback.approve' });
/** Who routes an item on this project: whom its `approvals.triage` asks (ISS-639). */
const routerOf = (viewer: StandingViewer) =>
  say('standing.who.holderOf', { perm: viewer.routeAsks });

/** Who or what an item waits on, and whether that act is one the viewer holds. */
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
          : facts.requirement
            ? requirementGoneRule(facts.requirement)
            : facts.specOnlyCarriers?.length
              ? say('feedback.rule.carrierSpecOnly', { keys: facts.specOnlyCarriers.join(', ') })
              : say('feedback.rule.carrierGone');
      // triaging it again is the same act as triaging it first, owed by the same rule (ISS-1086)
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
      return theirs(plannedWait(route, carriers[0] ?? null, revision));
    case 'resolved':
      // a carrier shipped with a criterion owed its live verdict: the ship proves nothing yet (ISS-1234)
      if (facts.shippedOwed && facts.shippedOwed.length > 0)
        return theirs(shippedOwedWait(facts.shippedOwed));
      // owner 2026-11-08 (D5): outside strict, the shipped carrier or the answer is the verify, and the
      // sweep records it (`loop-check.ts:verifyByShip`); nothing waits on the reporter or the master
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
      // Feedback lifecycle r14 loop-check: past the window the item waits on a holder of
      // feedback.approve, naming the question and what the record reads; nothing answers it for them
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
        // REQ-66 BC-8: an agent reporter is asked as a person is, and confirms or reopens through its own door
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

/**
 * The turn's group for an item, from whether the act it waits on is the viewer's own. A resolved item
 * outside strict is done (D5); under strict it has shipped and waits on its confirm, someone else's
 * turn even where an agent owes it (ISS-1072): it never reads Running.
 */
function groupOf(phase: FeedbackPhase, owed: Owed, facts: StandingFacts): TurnGroup {
  if (owed.yours) return 'needs_you';
  if (phase === 'resolved') return facts.masterVerifies ? 'done' : 'waiting';
  if (phase === 'planned' || owed.wait.kind === 'agent') return 'moving';
  if (phase === 'declined' || (phase === 'verified' && owed.wait.kind === 'none')) return 'done';
  return 'waiting';
}

// a revision-routed item waits on a person only while a person owes its revision an act; an accepted
// revision_diff lands its revision proposed, so the act owed is the accept that re-baselines it, and a
// draft is one a signer returned to its author; once the revision is current, the work delivers it
function revisionWait(revision: RevisionStage | null): FeedbackWaitingOn {
  if (!revision || revision.stage === 'proposal') {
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
  const owed = waitingOf(phase, route, carriers, reporter, revision, viewer, facts, {
    since,
    now: at.now,
  });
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
      settled: at.settled === true,
    },
    'waiting',
  );
  const attentionGroup = attentionGroupOf(group, waiting, {
    running: phase === 'planned' && facts.carrierRunning === true,
    dropped: phase === 'declined',
  }) as FeedbackAttentionGroup;
  return { attentionGroup, waitingOn: waiting, times, chip: chipOf(phase, attentionGroup) };
}

/**
 * The row's one word (FB-583): new until something carries it, planned while carried, running while
 * a carrier works, done once shipped or confirmed (a resolved item is done, D5), declined.
 */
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
      // a verified item whose carrier reopened waits again, so it is no longer Done (ISS-1453)
      return phase === 'verified' && group === 'waiting' ? 'planned' : 'done';
    case 'declined':
      return 'declined';
  }
}
