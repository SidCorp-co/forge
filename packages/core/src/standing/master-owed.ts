/**
 * The acts the project's open issues, requirements, feedback items and workflows wait on its master
 * for (ISS-1278): the one standing read (`read.ts:openStandings`), each wait passing the one test of
 * naming the master (`lib/master-wait.ts:waitNamesMaster`) that the releases' read applies too.
 * Placement and retirement count each as owed work (`masters/verdict.ts:workWaits`), so a page or the
 * steward saying an item waits on the Master and the box saying `nothing_owed` cannot both stand,
 * unless the master recorded why it waits.
 *
 * A wait naming the master is left out only where its act is counted elsewhere or is not owed yet,
 * each said in {@link LEFT_OUT}, or where the master already recorded why it waits (ISS-1282): a
 * decision on the item, at its own kind's door (`masters/decision-doors.ts`), holding it by a date
 * to come or a condition, read as a requirement's standing reads one ({@link heldIds}). The same
 * reading holds a claimable issue off the master's admissible line (ISS-1297), and an open question
 * owed to the master or a peer off its owed-questions line ({@link questionsNotHeld}, ISS-1401).
 */

import type { ItemStanding, StandingSubject } from '@forge/contracts/steward';
import { sql } from 'drizzle-orm';
import { reasonedDecisionsOnItems } from '../comments/index.js';
import { db } from '../db/client.js';
import { ownMovesOf } from '../feedback/index.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { actChain, innermostAct, waitNamesMaster } from '../lib/master-wait.js';
import { heldByDecision } from '../requirements/index.js';
import { openStandings } from './read.js';

export interface StandingActOwed {
  subject: StandingSubject;
  /** The said key of the act its wait names, read through what wraps it: the act's identity. */
  key: string;
  /** The act as the item's page says it to the master, in English. */
  act: string;
}

/**
 * The acts naming the master that this read does not count, and why. Any act in a wait's chain
 * leaves the wait out, so a requirement's or feedback item's roll-up of an issue's act is left out
 * with the issue's own act.
 */
const LEFT_OUT: Readonly<Record<string, string>> = {
  // claimable: the box's admissible read (`devices/admissible.ts`) counts each for the box whose
  // fence admits it, so a box fenced from the issue is never placed for it
  'issues.standing.act.dispatch': 'claimable issue, counted as admissible',
  'issues.standing.act.buildNext': 'claimable issue, counted as admissible',
  'issues.standing.act.rerun': 'claimable issue, counted as admissible',
  // a draft issue: a person's is the requests read's where the gate is off, a triage's the carriers
  // read's, and an agent's is its own work in progress (REQ-76 BC-9, ISS-840)
  'issues.standing.act.takeOnOrDrop': 'a draft issue, counted by the requests and carriers reads',
  // a requirement's or feedback item's wait on its issue: that issue's own standing, in this read
  'standing.act.onIssue': "the issue's own act, counted once on the issue",
  // a feedback item's wait on the release run carrying its carriers: the release's own act, which
  // the releases' read counts (`release-batch/master-owed-acts.ts`, ISS-1295)
  'standing.act.onRelease': "the release's own act, counted once on the release",
  // a feedback item's draft carrier: the carrier issue's own act, which the carriers read names (ISS-840)
  'standing.act.takeOn': "the draft carrier's own act, counted once on the carrier",
  // the carrier issue waits on a person's answer or act first; its own standing names the master
  // once that comes, and is counted then
  'standing.act.moveOnAnswered': 'waits on an answer first',
  'standing.act.moveOn': 'waits on a person first',
  // owed from its date: `feedback/owed-triage.ts:owedTriages` counts it once the snooze ends
  'feedback.act.triageAfterSnooze': 'snoozed until its date',
};

function counted(item: ItemStanding): boolean {
  const w = item.waitingOn;
  return waitNamesMaster(w) && !actChain(w.says.act).some((a) => Object.hasOwn(LEFT_OUT, a.key));
}

/** The rule a requirement's standing names where a decision on it holds its wait (`requirements/standing-held.ts:heldRule`). */
const HELD_RULE = 'requirements.rule.heldByDecision';

type Decided = Parameters<typeof heldByDecision>[0] & {
  subjectId: string;
  decision?: string | null;
  actorType?: string;
  actorId?: string;
};

/** The decision that holds an issue: what it says, why, and what ends it (a date or a condition). */
export interface IssueHold {
  decision: string | null;
  why: string;
  until: string | null;
  condition: string | null;
  /** Who recorded the decision, as `<actor type>:<actor id>`; null where the read did not carry it. */
  by: string | null;
  /** When this hold began: the first of the unbroken decisions before the newest that end it the same way (FB-1548 c1). */
  heldSince: string | null;
}

/** The newest reasoned decision on each of these items of one kind, by the item's id. */
async function decisionsOn(
  kind: 'issue' | 'feedback' | 'workflow',
  ids: readonly string[],
): Promise<Map<string, Decided[]>> {
  const all: Decided[] =
    kind === 'issue'
      ? (await reasonedDecisionsOn(ids)).map((d) => ({ ...d, subjectId: d.issueId }))
      : await reasonedDecisionsOnItems(kind, ids);
  const bySubject = new Map<string, Decided[]>();
  for (const d of all) bySubject.set(d.subjectId, [...(bySubject.get(d.subjectId) ?? []), d]);
  return bySubject;
}

async function newestDecisions(
  kind: 'issue' | 'feedback' | 'workflow',
  ids: readonly string[],
): Promise<Map<string, Decided>> {
  const newest = new Map<string, Decided>();
  for (const [id, ds] of await decisionsOn(kind, ids)) if (ds[0]) newest.set(id, ds[0]);
  return newest;
}

const endsAlike = (a: Decided, b: Decided) =>
  (a.until?.getTime() ?? null) === (b.until?.getTime() ?? null) &&
  (a.condition ?? null) === (b.condition ?? null);

/**
 * When the hold the newest of these decisions (newest first) makes began (FB-1548 c1): the oldest
 * of the unbroken run before it that ends the same way, none older than `since`, so writing the same
 * hold again with the same end leaves it a hold a pass has already read.
 */
export function heldSince(decisions: readonly Decided[], since: Date): Date | null {
  const [newest] = decisions;
  if (!newest) return null;
  let first = newest;
  for (const d of decisions.slice(1)) {
    if (!endsAlike(d, newest) || d.at.getTime() < since.getTime()) break;
    first = d;
  }
  return first.at;
}

/**
 * The parked issues an answer kept parked (`stillWaits`, ISS-257): the park's newest answered round
 * carries a hold that names no blocking issue, and was answered after the park was entered. The
 * answer is the recorded park decision: its condition is unmet until whoever owes it says so, and
 * the master's one resume act on it is not owed while it stands (ISS-1862, FB-1159), so the stall
 * never counts it. A hold naming an issue waits on that issue, not the master, and is not here.
 */
async function parksKeptByAnswer(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = (await db.execute(sql`
    SELECT i.id::text AS id
      FROM issues i
     WHERE i.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND i.status = 'needs_info'
       AND EXISTS (
         SELECT 1 FROM agent_questions q
          WHERE q.issue_id = i.id AND q.status = 'answered'
            AND q.steps -> -1 -> 'hold' IS NOT NULL
            AND q.steps -> -1 -> 'hold' -> 'blockedBy' IS NULL
            AND (q.steps -> -1 ->> 'answeredAt')::timestamptz >
                COALESCE((SELECT max(k.created_at) FROM kernel_transitions k
                           WHERE k.entity = 'issue' AND k.entity_id = i.id
                             AND k.to_status = 'needs_info'), 'epoch'::timestamptz))
  `)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

const EVER = new Date(0);

/**
 * The wait a decision on an item is read against. A feedback item's wait restarts at each landing
 * of its carrier, which is no move of the item's own (FB-1540): a dated decision holds until its
 * date, and one with a condition holds until the item itself next moves (`ownMove`, its newest
 * triage, route, reopen or snooze). An issue's or workflow's is its own wait.
 */
function heldFrom(
  kind: 'issue' | 'feedback' | 'workflow',
  d: Parameters<typeof heldByDecision>[0],
  since: Date,
  ownMove: Date | null,
): Date {
  if (kind !== 'feedback') return since;
  return d?.until ? EVER : (ownMove ?? since);
}

export function itemHeld(
  kind: 'issue' | 'feedback' | 'workflow',
  d: Parameters<typeof heldByDecision>[0],
  since: Date,
  now: Date,
  ownMove: Date | null = null,
) {
  return heldByDecision(d, heldFrom(kind, d, since, ownMove), now);
}

/** The feedback items whose newest decision holds by a condition alone: the only ones whose own moves are read. */
async function ownMovesFor(
  kind: 'issue' | 'feedback' | 'workflow',
  decided: ReadonlyMap<string, readonly Decided[]>,
): Promise<Map<string, Date>> {
  if (kind !== 'feedback') return new Map();
  const ids = [...decided].flatMap(([id, [d]]) => (d && !d.until && d.condition ? [id] : []));
  return ids.length > 0 ? ownMovesOf(ids) : new Map();
}

/**
 * The items a decision holds: a requirement's standing already names the hold in its rule; an
 * issue's, feedback item's or workflow's newest decision is read by the same rule against when its
 * wait began, so one recorded after it with a date to come or a condition holds it.
 */
async function heldIds(
  items: readonly ItemStanding[],
  now: Date,
): Promise<{ held: Set<string>; holds: Map<string, IssueHold> }> {
  const held = new Set(
    items.filter((i) => i.waitingOn.says.rule.key === HELD_RULE).map((i) => i.subject.id),
  );
  const holds = new Map<string, IssueHold>();
  for (const kind of ['issue', 'feedback', 'workflow'] as const) {
    const ofKind = items.filter((i) => i.subject.kind === kind);
    const decided = await decisionsOn(
      kind,
      ofKind.map((i) => i.subject.id),
    );
    if (kind === 'issue') {
      for (const id of await parksKeptByAnswer(ofKind.map((i) => i.subject.id))) held.add(id);
    }
    const ownMoves = await ownMovesFor(kind, decided);
    for (const i of ofKind) {
      const all = decided.get(i.subject.id) ?? [];
      const d = all[0] ?? null;
      const since = new Date(i.since);
      const ownMove = ownMoves.get(i.subject.id) ?? null;
      const hold = itemHeld(kind, d, since, now, ownMove);
      if (!d || !hold) continue;
      const began = heldSince(all, heldFrom(kind, d, since, ownMove));
      held.add(i.subject.id);
      holds.set(i.subject.id, {
        decision: d.decision ?? null,
        why: d.why,
        until: d.until ? `${d.until.toISOString().slice(0, 16).replace('T', ' ')}Z` : null,
        condition: d.condition ?? null,
        by: d.actorType && d.actorId ? `${d.actorType}:${d.actorId}` : null,
        heldSince: began?.toISOString() ?? null,
      });
    }
  }
  return { held, holds };
}

/**
 * The questions owed to the master or a peer that no decision on their issue holds (ISS-1401, FB-810):
 * the issue's newest decision is read by the rule {@link heldIds} reads, against when the question was
 * asked, so one recorded after it with a date to come or a condition takes it off the owed-questions
 * line until the date passes. A question standing on no issue is never held.
 */
export async function questionsNotHeld<Q extends { issueId: string | null; since: Date }>(
  questions: readonly Q[],
  now: Date = new Date(),
): Promise<Q[]> {
  const issueIds = [...new Set(questions.flatMap((q) => (q.issueId ? [q.issueId] : [])))];
  const newest = await newestDecisions('issue', issueIds);
  return questions.filter(
    (q) => !q.issueId || !heldByDecision(newest.get(q.issueId) ?? null, q.since, now),
  );
}

/** What the master's standings owe: the acts this read counts, and the issues a decision holds. */
export interface MasterStandingsOwed {
  acts: StandingActOwed[];
  /**
   * The issues whose wait on the master a decision of its holds, a claimable one's included (ISS-1297):
   * the admissible line lists each with the hold as data and withholds none (ISS-1893), so one passed
   * over until a date or while a condition holds reads as plain admissible once the date passes or its wait moves.
   */
  heldIssues: ReadonlySet<string>;
  /** The decision holding each held issue, so a line that withholds or keeps it can say which (ISS-1888). */
  holds: ReadonlyMap<string, IssueHold>;
}

/** Every open item whose standing waits on the master, with the act it names, as the standing read orders them. */
export async function masterStandingsOwed(projectId: string): Promise<MasterStandingsOwed> {
  const waits = (await openStandings(projectId)).filter((i) => waitNamesMaster(i.waitingOn));
  const { held, holds } = await heldIds(waits, new Date());
  const acts = waits
    .filter((i) => counted(i) && !held.has(i.subject.id))
    .map((i) => ({
      subject: i.subject,
      key: innermostAct(i.waitingOn.says.act).key,
      act: i.waitingOn.act,
    }));
  const heldIssues = new Set(
    waits
      .filter((i) => i.subject.kind === 'issue' && held.has(i.subject.id))
      .map((i) => i.subject.id),
  );
  return { acts, heldIssues, holds };
}
