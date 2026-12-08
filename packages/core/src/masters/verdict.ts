import {
  MASTER_IDLE_BEFORE_RETIRE_SECONDS,
  MASTER_NUDGE_REFRESH_SECONDS,
  type MasterFacts,
  type MasterPassModel,
  type MasterVerdict,
} from '@forge/contracts/master-verdict';
import { type Said, say, sayEn, verbatim } from '@forge/contracts/said';
import { subagentOver } from '../devices/index.js';
import { mcpLostVerdict } from './mcp-lost.js';
import { retryOwed } from './nudge-retry.js';
import { retireBecause } from './retire-because.js';

/**
 * An act a release's or an open item's standing waits on the master for, as a placement names it
 * (ISS-1278); of `owed`.
 */
export interface OwedWait {
  /** The release's version, or the item's key. */
  on: string;
  act: string;
}

/** The work core read for the project, as the rules below weigh it. */
export interface JudgedWork {
  admissible: number;
  owed: number;
  liveChecks: number;
  waits: readonly OwedWait[];
}

/**
 * The box's facts with the work core read beside them: the admissible and owed counts in `work`,
 * the live verdicts of those owed (ISS-1200), the acts releases and items wait on the master for (ISS-1278), and the
 * digest of that work in `nudge`, so every rule below reads one document.
 */
export type MasterJudged = Omit<MasterFacts, 'work' | 'nudge'> & {
  work: MasterFacts['work'] & JudgedWork;
  /** `added`: how many lines of work are new since the nudge the box echoed; null where core cannot say (ISS-1632). */
  nudge: MasterFacts['nudge'] & {
    digest: string;
    added?: number | null;
    /** Seconds since core first composed this digest: bounds the retry of a nudge that started no turn. */
    heldSeconds?: number;
  };
};

/** The box's facts joined to the work core read for the project. */
export function judged(
  facts: MasterFacts,
  work: JudgedWork & { digest: string; added?: number | null; heldSeconds?: number },
): MasterJudged {
  return {
    ...facts,
    work: {
      ...facts.work,
      admissible: work.admissible,
      owed: work.owed,
      liveChecks: work.liveChecks,
      waits: work.waits,
    },
    nudge: {
      ...facts.nudge,
      digest: work.digest,
      added: work.added ?? null,
      heldSeconds: work.heldSeconds ?? 0,
    },
  };
}

/**
 * What core contributes beside the box's facts: its runner row's status, its master's pass record,
 * and when the project was archived (null while it is not).
 */
export interface MasterRecord {
  runnerStatus: string;
  /** The runner's `exclusive` mark: a box reserved for work that declares what it needs takes no master (ISS-1494). */
  exclusive: boolean;
  passOpen: boolean;
  /** A pane of an earlier session already lost its forge server and was ended for it: a second loss is not restarted again (ISS-1689). */
  mcpRestarted?: boolean;
  /** The tier a pass on the work read this sweep runs on; `large` where the caller names none. */
  model?: MasterPassModel;
  archivedAt: string | null;
}

const minutes = (seconds: number) => Math.floor(seconds / 60);

/** A verdict's reason: its English for the box beside the sentence it was rendered from. */
const because = (s: Said) => ({ because: sayEn(s), says: { because: s } });

function runnerAccepts(status: string): boolean {
  return status !== 'draining' && status !== 'disabled';
}

/** Whether the project has anything a master would be placed for: issues, owed items or a waiting pool job. */
function workWaits(facts: MasterJudged): boolean {
  const { admissible, owed, poolWaits } = facts.work;
  return admissible > 0 || owed > 0 || poolWaits;
}

/**
 * Whether the pane sits behind its account's capacity refusal: the newest thing its conversation
 * says is a quota refusal, and its hooks contradict neither half of that reading — they name no
 * other conversation, and report no turn begun after the refusal. Age does not end it: a refusal
 * with nothing after it is the last thing the pane's account said to it (ISS-1248).
 */
export function limitHeld(limit: MasterFacts['limit']): boolean {
  const { refusal, hooks, turnStartedAgoMs } = limit;
  if (refusal === null || refusal.reason === 'auth' || hooks === 'other') return false;
  return turnStartedAgoMs === null || turnStartedAgoMs >= refusal.agoMs;
}

/** Whether a master pass is owed at all: a pool job is taken under the master, not passed to it. */
function passAsked(facts: MasterJudged): boolean {
  return facts.work.admissible > 0 || facts.work.owed > 0 || limitHeld(facts.limit);
}

function withheld(facts: MasterJudged, record: MasterRecord): MasterVerdict | null {
  if (facts.standing === 'unreadable') {
    return {
      act: 'withhold',
      reason: 'standing_unreadable',
      ...because(say('masters.verdict.standingUnreadable')),
    };
  }
  if (facts.standing === 'stood_down' && facts.pane === 'alive') {
    return {
      act: 'leave',
      reason: 'stood_down',
      ...because(say('masters.verdict.stoodDownAlive')),
    };
  }
  if (facts.restarting !== null) {
    return {
      act: 'withhold',
      reason: 'restarting',
      ...because(say('masters.verdict.restarting', { cause: facts.restarting })),
    };
  }
  if (record.archivedAt !== null) return archivedVerdict(facts, record.archivedAt);
  if (!runnerAccepts(record.runnerStatus)) {
    return {
      act: 'withhold',
      reason: 'runner_not_accepting',
      ...because(say('masters.verdict.runnerNotAccepting', { status: record.runnerStatus })),
    };
  }
  if (record.exclusive) {
    return {
      act: 'withhold',
      reason: 'runner_exclusive',
      ...because(say('masters.verdict.runnerExclusive')),
    };
  }
  if (facts.standing === 'stood_down') {
    return {
      act: 'withhold',
      reason: 'stood_down',
      ...because(say('masters.verdict.stoodDown')),
    };
  }
  if (!facts.terminal) {
    return {
      act: 'withhold',
      reason: 'no_terminal',
      ...because(say('masters.verdict.noTerminal')),
    };
  }
  return null;
}

/**
 * An archived project drives no master (ISS-353's soft archive): none is placed, and a standing pane
 * is retired. A pane still holding runs or job panes is left undriven until they finish, so the
 * archive ends no in-flight work; nothing here nudges, so no pass is opened for it.
 */
function archivedVerdict(facts: MasterJudged, archivedAt: string): MasterVerdict {
  const archived = say('masters.verdict.archived', { at: archivedAt });
  if (facts.pane === 'absent') {
    return {
      act: 'withhold',
      reason: 'project_archived',
      ...because(say('masters.verdict.archivedWithheld', { archived })),
    };
  }
  const held: Said[] = [];
  const { unfinished } = facts.idle.children;
  if (unfinished.length > 0) {
    held.push(say('masters.verdict.childrenUnfinished', { names: unfinished.join(', ') }));
  }
  const { working } = heldRuns(facts.holding);
  if (working.length > 0) {
    held.push(say('masters.verdict.heldRuns', { n: working.length, names: working.join('; ') }));
  }
  if (facts.holding.kind === 'unknown') held.push(verbatim(facts.holding.why));
  if (facts.work.jobPanes > 0) {
    held.push(say('masters.verdict.archivedJobPanes', { n: facts.work.jobPanes }));
  }
  if (held.length > 0) {
    return {
      act: 'withhold',
      reason: 'project_archived',
      ...because(say('masters.verdict.archivedHeld', { archived, held })),
    };
  }
  return { act: 'retire', ...because(say('masters.verdict.archivedRetire', { archived })) };
}

/** Why a master that has had no work for the idle window still stays, or null where it may be retired. */
export function idleStay(facts: MasterJudged): Said | null {
  const { noWorkForSeconds, pane, children } = facts.idle;
  const window = MASTER_IDLE_BEFORE_RETIRE_SECONDS;
  if (noWorkForSeconds === null || noWorkForSeconds < window) {
    return say('masters.verdict.idleWindowWork');
  }
  if (children.unfinished.length > 0) {
    return say('masters.verdict.childrenUnfinished', { names: children.unfinished.join(', ') });
  }
  if (!pane) return say('masters.verdict.paneUnheard');
  if (pane.doing !== 'idle') return say('masters.verdict.paneDoing', { doing: pane.doing });
  if (pane.lastEventAgoSeconds < window) {
    return say('masters.verdict.paneReported', {
      event: pane.lastEvent,
      m: minutes(pane.lastEventAgoSeconds),
    });
  }
  if (children.lastClosedAgoSeconds !== null && children.lastClosedAgoSeconds < window) {
    return say('masters.verdict.childClosed', { m: minutes(children.lastClosedAgoSeconds) });
  }
  return null;
}

/**
 * What an outdated pane's replacement waits on: every reason that holds against it, named, and
 * whether it drains. A pane drains, taking no new run, wherever its successor could resume its
 * conversation, so that what it holds runs out and the replacement is reached; a pane whose
 * successor would start cold is not drained, since nothing would be placed in its stead.
 */
export interface OutdatedHold {
  why: Said;
  heldBy: Said[];
  drain: boolean;
}

/** The runs a pane holds, split by whether core reads each one's subagent as over, and why. */
function heldRuns(holding: MasterFacts['holding']): { working: string[]; over: Said[] } {
  const working: string[] = [];
  const over: Said[] = [];
  if (holding.kind !== 'these') return { working, over };
  for (const run of holding.runs) {
    const ended = subagentOver(run.subagent);
    if (ended === null) working.push(run.name);
    else over.push(say('masters.verdict.inherited', { name: run.name, ended }));
  }
  return { working, over };
}

/**
 * Why the pane is outdated, or null where it is current: outdated only where an input it was
 * placed with differs from what the box would hand a pane now, each named — a rebuild of the runner
 * that changes none of them leaves it current. An input one side could not read is no evidence of a
 * change. A pane with no record of what it was placed with, or one the box cannot read, is outdated
 * by name: it was placed by a build older than any that records one, or adopted by a box that never
 * placed it, and what it runs on is not known.
 */
export function outdatedWhy(facts: Pick<MasterFacts, 'placement'>): Said | null {
  const placement = facts.placement;
  if (!placement) return null;
  if (placement.unreadable !== null) {
    return say('masters.verdict.placementUnreadable', { why: placement.unreadable });
  }
  const { placed, now } = placement;
  if (placed === null) {
    return say('masters.verdict.placementUnrecorded');
  }
  const changed = Object.keys(placed)
    .filter((name) => now[name] !== undefined && now[name] !== placed[name])
    .sort()
    .map((name) =>
      say('masters.verdict.inputChanged', {
        name,
        placed: String(placed[name]),
        now: String(now[name]),
      }),
    );
  return changed.length === 0 ? null : say('masters.verdict.inputsChanged', { changed });
}

/** Null where the pane is current, unjudged or absent. */
export function outdatedHold(facts: MasterJudged): OutdatedHold | null {
  const why = outdatedWhy(facts);
  if (facts.pane !== 'alive' || why === null) return null;
  const heldBy: Said[] = [];
  if (!workWaits(facts)) heldBy.push(say('masters.verdict.heldNoWork'));
  const { holding, turn } = facts;
  const { working } = heldRuns(holding);
  if (working.length > 0) {
    heldBy.push(say('masters.verdict.heldRuns', { n: working.length, names: working.join('; ') }));
  }
  if (holding.kind === 'unknown') heldBy.push(verbatim(holding.why));
  if (turn.kind === 'in_turn') heldBy.push(verbatim(turn.what));
  if (turn.kind === 'unknown') heldBy.push(say('masters.verdict.heldTurnUnknown'));
  return { why, heldBy, drain: true };
}

/** An outdated pane nothing holds is replaced, resuming its conversation; null where something holds it. */
function outdatedReplace(
  facts: MasterJudged,
  hold: OutdatedHold,
  model: MasterPassModel,
): MasterVerdict | null {
  if (hold.heldBy.length > 0) return null;
  const inherited = heldRuns(facts.holding).over;
  return {
    act: 'replace',
    reason: 'outdated',
    resume: resumeOf(facts),
    model,
    nudge: passAsked(facts),
    ...because(
      inherited.length === 0
        ? say('masters.verdict.replaceIdle', { why: hold.why })
        : say('masters.verdict.replaceInherits', { why: hold.why, runs: inherited }),
    ),
  };
}

/**
 * A kept pane's account of being outdated: why, what its replacement waits on, and whether it
 * drains. Being outdated decides replacement only, so the pane is nudged on a current master's timing.
 */
function outdatedKept(hold: OutdatedHold): Said {
  return say(hold.drain ? 'masters.verdict.keptDrains' : 'masters.verdict.keptCold', {
    why: hold.why,
    held: hold.heldBy,
  });
}

/** A pane the box cannot hear is ended only where a successor would be placed in its stead. */
export function deafVerdict(facts: MasterJudged, model: MasterPassModel = 'large'): MasterVerdict {
  const left = !workWaits(facts)
    ? say('masters.verdict.deafNoWork')
    : facts.serversReadable !== true
      ? say('masters.verdict.deafNoServers')
      : facts.conversation.elsewhere !== 'none'
        ? say('masters.verdict.deafElsewhere')
        : null;
  if (left) {
    return {
      act: 'leave',
      reason: 'deaf',
      ...because(say('masters.verdict.deafLeave', { left })),
    };
  }
  return {
    act: 'replace',
    reason: 'deaf',
    resume: resumeOf(facts),
    model,
    nudge: passAsked(facts),
    ...because(say('masters.verdict.deafReplace')),
  };
}

/**
 * Whether the master is owed a nudge now. A changed digest waits for the open pass to close; a
 * limited master is asked again every refresh window whatever its pane says, but holds at most one
 * nudge queued behind its refusal (ISS-1688); the same work is asked
 * again only once the window has passed and the last nudge started no turn, a bounded number of times.
 */
export function nudgeDue(facts: MasterJudged, passOpen: boolean): { due: boolean; because: Said } {
  const { last, digest, since, added = null, heldSeconds = 0 } = facts.nudge;
  const windowPassed = last !== null && last.agoSeconds >= MASTER_NUDGE_REFRESH_SECONDS;
  const due = (d: boolean, s: Said) => ({ due: d, because: s });
  if (!passAsked(facts)) return due(false, say('masters.verdict.nudgeNothingOwed'));
  if (last === null) return due(true, say('masters.verdict.nudgeNever'));
  if (limitHeld(facts.limit)) {
    // a nudge typed after the refusal is queued behind the pane's capped turn and delivered when it lifts:
    // a second one would only be read again beside it (ISS-1688)
    if (facts.limit.refusal && last.agoSeconds * 1000 < facts.limit.refusal.agoMs) {
      return due(false, say('masters.verdict.nudgeLimitQueued'));
    }
    return windowPassed
      ? due(true, say('masters.verdict.nudgeLimitPassed'))
      : due(false, say('masters.verdict.nudgeLimitInside'));
  }
  if (last.digest !== digest) {
    // work that only left the board (an item done, an answer read) is nothing to act on (ISS-1632)
    if (added === 0) return due(false, say('masters.verdict.nudgeOnlyGone'));
    return passOpen
      ? due(false, say('masters.verdict.nudgeChangedOpen'))
      : due(true, say('masters.verdict.nudgeChanged'));
  }
  if (windowPassed && retryOwed(since, heldSeconds)) {
    return due(true, say('masters.verdict.nudgeRetry', { since }));
  }
  return due(false, say('masters.verdict.nudgeRead', { since }));
}

/**
 * Every placement is a fresh session: a pass reads its brief from Forge's records and no earlier
 * conversation, so the history one pane accumulates is never re-read by the next (REQ-122 BC-3).
 */
const resumeOf = (_facts: MasterJudged): null => null;

function placeVerdict(facts: MasterJudged, model: MasterPassModel): MasterVerdict {
  if (!workWaits(facts)) {
    return {
      act: 'withhold',
      reason: 'nothing_owed',
      ...because(say('masters.verdict.nothingClaimable')),
    };
  }
  if (facts.conversation.elsewhere === 'running') {
    return {
      act: 'withhold',
      reason: 'conversation_elsewhere',
      ...because(say('masters.verdict.conversationElsewhere')),
    };
  }
  if (facts.conversation.elsewhere === 'unreadable') {
    return {
      act: 'withhold',
      reason: 'conversation_unaskable',
      ...because(say('masters.verdict.conversationUnaskable')),
    };
  }
  const resume = resumeOf(facts);
  return {
    act: 'place',
    resume,
    model,
    nudge: passAsked(facts),
    ...because(waitsNamed(facts, say('masters.verdict.placeFresh', { model }))),
  };
}

/** A placement names each release and item waiting on the master, with its act, so the box's line says why (ISS-1278). */
function waitsNamed(facts: MasterJudged, placed: Said): Said {
  const waits = facts.work.waits;
  if (waits.length === 0) return placed;
  const acts = waits.map((w) => `${w.on}: ${w.act}`).join('; ');
  return say('masters.verdict.actsWait', { verdict: placed, n: waits.length, acts });
}

/**
 * How long a placed pane may go unheard before it is read dead on arrival (ISS-859). A pane is
 * briefed the moment it is up, so its first hook is its brief's `UserPromptSubmit`, seconds after
 * Claude Code starts; five minutes outlasts a cold start loading its MCP servers and plugins, and
 * bounds a pane that came up dead to one window rather than forever.
 */
export const DEAD_ON_ARRIVAL_SECONDS = 300;

/**
 * A pane placed and not heard from inside the window is ended and placed again, once: a second dead
 * arrival in a row is left standing and said, since placing a third would only repeat it.
 */
function deadOnArrival(facts: MasterJudged, model: MasterPassModel): MasterVerdict | null {
  const arrival = facts.arrival;
  if (!arrival || arrival.heard || arrival.placedAgoSeconds < DEAD_ON_ARRIVAL_SECONDS) return null;
  const vars = { pane: arrival.pane, m: minutes(arrival.placedAgoSeconds) };
  if (arrival.deadBefore) {
    return {
      act: 'leave',
      reason: 'dead_on_arrival',
      ...because(say('masters.verdict.deadOnArrivalAgain', vars)),
    };
  }
  return {
    act: 'replace',
    reason: 'dead_on_arrival',
    resume: resumeOf(facts),
    model,
    nudge: passAsked(facts),
    ...because(say('masters.verdict.deadOnArrival', vars)),
  };
}

/**
 * A verdict that leaves no pane able to declare a run, said with the live verdicts that wait on one
 * (ISS-1200): a withheld placement, or a pane kept draining, which the box admits no declaration
 * from. Counted as work, they replace an idle outdated pane; where something else holds it, the wait
 * is named, never dropped.
 */
function liveChecksWait(facts: MasterJudged, verdict: MasterVerdict): MasterVerdict {
  const n = facts.work.liveChecks;
  const stranded = verdict.act === 'withhold' || (verdict.act === 'keep' && verdict.drain);
  if (n === 0 || !stranded) return verdict;
  return {
    ...verdict,
    ...because(say('masters.verdict.liveChecksWait', { verdict: verdict.says.because, n })),
  };
}

/**
 * The whole of the placement and retirement decision for one project's master on one box. An
 * outdated pane that may be replaced is; a deaf one is judged next, since a pane nobody can hear
 * holds nothing an outdated pane is kept for; any other pane is kept and driven, an outdated one
 * draining toward its replacement.
 */
export function masterVerdict(facts: MasterJudged, record: MasterRecord): MasterVerdict {
  return liveChecksWait(facts, judgeMaster(facts, record));
}

/**
 * Whether the pane's last pass is over and nothing it started still runs: its turn ran and ended, no
 * pass is open, it holds no run and no child is unfinished. Work owed after that is a new pass, and
 * a new pass is a new session, so the pane is replaced rather than nudged again.
 */
function passSpent(facts: MasterJudged, record: MasterRecord): boolean {
  if (record.passOpen || facts.nudge.since !== 'ran') return false;
  if (facts.idle.children.unfinished.length > 0 || facts.idle.pane?.doing !== 'idle') return false;
  if (facts.turn.kind !== 'ended' || facts.holding.kind === 'unknown') return false;
  return heldRuns(facts.holding).working.length === 0;
}

function judgeMaster(facts: MasterJudged, record: MasterRecord): MasterVerdict {
  const held = withheld(facts, record);
  if (held) return held;
  const model = record.model ?? 'large';
  if (facts.pane === 'absent') return placeVerdict(facts, model);
  if (
    !record.passOpen &&
    !workWaits(facts) &&
    facts.work.jobPanes === 0 &&
    idleStay(facts) === null
  ) {
    return { act: 'retire', ...because(retireBecause(facts)) };
  }
  const lost = mcpLostVerdict(facts, record.mcpRestarted === true, model, passAsked(facts));
  if (lost) return lost;
  const dead = deadOnArrival(facts, model);
  if (dead) return dead;
  const outdated = outdatedHold(facts);
  const replace = outdated ? outdatedReplace(facts, outdated, model) : null;
  if (replace) return replace;
  if (facts.capability === 'stale') return deafVerdict(facts, model);
  const nudge = nudgeDue(facts, record.passOpen);
  if (!outdated && nudge.due && passSpent(facts, record)) {
    return {
      act: 'replace',
      reason: 'pass_ended',
      resume: resumeOf(facts),
      model,
      nudge: true,
      ...because(say('masters.verdict.passEndedReplace', { why: nudge.because })),
    };
  }
  if (!outdated) return { act: 'keep', nudge: nudge.due, drain: false, ...because(nudge.because) };
  return {
    act: 'keep',
    nudge: nudge.due,
    drain: outdated.drain,
    ...because(
      say('masters.verdict.keptNudge', { kept: outdatedKept(outdated), nudge: nudge.because }),
    ),
  };
}
