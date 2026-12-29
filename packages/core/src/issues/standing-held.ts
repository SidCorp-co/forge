/**
 * The turns of an issue something else holds (`standing.ts:turnOf`): a live blocker first, worded as
 * waiting on its judge where its change landed or on a design where one holds it, and a takeable row
 * the dispatch door withholds, its refusal named. A withheld row reads `stuck`; one behind a blocker
 * reads `stuck` only where that blocker is itself stuck or its own standing was not read, and
 * `queued` behind one that moves or waits its turn (ISS-1072), and `withTimes` says `blocked`.
 */

import type { IssueStatus } from '@forge/contracts/issue-machine';
import { ISSUE_RESOLVED_STATUSES } from '@forge/contracts/issue-machine';
import type {
  IssueAttentionGroup,
  IssueWithheld,
  IssueWithheldCode,
} from '@forge/contracts/issue-standing';
import { type Said, say } from '@forge/contracts/said';
import { holdersWho, nobodyHoldsAct } from '@forge/contracts/standing';
import type { VerifiedJudge } from '@forge/contracts/verified-rule';
import { heldByDecision } from '../lib/held-by-decision.js';
import { waitNamesMaster } from '../lib/master-wait.js';
import type { IssueStandingInput, StandingEdge, Turn } from './standing.js';
import { wait } from './standing-wait.js';
import { landedWait } from './strand-rules.js';

const SETTLED: readonly string[] = ISSUE_RESOLVED_STATUSES;
const DATED_HOLD_OUTLASTS_PARK = new Date(0);
const named = (name: string) => say('standing.who.named', { name });

/** A landed blocker waits on a judge only where the project's policy declares one (ISS-1068). */
export const awaitsJudge = (e: StandingEdge, judge: VerifiedJudge | null) =>
  landedWait(e.status, { merged: e.merged, judge })?.on === 'judge';

const RUNNING = say('issues.standing.act.running');
const NEEDS_PERSON = say('issues.standing.act.needsPerson');
const PAUSED = say('issues.standing.act.paused');
const CAME_BACK = say('issues.standing.act.cameBack');
const NOT_STARTED = say('issues.standing.act.notStarted');
const LANDED_WAITS_JUDGE = say('issues.standing.act.landedWaitsJudge');

/** What a dependent waits on its live blocker to do, by the blocker's own status. */
export function blockerAct(status: IssueStatus): Said {
  if (status === 'in_progress') return RUNNING;
  if (status === 'needs_info' || status === 'draft') return NEEDS_PERSON;
  if (status === 'on_hold') return PAUSED;
  if (status === 'reopen') return CAME_BACK;
  return NOT_STARTED;
}

/**
 * Every act a dependent's wait names while its blocker is still live, whichever step that blocker is
 * on (`blockerAct`, and its landed change awaiting a judge): moving among them is the blocker moving
 * inside its own run, never the blocker settling. A design hold on a settled blocker is not among
 * them, nor is the blocker's settling, which ends the wait on it (ISS-804).
 */
export const LIVE_BLOCKER_ACT_KEYS: ReadonlySet<string> = new Set(
  [RUNNING, NEEDS_PERSON, PAUSED, CAME_BACK, NOT_STARTED, LANDED_WAITS_JUDGE].map((s) => s.key),
);

/**
 * A dependent's turn behind `blocker`, whose own group is `blockerGroup` (undefined where its standing
 * was not read). It waits on a blocker that moves, waits its turn or is paused; it is stuck where the
 * blocker is stuck (nobody holds it, or its own wait fell overdue) or where nothing says it is not.
 */
export function blockerTurn(
  blocker: StandingEdge,
  judge: VerifiedJudge | null,
  blockerGroup: IssueAttentionGroup | undefined,
): Turn {
  const design = SETTLED.includes(blocker.status) ? blocker.designHold : null;
  const judged = awaitsJudge(blocker, judge);
  return {
    group: blockerGroup === undefined || blockerGroup === 'stuck' ? 'stuck' : 'queued',
    waitingOn: wait(
      'issue',
      named(blocker.key),
      design
        ? say('issues.standing.act.designApproval')
        : judged
          ? LANDED_WAITS_JUDGE
          : blockerAct(blocker.status),
      design
        ? say('issues.rule.blockedDesign', { key: blocker.key, design })
        : judged
          ? say('issues.rule.blockedLanded', { key: blocker.key })
          : say('issues.rule.blocked', { key: blocker.key }),
      blocker.key,
    ),
  };
}

// the project document is declared by a holder of project.admin (`project-config/routes.ts`), so a
// policy refusal names them
const WITHHELD_ACT: Record<
  Exclude<IssueWithheldCode, 'ISSUE_SCOPE_HELD'>,
  { who: Said | 'admins'; act: Said }
> = {
  POLICY_UNDECLARED: { who: 'admins', act: say('issues.standing.act.declarePolicy') },
  POLICY_STATE_UNDECLARED: { who: 'admins', act: say('issues.standing.act.declarePolicyState') },
  CONTRACT_WAIT_UNSETTLED: {
    who: say('issues.standing.who.contractProvider'),
    act: say('issues.standing.act.approveContract'),
  },
  PATTERN_REVIEW_PENDING: {
    who: say('issues.standing.who.patternReviewer'),
    act: say('issues.standing.act.decidePattern'),
  },
};

/**
 * A takeable issue no master is handed: stuck, the dispatch door's refusal named as its rule. A
 * scope hold waits on the issue whose live run holds it, which ends it without anybody's act.
 */
export function withheldTurn(withheld: IssueWithheld, admins: readonly string[]): Turn {
  const rule = say('issues.rule.withheld', { code: withheld.code, detail: withheld.detail });
  if (withheld.code === 'ISSUE_SCOPE_HELD') {
    const act = say('issues.standing.act.running');
    return {
      group: 'stuck',
      waitingOn: wait('issue', named(withheld.holder), act, rule, withheld.holder),
    };
  }
  const owed = WITHHELD_ACT[withheld.code];
  const nobody = owed.who === 'admins' && admins.length === 0;
  const who = owed.who === 'admins' ? holdersWho(admins) : owed.who;
  const act = nobody ? nobodyHoldsAct(owed.act, 'project.admin') : owed.act;
  return {
    group: 'stuck',
    waitingOn: wait('person', who, act, rule, withheld.code),
  };
}

/**
 * A wait on the master that a decision of the master holds by a date still to come or a condition reads
 * paused and names the decision, never queued on the master with a due date running (ISS-1751): the
 * master's pass lists the row held (`standing/master-owed.ts:heldIds` reads the same rule), so the
 * standing says the same. It keeps its wait on the master, and past the date it reads as before.
 */
export function heldTurn(turn: Turn, input: IssueStandingInput, since: Date): Turn {
  if (turn.group === 'done' || !waitNamesMaster(turn.waitingOn)) return turn;
  const from =
    input.status === 'on_hold' && input.decision?.until ? DATED_HOLD_OUTLASTS_PARK : since;
  const held = heldByDecision(input.decision ?? null, from, input.now);
  if (!held) return turn;
  const w = turn.waitingOn;
  const rule = say('requirements.rule.heldByDecision', {
    rule: w.says.rule,
    until: held.until,
    why: held.why,
  });
  return { group: 'paused', waitingOn: wait(w.kind, w.says.who, w.says.act, rule, w.ref) };
}
