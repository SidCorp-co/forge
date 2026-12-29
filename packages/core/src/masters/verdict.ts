import {
  MASTER_IDLE_BEFORE_RETIRE_SECONDS,
  MASTER_NUDGE_REFRESH_SECONDS,
  type MasterFacts,
  type MasterPassModel,
  type MasterVerdict,
} from '@forge/contracts/master-verdict';
import { type Said, say, sayEn, verbatim } from '@forge/contracts/said';
import { mcpLostVerdict } from './mcp-lost.js';
import { retryOwed } from './nudge-retry.js';
import { heldRuns, paneNeedsReplacing } from './pane-spent.js';
import type { PassesQuiet } from './pass-read.js';
import { retireBecause } from './retire-because.js';

/** The digest of a verdict answered before the owed work was composed (`owed-cache.ts:pendingWork`). */
export const PENDING_DIGEST = 'pending';

// FB-1725: a count the composer has not answered yet is no evidence of work, so it neither places a pane nor nudges one.
const composing = (facts: MasterJudged): boolean =>
  facts.nudge.digest === PENDING_DIGEST && !facts.work.poolWaits;

export interface OwedWait {
  on: string;
  act: string;
}

export interface JudgedWork {
  admissible: number;
  owed: number;
  liveChecks: number;
  waits: readonly OwedWait[];
  waiting?: number;
  quiet?: PassesQuiet;
}

export type MasterJudged = Omit<MasterFacts, 'work' | 'nudge'> & {
  work: MasterFacts['work'] & JudgedWork;
  nudge: MasterFacts['nudge'] & {
    digest: string;
    added?: number | null;
    heldSeconds?: number;
  };
};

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
      waiting: work.waiting ?? 0,
      ...(work.quiet ? { quiet: work.quiet } : {}),
    },
    nudge: {
      ...facts.nudge,
      digest: work.digest,
      added: work.added ?? null,
      heldSeconds: work.heldSeconds ?? 0,
    },
  };
}

export interface MasterRecord {
  runnerStatus: string;
  exclusive: boolean;
  passOpen: boolean;
  mcpRestarted?: boolean;
  model?: MasterPassModel;
  paneModel?: MasterPassModel | null;
  archivedAt: string | null;
}

const minutes = (seconds: number) => Math.floor(seconds / 60);

const because = (s: Said) => ({ because: sayEn(s), says: { because: s } });

function runnerAccepts(status: string): boolean {
  return status !== 'draining' && status !== 'disabled';
}

function workWaits(facts: MasterJudged): boolean {
  const { admissible, owed, poolWaits } = facts.work;
  return admissible > 0 || owed > 0 || poolWaits;
}

// Age does not end a refusal: with nothing after it, it is the last thing the pane's account said.
export function limitHeld(limit: MasterFacts['limit']): boolean {
  const { refusal, hooks, turnStartedAgoMs } = limit;
  if (refusal === null || refusal.reason === 'auth' || hooks === 'other') return false;
  return turnStartedAgoMs === null || turnStartedAgoMs >= refusal.agoMs;
}

// ISS-2283: an issue to build, pool work or a person's line wakes at once; owed lines alone wait for news
export function quietHeld(
  facts: MasterJudged,
): { reason: 'read_by_last_pass' | 'quiet_interval'; says: Said } | null {
  const q = facts.work.quiet;
  if (!q || facts.work.admissible > 0 || facts.work.poolWaits) return null;
  if (q.sincePass === 0)
    return { reason: 'read_by_last_pass', says: say('masters.verdict.readByLastPass') };
  const i = q.interval;
  if (!i || i.leftSeconds <= 0 || q.personWaits) return null;
  return {
    reason: 'quiet_interval',
    says: say('masters.verdict.quietInterval', {
      n: q.noAction,
      m: minutes(i.seconds),
    }),
  };
}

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

// A pane still holding runs or job panes is left undriven until they finish.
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

export interface OutdatedHold {
  why: Said;
  heldBy: Said[];
  drain: boolean;
}

// An input one side could not read is no evidence of change; a pane with no placement record is outdated by name.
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
  return { why, heldBy, drain: !declarableWaits(facts) };
}

function declarableWaits(facts: MasterJudged): boolean {
  const { admissible, poolWaits } = facts.work;
  return admissible > 0 || poolWaits;
}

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

// Being outdated decides replacement only, so the pane is nudged on a current master's timing.
function outdatedKept(hold: OutdatedHold): Said {
  return say(hold.drain ? 'masters.verdict.keptDrains' : 'masters.verdict.keptCold', {
    why: hold.why,
    held: hold.heldBy,
  });
}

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

export function nudgeDue(facts: MasterJudged, passOpen: boolean): { due: boolean; because: Said } {
  const { last, digest, since, added = null, heldSeconds = 0 } = facts.nudge;
  const windowPassed = last !== null && last.agoSeconds >= MASTER_NUDGE_REFRESH_SECONDS;
  const due = (d: boolean, s: Said) => ({ due: d, because: s });
  if (!passAsked(facts)) return due(false, say('masters.verdict.nudgeNothingOwed'));
  if (last === null) return due(true, say('masters.verdict.nudgeNever'));
  if (limitHeld(facts.limit)) {
    // A nudge typed after the refusal is queued behind the capped turn: a second would only be read again beside it.
    if (facts.limit.refusal && last.agoSeconds * 1000 < facts.limit.refusal.agoMs) {
      return due(false, say('masters.verdict.nudgeLimitQueued'));
    }
    return windowPassed
      ? due(true, say('masters.verdict.nudgeLimitPassed'))
      : due(false, say('masters.verdict.nudgeLimitInside'));
  }
  if (composing(facts)) return due(false, say('masters.verdict.nudgeComposing'));
  const quiet = quietHeld(facts);
  if (quiet?.reason === 'quiet_interval') return due(false, quiet.says);
  if (last.digest !== digest) {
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

// Every placement is a fresh session: a pass reads its brief from Forge's records, never an earlier conversation.
const resumeOf = (_facts: MasterJudged): null => null;

function placeVerdict(facts: MasterJudged, model: MasterPassModel): MasterVerdict {
  if (!workWaits(facts)) {
    return {
      act: 'withhold',
      reason: 'nothing_owed',
      ...because(say('masters.verdict.nothingClaimable')),
    };
  }
  if (composing(facts)) {
    return {
      act: 'withhold',
      reason: 'owed_composing',
      ...because(say('masters.verdict.owedComposing')),
    };
  }
  const quiet = quietHeld(facts);
  if (quiet) return { act: 'withhold', reason: quiet.reason, ...because(quiet.says) };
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

function waitsNamed(facts: MasterJudged, placed: Said): Said {
  const waits = facts.work.waits;
  if (waits.length === 0) return placed;
  const acts = waits.map((w) => `${w.on}: ${w.act}`).join('; ');
  return say('masters.verdict.actsWait', { verdict: placed, n: waits.length, acts });
}

// Five minutes outlasts a cold start loading MCP servers and plugins, and bounds a dead-on-arrival pane to one window.
export const DEAD_ON_ARRIVAL_SECONDS = 300;

// A second dead arrival in a row is left standing and said: placing a third would only repeat it.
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

function liveChecksWait(facts: MasterJudged, verdict: MasterVerdict): MasterVerdict {
  const n = facts.work.liveChecks;
  const stranded = verdict.act === 'withhold' || (verdict.act === 'keep' && verdict.drain);
  if (n === 0 || !stranded) return verdict;
  return {
    ...verdict,
    ...because(say('masters.verdict.liveChecksWait', { verdict: verdict.says.because, n })),
  };
}

export function masterVerdict(facts: MasterJudged, record: MasterRecord): MasterVerdict {
  return liveChecksWait(facts, judgeMaster(facts, record));
}

function judgeMaster(facts: MasterJudged, record: MasterRecord): MasterVerdict {
  const held = withheld(facts, record);
  if (held) return held;
  const model = record.model ?? 'large';
  if (facts.pane === 'absent') return placeVerdict(facts, model);
  if (
    !record.passOpen &&
    !workWaits(facts) &&
    !facts.work.waiting &&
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
  if (!outdated && nudge.due && paneNeedsReplacing(facts, record, model)) {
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
