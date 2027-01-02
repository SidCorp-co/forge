import { isDecisionActOn } from '@forge/contracts/needs-you-decisions';
import { type ReleasedLine, servedThrough } from '@forge/contracts/released-line';
import type {
  ReleaseAttemptStage,
  ReleaseAttentionGroup,
  ReleaseGateOwner,
  ReleasePerson,
  ReleaseState,
  ReleaseWaitingKind,
} from '@forge/contracts/releases';
import { type Said, say } from '@forge/contracts/said';
import {
  holdersWho,
  nobodyHoldsAct,
  nobodyWaits,
  type Standing,
  type WaitingSays,
  waitingOn,
} from '@forge/contracts/standing';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import { agrees } from '../lib/plural.js';
import { type ResidueHeld, residueSaid } from './owed-pairs.js';
import { type ReleaseJob, releaseJobAct } from './release-job.js';
import type { ReleaseOwes } from './release-owes.js';
import { partlyShippedTurn, postDeployOwedTurn } from './release-partly-shipped.js';
import { heldDraft, heldOver, type ReleaseStandingRecord } from './release-standing.js';

export { type CompletionFacts, completionOf } from './release-completion.js';

export interface ViewerFacts {
  userId: string;
  agency: 'human' | 'agent';
  isAdmin: boolean;
  mayApprove: boolean;
}

/** An agent holding releases.approve reads as waiting on a person where the one rule gives the approval to a person. */
export function viewerDecides(
  viewer: ViewerFacts | null,
  owes: ReleaseOwes,
  draft: boolean,
): boolean {
  if (!viewer?.mayApprove) return false;
  return (
    viewer.agency === 'human' ||
    owes(draft ? 'release.decideDraft' : 'release.decide').by !== 'person'
  );
}

interface TurnFacts {
  state: ReleaseState;
  version: string;
  projectId: string;
  runId: string | null;
  merges: number | null;
  promotion?: boolean;
  unmarked?: readonly string[];
  landedOn: string | null;
  released?: ReleasedLine | null;
  servedBy?: string | null;
  headHeldBy?: string | null;
  missingSites?: readonly { site: string; waitsOn: string | null }[];
  liveOwed?: number;
  independentJudge?: boolean;
  /** Each issue of a draft that is wholly residue, with the shipped release holding its own landing, oldest first (FB-1630, ISS-2276 c7). */
  residueHeldBy?: readonly ResidueHeld[] | null;
  headHeldLate?: boolean;
  headHeldRecorded?: boolean;
  promotedBy?: number | null;
  required: boolean;
  /** Where the gate is not enforced a pending ask holds nothing, so the release waits on the master. Absent reads as enforced. */
  approvalEnforced?: boolean;
  standing?: ReleaseStandingRecord | null;
  now?: Date;
  joinedSinceHold?: readonly string[];
  production?: boolean;
  approval: {
    decision: 'approved' | 'returned' | null;
    requestedBy: ReleasePerson;
    reason: string | null;
    decidedBy?: ReleasePerson | null;
  } | null;
  approvers: readonly ReleasePerson[];
  admins: readonly string[];
  owes: ReleaseOwes;
  viewer: ViewerFacts | null;
  gates: readonly { code: string; owner: ReleaseGateOwner }[];
  inFlight: ReleaseAttemptStage | null;
  job?: ReleaseJob | null;
  prodConfirm?: { bindingId: string } | null;
  confirmsProduction?: boolean;
  testing: {
    environment: string;
    judge: VerifiedJudge | null;
    proven: number;
    total: number;
    unreached: readonly string[] | null;
    afterRelease: boolean;
  } | null;
}

type Turn = Standing<ReleaseAttentionGroup, ReleaseWaitingKind>;

const NOBODY = nobodyWaits(say('releases.rule.ended'));
const doneOn = (rule: Said): Turn => ({ attentionGroup: 'done', waitingOn: nobodyWaits(rule) });

const IN_FLIGHT_ACT: Record<ReleaseAttemptStage, Said> = {
  deploy: say('standing.act.deploying'),
  verify: say('standing.act.verifying'),
};

const YOU = say('standing.who.you');
const MASTER = say('standing.who.master');
const RELEASE_RUN = say('standing.who.releaseRun');

/** Needs you holds decisions only: an act no decision carries reads `waiting`. */
const turn = (
  attentionGroup: ReleaseAttentionGroup,
  kind: ReleaseWaitingKind,
  says: WaitingSays,
): Turn => ({
  attentionGroup:
    attentionGroup === 'needs_you' && !isDecisionActOn('release', says.act)
      ? 'waiting'
      : attentionGroup,
  waitingOn: waitingOn(kind, says),
});

/** Waiting on the system only where every reason is the gate's own. */
function gatedTurn(f: TurnFacts): Turn {
  const queued = queuedTurn(f);
  if (queued) return queued;
  const owed = f.gates.find((g) => g.owner.kind !== 'system') ?? f.gates[0];
  const owner = (owed as { owner: ReleaseGateOwner }).owner;
  const n = f.gates.length;
  const rule = say('releases.rule.gated', {
    n,
    reasons: agrees(n, 'reason', 'reasons'),
    verb: agrees(n, 'stands', 'stand'),
    v: f.version,
  });
  const act =
    n > 1
      ? say('standing.act.andMore', {
          act: owner.says.act,
          more: say('standing.more', { n: n - 1 }),
        })
      : owner.says.act;
  const says: WaitingSays = {
    who: owner.says.who,
    act,
    rule,
    ...(owner.says.effect ? { effect: owner.says.effect } : {}),
  };
  if (owner.kind === 'agent') return turn('waiting', 'agent', says);
  if (owner.kind === 'person') {
    // an approval is the approvers' to decide, every other act the admins'; an agent is never that person
    const mine =
      f.viewer?.agency === 'human' &&
      (owner.says.act.key === 'standing.act.approveDraftOrReturn'
        ? f.viewer.mayApprove
        : f.viewer.isAdmin);
    return mine ? turn('needs_you', 'you', { ...says, who: YOU }) : turn('waiting', 'person', says);
  }
  return turn('stuck', 'system', says);
}

function queuedTurn(f: TurnFacts): Turn | null {
  const [only] = f.gates;
  if (f.gates.length !== 1 || only?.code !== 'BATCH_IN_FLIGHT') return null;
  return turn('queued', 'system', {
    who: RELEASE_RUN,
    act: only.owner.says.act,
    rule: say('releases.rule.queuedBehindRun', { v: f.version }),
  });
}

function draftTurn(f: TurnFacts): Turn {
  const residue = f.residueHeldBy ?? [];
  if (residue.length > 0) return residueTurn(f.projectId, residue);
  if (f.gates.length > 0) return gatedTurn(f);
  // the cut door refuses this draft: naming that cut as the act would repeat every pass
  if (f.headHeldBy && f.headHeldRecorded) {
    return doneOn(say('releases.rule.headHeldRecorded', { v: f.headHeldBy }));
  }
  if (f.headHeldBy) {
    return doneOn(
      say(f.headHeldLate ? 'releases.rule.headHeldLate' : 'releases.rule.headHeld', {
        v: f.headHeldBy,
        route: `POST /api/projects/${f.projectId}/shipped-in-records`,
      }),
    );
  }
  const act = say('standing.act.cut', { v: f.version, more: null });
  if (f.owes('release.cut').by === 'master') {
    const route = `POST /api/projects/${f.projectId}/release-batches`;
    return turn('waiting', 'agent', {
      who: MASTER,
      act,
      rule: say('releases.rule.masterCuts', { route }),
    });
  }
  const rule = say('releases.rule.adminCuts');
  if (f.viewer?.isAdmin) return turn('needs_you', 'you', { who: YOU, act, rule });
  if (f.admins.length === 0) {
    return turn('stuck', 'none', {
      who: holdersWho(f.admins),
      act: nobodyHoldsAct(act, 'project.admin'),
      rule,
    });
  }
  return turn('waiting', 'person', { who: holdersWho(f.admins), act, rule });
}

/**
 * A draft that is wholly residue: each issue is recorded on the one shipped release holding its own
 * landing (ISS-2276 c7), through the one door the gate names too, and an issue whose close refusal
 * still stands waits on that refusal, never on a record the door would refuse (ISS-2276 c34).
 */
function residueTurn(projectId: string, residue: readonly ResidueHeld[]): Turn {
  const route = `POST /api/projects/${projectId}/shipped-in-records`;
  const open = residue.filter((r) => r.refused === null);
  const refused = residue.filter((r) => r.refused !== null);
  const [only] = residue;
  if (refused.length === 0 && residue.length === 1 && only) {
    return turn('waiting', 'agent', {
      who: MASTER,
      act: say('standing.act.recordResidue', { v: only.version }),
      rule: say('releases.rule.residueHeld', { v: only.version, route }),
    });
  }
  if (refused.length === 0) {
    const versions = residueSaid(residue);
    return turn('waiting', 'agent', {
      who: MASTER,
      act: say('standing.act.recordResidueEach', { versions }),
      rule: say('releases.rule.residueHeldEach', { versions, route }),
    });
  }
  const held = residueSaid(refused, true);
  if (open.length === 0) {
    return turn('waiting', 'agent', {
      who: MASTER,
      act: say('standing.act.settleResidueRefusal', { refused: held }),
      rule: say('releases.rule.residueRefused', { refused: held, route }),
    });
  }
  const versions = residueSaid(open);
  return turn('waiting', 'agent', {
    who: MASTER,
    act: say('standing.act.recordResidueEach', { versions }),
    rule: say('releases.rule.residueHeldPartly', { versions, refused: held, route }),
  });
}

function untestedTurn(f: TurnFacts): Turn | null {
  const t = f.testing;
  if (!t || t.total === 0 || t.proven === t.total) return null;
  if (t.unreached) return skippedTurn(f, t.environment, t.unreached);
  // nothing a judge on this environment could take stands open: the review is the approver's
  if (t.afterRelease) return null;
  return turn('waiting', 'agent', {
    who: t.judge === 'independent' ? say('standing.who.independentJudge') : MASTER,
    act: say('standing.act.judgeReleaseOn', { v: f.version, environment: t.environment }),
    rule: say('releases.rule.notJudgedOn', {
      environment: t.environment,
      proven: t.proven,
      total: t.total,
    }),
  });
}

function skippedTurn(f: TurnFacts, environment: string, unreached: readonly string[]): Turn {
  const act = say('standing.act.addSkippedRoute', { v: f.version });
  const missing = [...new Set(unreached)].join('; ');
  const rule = say('releases.rule.allSkipped', { environment, missing });
  if (f.viewer?.agency === 'human' && f.viewer.isAdmin) {
    return turn('waiting', 'you', { who: YOU, act, rule });
  }
  if (f.admins.length === 0) {
    return turn('stuck', 'none', {
      who: holdersWho(f.admins),
      act: nobodyHoldsAct(act, 'project.admin'),
      rule,
    });
  }
  return turn('waiting', 'person', { who: holdersWho(f.admins), act, rule });
}

function confirmTurn(f: TurnFacts, bindingId: string): Turn {
  const route = `POST /api/projects/${f.projectId}/integrations/${bindingId}/confirm-prod-deploy`;
  const act = say('standing.act.confirmProdDeploy', { v: f.version });
  const rule = say('releases.rule.awaitsProdConfirm', { route });
  if (f.viewer?.agency === 'human' && f.viewer.isAdmin) {
    return turn('needs_you', 'you', { who: YOU, act, rule });
  }
  if (f.admins.length === 0) {
    return turn('stuck', 'none', {
      who: holdersWho(f.admins),
      act: nobodyHoldsAct(act, 'project.admin'),
      rule,
    });
  }
  const approver = f.approval?.decidedBy?.name;
  const who = approver && f.admins.includes(approver) ? [approver] : f.admins;
  return turn('waiting', 'person', { who: holdersWho(who), act, rule });
}

const confirmEffect = (f: TurnFacts) =>
  f.confirmsProduction ? { effect: say('releases.effect.confirmAfterApproval') } : {};

const nobodyApproves = (rule: Said): Turn =>
  turn('stuck', 'none', {
    who: holdersWho([]),
    act: nobodyHoldsAct(say('standing.act.approve'), 'releases.approve'),
    rule,
  });

function approvalTurn(f: TurnFacts): Turn {
  const a = f.approval;
  if (a?.decision === null) {
    const untested = untestedTurn(f);
    if (untested) return untested;
  }
  if (!a && f.required && f.approvalEnforced !== false && f.approvers.length === 0)
    return nobodyApproves(say('releases.rule.approverUnnamed'));
  if (!a) {
    const route = f.runId
      ? `POST /api/projects/${f.projectId}/release-batches/${f.runId}/approvals`
      : `POST /api/projects/${f.projectId}/release-batches/<runId>/approvals`;
    return turn('waiting', 'agent', {
      who: MASTER,
      act: say('standing.act.askApproval'),
      rule: say('releases.rule.noRequest', { route }),
    });
  }
  // an ask where no approval is required or enforced holds nothing: the release waits on its master's next act (ISS-1537)
  if (a.decision === null && (!f.required || f.approvalEnforced === false)) {
    return turn('waiting', 'agent', {
      who: MASTER,
      act: say('standing.act.nextAttempt', { v: f.version }),
      rule: say('releases.rule.askOptional', { name: a.requestedBy.name }),
    });
  }
  const rule = say('releases.rule.asked', { name: a.requestedBy.name });
  if (viewerDecides(f.viewer, f.owes, false) && a.decision === null) {
    return turn('needs_you', 'you', {
      who: YOU,
      act: say('standing.act.approveOrReturn', { v: f.version }),
      rule,
      ...confirmEffect(f),
    });
  }
  const approvers = f.approvers.map((a) => a.name);
  if (approvers.length === 0) return nobodyApproves(say('releases.rule.noneLeft', { rule }));
  return turn('waiting', 'person', {
    who: holdersWho(approvers),
    act: say('standing.act.approve'),
    rule,
    ...confirmEffect(f),
  });
}

function promotionTurn(f: TurnFacts, branch: string): Turn {
  const act = say('standing.act.reviewAndPromote', { v: f.version });
  const rule = say('releases.rule.landedOwesPromotion', { branch });
  if (f.owes('release.cut').by === 'master')
    return turn('waiting', 'agent', { who: MASTER, act, rule });
  if (f.viewer?.isAdmin) return turn('needs_you', 'you', { who: YOU, act, rule });
  if (f.admins.length === 0) {
    return turn('stuck', 'none', {
      who: holdersWho(f.admins),
      act: nobodyHoldsAct(act, 'project.admin'),
      rule,
    });
  }
  return turn('waiting', 'person', { who: holdersWho(f.admins), act, rule });
}

function landedTurn(f: TurnFacts): Turn {
  const branch = f.landedOn ?? '';
  const settled = f.standing?.settled;
  if (settled?.kind === 'superseded') {
    return doneOn(
      say('releases.rule.landedSuperseded', { branch, live: settled.by, why: settled.why }),
    );
  }
  if (settled?.kind === 'live') {
    return doneOn(say('releases.rule.landedLive', { branch, why: settled.why }));
  }
  if (!f.required && !f.production) return doneOn(say('releases.rule.landedDelivered', { branch }));
  const live = servedThrough(f.released, f.version) ?? f.servedBy ?? null;
  if (live) return doneOn(say('releases.rule.landedServedThrough', { branch, live }));
  if (f.promotedBy != null) {
    const route = `POST /api/projects/${f.projectId}/release-records`;
    return recordTurn(
      f,
      say('releases.rule.landedPromoted', { branch, number: f.promotedBy, route }),
    );
  }
  if (f.standing?.promoted) {
    return recordTurn(f, say('releases.rule.landedPromotionGiven', { branch }));
  }
  if (!f.required) return promotionTurn(f, branch);
  const untested = untestedTurn(f);
  if (untested) return untested;
  const rule = say('releases.rule.landedOwesProduction', { branch });
  const act = say('standing.act.reviewAndPromote', { v: f.version });
  if (viewerDecides(f.viewer, f.owes, false))
    return turn('needs_you', 'you', { who: YOU, act, rule });
  const approvers = f.approvers.map((a) => a.name);
  if (approvers.length === 0) {
    return turn('stuck', 'none', {
      who: holdersWho(approvers),
      act: nobodyHoldsAct(act, 'releases.approve'),
      rule,
    });
  }
  return turn('waiting', 'person', { who: holdersWho(approvers), act, rule });
}

function personMergesTurn(f: TurnFacts, n: number): Turn {
  const says = {
    act: say('standing.act.mergeInOrder'),
    rule: say('releases.rule.personMerges', { n, requests: agrees(n, 'request', 'requests') }),
  };
  if (f.viewer?.mayApprove && f.viewer.agency === 'human') {
    return turn('waiting', 'you', { who: YOU, ...says });
  }
  return turn('waiting', 'person', { who: holdersWho(f.approvers.map((a) => a.name)), ...says });
}

function recordTurn(
  f: TurnFacts,
  rule: Said = say('releases.rule.mergedAwaitsRecord', { v: f.version }),
): Turn {
  const act = say('standing.act.recordRelease');
  if (f.owes('release.record').by === 'master') {
    return turn('waiting', 'agent', { who: MASTER, act, rule });
  }
  const approvers = f.approvers.map((a) => a.name);
  if (f.viewer?.agency === 'human' && f.viewer.mayApprove) {
    return turn('waiting', 'you', { who: YOU, act, rule });
  }
  return turn('waiting', 'person', { who: holdersWho(approvers), act, rule });
}

function runningTurn(f: TurnFacts): Turn {
  const carried = f.job && f.job.state !== 'none';
  const waits = f.job ? releaseJobAct(f.job) : say('standing.act.starting');
  return turn('moving', 'agent', {
    who: RELEASE_RUN,
    act: f.inFlight ? IN_FLIGHT_ACT[f.inFlight] : waits,
    rule: say(carried ? 'releases.rule.jobCarriesRun' : 'releases.rule.inProgress'),
  });
}

function baseTurnOf(f: TurnFacts): Turn {
  switch (f.state) {
    case 'draft':
      return draftTurn(f);
    case 'awaiting_approval':
      return approvalTurn(f);
    case 'returned':
      return turn('waiting', 'agent', {
        who: MASTER,
        act: say('standing.act.answerReturn'),
        rule: f.approval?.reason
          ? say('releases.rule.returnedWhy', { why: f.approval.reason })
          : say('releases.rule.returned'),
      });
    case 'in_progress':
      if (f.merges !== null && f.merges > 0 && f.owes('release.merge').by === 'person') {
        return personMergesTurn(f, f.merges);
      }
      if (f.merges !== null && f.merges > 0) {
        return turn('waiting', 'agent', {
          who: MASTER,
          act: say('standing.act.mergeInOrder'),
          rule: say('releases.rule.acceptedMerges', {
            n: f.merges,
            requests: agrees(f.merges, 'request', 'requests'),
          }),
        });
      }
      if (f.prodConfirm) return confirmTurn(f, f.prodConfirm.bindingId);
      if (f.merges === 0 && f.promotion) return recordTurn(f);
      if (f.merges === 0 && f.unmarked && f.unmarked.length > 0) {
        return turn('waiting', 'agent', {
          who: MASTER,
          act: say('standing.act.markRosterMerged'),
          rule: say('releases.rule.mergedAwaitsMarks', { issues: f.unmarked.join(', ') }),
        });
      }
      return runningTurn(f);
    case 'shipped':
      return (
        partlyShippedTurn(f, turn) ??
        postDeployOwedTurn(f, turn) ?? { attentionGroup: 'done', waitingOn: NOBODY }
      );
    case 'landed':
      return landedTurn(f);
    case 'failed':
    case 'aborted':
      return { attentionGroup: 'stopped', waitingOn: NOBODY };
  }
}

export function turnOf(f: TurnFacts): Turn {
  const hold = f.standing?.hold ?? null;
  const now = f.now ?? new Date();
  return f.state === 'draft'
    ? heldDraft(baseTurnOf(f), hold, f.joinedSinceHold ?? [], now)
    : heldOver(baseTurnOf(f), hold, now);
}

export {
  afterReleaseOnlyOf,
  type CountedCriterion,
  proofOf,
  sumTotals,
  totalsOf,
  unreachedOf,
} from './release-criteria-totals.js';
