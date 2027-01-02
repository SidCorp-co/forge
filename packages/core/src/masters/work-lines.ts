import type { ReleaseEndedRunHold } from '@forge/contracts/releases';
import type { Admissible, Owed } from './owed.js';
import { holdEnds } from './owed-held.js';
import { endedRunHoldsWork } from './owed-release-gate.js';
import { slotShortfallWork } from './owed-slot-shortfall.js';
import { standingActsWork } from './owed-standings.js';

/** The edge kind that gates dispatch, the one whose blocker's state changes what a master can take. */
const GATING_KIND = 'blocks';

/** Each owed list's items as the digest names them: the line an item is, or the lines (an ended run's issues). */
type ItemOf<T> = T extends readonly (infer I)[] ? I : never;
type OwedKeys = {
  [K in keyof Owed]?: (item: ItemOf<NonNullable<Owed[K]>>) => string | string[];
};
export const SAID_NOT_COUNTED: ReadonlySet<string> = new Set([
  'contentLanguage',
  'liveChecksWaiting',
  'roomIncidents',
  'unprovenRooms',
  'personQuestions',
  'requestSlips',
  'ownerWaitsHeld',
  'releaseHoldsHeld',
  'landedWorkHeld',
]);

const OWED_KEYS: OwedKeys = {
  designs: (d) => `design:${d.workflowId}#r${d.revision}`,
  designApprovals: (d) => `design-approval:${d.workflowId}#r${d.revision}`,
  revisions: (r) => `revision:${r.key}#r${r.revision}`,
  breakdowns: (b) => `breakdown:${b.key}`,
  triages: (t) => `triage:${t.key}${t.proposed ? `|${t.proposed}:${t.act}` : ''}`,
  confirms: (c) => `confirm:${c.feedbackId}`,
  comments: (c) => `comment:${c.commentId}`,
  answers: (a) => `answer:${a.questionId}|${a.outcome?.kind ?? ''}`,
  stewardAsks: (a) => `steward-ask:${a.actId}`,
  questions: (q) => `question:${q.id}`,
  landedWork: (l) => `landed-work:${l.issueId}|${l.mergedAt}`,
  landedWorkHeld: (l) => `landed-work-held:${l.issueId}|${l.recordBy}`,
  wedgedWork: (w) => `wedged-work:${w.issueId}|${w.since}`,
  marks: (m) => `mark:${m.issueId}|${m.commit}`,
  filings: (f) => `filing:${f.commit}`,
  recordings: (r) => `filing-record:${r.issueId}|${r.release ?? ''}`,
  requests: (r) => `request:${r.kind}:${r.key}`,
  carriers: (c) => `carrier:${c.key}`,
  intakeFailures: (f) => `intake-failed:${f.key}|${f.code}`,
  unhandledRoomMessages: (u) =>
    `room-unhandled:${u.roomId}|${u.code}${u.check ? `|${u.check.answered}` : ''}`,
  cases: (c) => `case:${c.id}|${c.why}|${c.messages}`,
  casesUntold: (c) => `case-untold:${c.id}`,
  roomAsks: (a) => (a.heard?.answeredBy ? [] : `room-ask:${a.id}`),
  ownerWaitsToRaise: (o) => `owner-wait-raise:${o.wait}`,
  ownerWaitsHeld: (o) => `owner-wait-held:${o.wait}`,
  requestSlips: (r) => `request-slip:${r.id}|${r.slips.join(',')}`,
  roomIncidents: (i) => `room-incident:${i.id}|${i.word === null ? 'standing' : 'resumed'}`,
  unprovenRooms: (r) => `room-unproven:${r.bindingId}|${r.rid}`,
  parkAnswers: (p) => `park-answer:${p.issueId}|${p.lastCommentAt}`,
  idle: (i) => `idle:${i.idleSince}`,
  slotShortfall: slotShortfallWork,
  unaskedWaits: (u) => `unasked-wait:${u.issueId}|${u.since}`,
  staleWork: (s) => `stale-work:${s.issueId}|${s.lastActivityAt}`,
  ruleFindings: (r) => `rule-card:${r.slug}`,
  productDebt: (d) => `product-debt:${d.day}`,
  stoppedDeploys: (s) => `deploy-stopped:${s.bindingId}|${s.openedAt}`,
  releaseRunsEnded: (r) => `release-run-ended:${r.runId}`,
  cleanupLeft: (c) => `cleanup-left:${c.runId}`,
  reviews: (r) => `review:${r.issueId}|${r.status}|${r.criteria.join(',')}`,
  liveChecks: (c) => `live-check:${c.version}|${c.issueId}`,
  releaseHolds: (h) => `release-hold:${h.issueId}|${h.code}`,
  endedRunHolds: (h) => endedRunHoldsWork([h]),
  documents: (d) => `document:${d.id}`,
  builderRuns: (r) => `builder-run:${r.id}`,
  // the gate's identity: the reason and the issue it names, so a note owed reads the same every sweep
  releaseNotes: (r) => `release-note:${r.issueId}`,
  warnedNotes: (n) => `warned-note:${n.issueId}|${n.problems.join(';')}`,
  // the next merge, so each merge made moves the digest and the master is asked for the one after
  releaseMerges: (m) => `release-merge:${m.runId}|${m.next.number}`,
  releaseApprovals: (r) => `release-approval:${r.runId}`,
  releaseActs: (a) => `release-act:${a.version}|${a.key}`,
  standingActs: (a) => standingActsWork([a])[0] ?? '',
};

/** A hold moves the issue's line when it appears, ends, lapses or is superseded by a decision that ends otherwise, so the master reads the change. */
export const issueLine = (a: Admissible): string => {
  const gates = a.relations
    .filter((r) => r.kind === GATING_KIND)
    .map((r) => `${r.dependsOnKey ?? ''}|${r.blockerStatus ?? ''}`)
    .sort();
  return `issue:${a.issueId}|${a.status}|${gates.join(';')}${ciOf(a)}${a.passedOver ? '|passed-over' : ''}${a.hold ? `|held:${holdEnds(a.hold)}` : ''}`;
};

/** A pull request's check rollup, as the source host projects it. */
type SettledChecks = { total: number; failure: number; pending: number };

/**
 * A pull request's settled CI result (none pending, at least one run) on the head it ran on: a result
 * landing moves the line, so the master is woken over it, and a run still going moves nothing.
 */
function ciOf(a: Admissible): string {
  const settled = (a.pullRequests as { headSha?: string; checks?: SettledChecks }[])
    .filter((pr) => pr.checks && pr.checks.total > 0 && pr.checks.pending === 0)
    .map((pr) => `${pr.headSha ?? ''}:${pr.checks && pr.checks.failure > 0 ? 'red' : 'green'}`)
    .sort();
  return settled.length === 0 ? '' : `|ci:${settled.join(',')}`;
}

export const SLOT_WAIT_LINE = 'run-slots:full';
/** A slot freeing is a child run ending: the line that said the slots were full leaving is a change, not a removal. */
export const SLOT_FREED = 'run-slots:freed';

export function addedSince(before: readonly string[], lines: readonly string[]): Set<string> {
  const had = new Set(before);
  const now = new Set(lines);
  const added = new Set(lines.filter((l) => !had.has(l)));
  if (had.has(SLOT_WAIT_LINE) && !now.has(SLOT_WAIT_LINE)) added.add(SLOT_FREED);
  return added;
}

const keysOf = (list: readonly unknown[] | undefined, key: (i: never) => string | string[]) =>
  (list ?? []).flatMap((i) => key(i as never));

/** One line per thing a master is owed, so the digest moves exactly when the work does. */
export function workLines(admissible: Admissible[], owed: Owed, slotWait: boolean): string[] {
  const wait = slotWait ? [SLOT_WAIT_LINE] : [];
  const ids = Object.entries(OWED_KEYS).flatMap(([list, key]) =>
    keysOf(owed[list as keyof Owed] as readonly unknown[] | undefined, key as never),
  );
  return [...wait, ...admissible.map(issueLine), ...ids].sort();
}

/**
 * The owed work cut to the items whose line is in `added` (ISS-1632): what a delta nudge names. A list
 * the digest does not key (a standing, unkeyed item) is left out, since it never moves a pass; an
 * ended run keeps only the issues that are new.
 */
export function onlyAdded(owed: Owed, added: ReadonlySet<string>): Owed {
  const out: Record<string, unknown> = { ...owed };
  for (const list of Object.keys(owed) as (keyof Owed)[]) {
    const value = owed[list];
    if (!Array.isArray(value)) continue;
    const key = OWED_KEYS[list] as ((i: never) => string | string[]) | undefined;
    if (!key) {
      out[list] = [];
      continue;
    }
    out[list] = value.filter((i) => [key(i as never)].flat().some((k) => added.has(k)));
    if (list === 'endedRunHolds') {
      out[list] = (value as ReleaseEndedRunHold[])
        .map((h) => ({
          ...h,
          issues: h.issues.filter((i) =>
            added.has(`ended-run-hold:${h.runId}|${h.act}|${i.issueId}`),
          ),
        }))
        .filter((h) => h.issues.length > 0);
    }
  }
  return out as unknown as Owed;
}
