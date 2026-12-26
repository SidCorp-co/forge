// An ask is keyed on the standing of the item it is about, never on the run that made it; while that standing is unchanged it is asked once, and a reasoned decision on it answers it.

import type { ItemStanding, StandingSubjectKind, StewardCite } from '@forge/contracts/steward';
import { and, desc, eq, gte, inArray, isNotNull, isNull, like, or, sql } from 'drizzle-orm';
import { type ItemDecision, reasonedDecisionsOnItems } from '../comments/index.js';
import { db, type Tx } from '../db/client.js';
import { stewardActs, stewardRuns } from '../db/schema-steward-runs.js';
import {
  newestHoldingBlockerAt,
  type ReasonedDecision,
  reasonedDecisionsOn,
} from '../issues/index.js';
import { heldStewardOf } from './account.js';
import { waitsOnPerson } from './ask-addressee.js';
import { decisionSubjectOf } from './decision-subject-of.js';
import { stewardPorts } from './ports.js';
import { questionOfBasis } from './standing-question.js';

export const WAKE_DOOR = 'WAKE master.wake steward';

export const ASK_ON_ITEM_DOOR = 'ASK question on its item';

/** The lock makes a second run asking at once read the ask the first wrote, so the item is asked once. */
export async function lockAsksOn(tx: Tx, projectId: string, about: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`steward-ask:${projectId}:${about}`}, 0))`,
  );
}
const NOTIFY_HOLDERS = 'NOTIFY %';
const toldHolders = (door: string) => door.startsWith('NOTIFY ');

export interface AskRow {
  id: string;
  door: string;
  at: Date;
  subjectKind: StandingSubjectKind;
  subjectId: string;
  subjectKey: string;
  basis: string | null;
  masterAsk: string | null;
  settledAt: Date | null;
  wrote: StewardCite | null;
  did: string;
}

const askColumns = {
  id: stewardActs.id,
  door: stewardActs.door,
  at: stewardActs.at,
  subjectKind: stewardRuns.subjectKind,
  subjectId: stewardRuns.subjectId,
  subjectKey: stewardRuns.subjectKey,
  basis: stewardRuns.basis,
  masterAsk: stewardActs.masterAsk,
  settledAt: stewardActs.askSettledAt,
  wrote: stewardActs.wrote,
  did: stewardActs.did,
};

export function aboutKeyOf(ask: Pick<AskRow, 'wrote' | 'masterAsk' | 'subjectKey'>): string {
  if (ask.wrote?.ref) return ask.wrote.ref.toUpperCase();
  const prefix = ask.masterAsk ? /^([A-Z]+-\d+): /i.exec(ask.masterAsk)?.[1] : undefined;
  return (prefix ?? ask.subjectKey).toUpperCase();
}

function aboutKindOf(key: string): StandingSubjectKind {
  return key.startsWith('REQ-') ? 'requirement' : key.startsWith('FB-') ? 'feedback' : 'issue';
}

export const isReleaseAsk = (ask: Pick<AskRow, 'wrote'>): boolean => ask.wrote?.kind === 'release';

export function askItemOf(ask: Pick<AskRow, 'wrote' | 'masterAsk' | 'subjectKey'>): AnsweredOn {
  if (!isReleaseAsk(ask)) {
    const about = aboutKeyOf(ask);
    return { kind: aboutKindOf(about), key: about };
  }
  const carried = ask.masterAsk ? /^([A-Z]+-\d+): /i.exec(ask.masterAsk)?.[1] : undefined;
  const key = (carried ?? ask.subjectKey).toUpperCase();
  return { kind: aboutKindOf(key), key };
}

export interface AnsweredOn {
  kind: StandingSubjectKind;
  key: string;
}

export function answeredOnOf(
  ask: Pick<AskRow, 'wrote' | 'masterAsk' | 'subjectKey' | 'subjectKind'>,
): AnsweredOn[] {
  const about = askItemOf(ask);
  const own = ask.subjectKey.toUpperCase();
  const items: AnsweredOn[] = [about];
  if (own !== about.key) items.push({ kind: ask.subjectKind, key: own });
  return items;
}

export type AskedStanding = Pick<ItemStanding, 'subject' | 'basis' | 'since' | 'stuck'>;

export type AskAnswer = ItemDecision;

const holds = (d: AskAnswer, now: Date) => d.until === null || d.until > now;

/** A decision bounded by a date or condition answers while the standing puts the same question, even through the wait turning stuck or overdue. */
const boundsItself = (d: AskAnswer) => d.until !== null || d.condition !== null;

async function decisionsOn(
  kind: StandingSubjectKind,
  ids: readonly string[],
  except: readonly string[],
): Promise<AskAnswer[]> {
  if (kind !== 'issue') return reasonedDecisionsOnItems(kind, ids, except);
  return (await reasonedDecisionsOn(ids, except)).map((d: ReasonedDecision) => ({
    subjectId: d.issueId,
    at: d.at,
    decision: d.decision,
    why: d.why,
    until: d.until,
    condition: d.condition,
  }));
}

const runAt = sql<
  Date | string | null
>`coalesce(${stewardRuns.startedAt}, ${stewardRuns.queuedAt})`;

type BasisReading = (basis: string) => string;
const asRead: BasisReading = (basis) => basis;

/** The change falls between the run that read the item otherwise and the first that read it as now, so nothing earlier counts. */
async function standingBeganAt(
  standing: AskedStanding,
  read: BasisReading = asRead,
): Promise<Date | null> {
  const stuckSince = read === asRead ? standing.stuck?.since : undefined;
  const floor = new Date(
    Math.max(Date.parse(standing.since), Date.parse(stuckSince ?? standing.since)),
  );
  const runs = await db
    .select({ basis: stewardRuns.basis, at: runAt })
    .from(stewardRuns)
    .where(and(eq(stewardRuns.subjectId, standing.subject.id), isNotNull(stewardRuns.basis)));
  const now = read(standing.basis);
  const times = (alike: boolean) =>
    runs
      .filter((r) => r.at !== null && (read(r.basis as string) === now) === alike)
      .map((r) => new Date(r.at as Date | string).getTime());
  const other = Math.max(-Infinity, ...times(false));
  if (other === -Infinity || other < floor.getTime()) return floor;
  const first = Math.min(Infinity, ...times(true).filter((t) => t > other));
  return first === Infinity ? null : new Date(first);
}

const onStanding = (at: Date, began: Date | null) => began !== null && at >= began;

/** A dated or conditional decision is voided neither by a dependent's blocker moving inside its run nor by the wait turning stuck; a blocker drawn after the decision is a question it never answered. */
export async function answerOf(
  projectId: string,
  standing: AskedStanding,
  now: Date,
  began?: Date | null,
): Promise<AskAnswer | null> {
  const steward = await heldStewardOf(projectId);
  const decisions = (
    await decisionsOn(standing.subject.kind, [standing.subject.id], steward ? [steward] : [])
  ).filter((d) => holds(d, now));
  if (decisions.length === 0) return null;
  const from = began === undefined ? await standingBeganAt(standing) : began;
  const asked = decisions.some(boundsItself)
    ? await standingBeganAt(standing, questionOfBasis)
    : from;
  const blockerAt =
    standing.subject.kind === 'issue'
      ? await newestHoldingBlockerAt(projectId, standing.subject.id)
      : null;
  return (
    decisions.find(
      (d) =>
        (blockerAt === null || d.at >= blockerAt) &&
        (onStanding(d.at, from) || (boundsItself(d) && onStanding(d.at, asked))),
    ) ?? null
  );
}

async function asksOnStanding(projectId: string, standing: AskedStanding, began: Date | null) {
  if (began === null) return [];
  const key = standing.subject.key.toUpperCase();
  const rows = await db
    .select(askColumns)
    .from(stewardActs)
    .innerJoin(stewardRuns, eq(stewardRuns.id, stewardActs.runId))
    .where(
      and(
        eq(stewardActs.projectId, projectId),
        isNull(stewardActs.undoneAt),
        gte(stewardActs.at, began),
        or(
          isNotNull(stewardActs.masterAsk),
          like(stewardActs.door, NOTIFY_HOLDERS),
          eq(stewardActs.door, ASK_ON_ITEM_DOOR),
        ),
        or(
          sql`upper(${stewardActs.wrote} ->> 'ref') = ${key}`,
          sql`upper(${stewardActs.masterAsk}) LIKE ${`${key}: %`}`,
          and(isNull(stewardActs.wrote), eq(stewardRuns.subjectId, standing.subject.id)),
        ),
      ),
    )
    .orderBy(desc(stewardActs.at), desc(stewardActs.id));
  return rows.filter(
    (ask) =>
      aboutKeyOf(ask) === key &&
      (ask.subjectId !== standing.subject.id || ask.basis === standing.basis),
  );
}

const askNothingUntil = (answer: AskAnswer) =>
  answer.until
    ? `Ask nothing before ${answer.until.toISOString()} unless its question changes; write the note.`
    : answer.condition
      ? `Ask nothing while the same act is owed on it, its decision holding on "${answer.condition}"; write the note.`
      : 'Ask nothing until its standing moves; write the note.';

export async function askedAlready(
  projectId: string,
  standing: AskedStanding,
  now: Date,
  asker: AskedStanding | null = null,
): Promise<string | null> {
  const key = standing.subject.key;
  const began = await standingBeganAt(standing);
  const answer = await answerOf(projectId, standing, now, began);
  if (answer) {
    return `${key} has a decision recorded on this standing, so a decision answered it (${answer.at.toISOString()}: ${answer.decision ?? answer.why}). ${askNothingUntil(answer)}`;
  }
  const own = asker && asker.subject.id !== standing.subject.id ? asker : null;
  const ownAnswer = own ? await answerOf(projectId, own, now) : null;
  if (own && ownAnswer) {
    return `${own.subject.key}, whose run asks about ${key}, has a decision recorded on its standing, so a decision answered it (${ownAnswer.at.toISOString()}: ${ownAnswer.decision ?? ownAnswer.why}). ${askNothingUntil(ownAnswer)}`;
  }
  for (const ask of await asksOnStanding(projectId, standing, began)) {
    if (ask.door === ASK_ON_ITEM_DOOR) {
      return `${key}'s question was asked on the item it serves on this standing (${ask.at.toISOString()}), and waits on its answer there. Ask nothing more; write the note.`;
    }
    if (toldHolders(ask.door)) {
      return `the holders of the act ${key} waits on were asked about it on this standing (${ask.at.toISOString()}). Ask nothing until its standing moves; write the note.`;
    }
    if (ask.settledAt === null) {
      return `the master's ask about ${key} on this standing (${ask.at.toISOString()}) still stands. Ask nothing more; write the note.`;
    }
  }
  return null;
}

async function itemIdOf(projectId: string, key: string): Promise<string | null> {
  try {
    return (await decisionSubjectOf(projectId, key)).id;
  } catch {
    return null;
  }
}

/** A decision made before the ask never let it be made (`askedAlready`), so only one at or after it answers an open ask here. */
export async function answeredAsks(
  projectId: string,
  asks: readonly AskRow[],
  now: Date,
): Promise<Set<string>> {
  if (asks.length === 0) return new Set();
  const ids = new Map<string, string | null>();
  const itemsOf = new Map<string, string[]>();
  const byKind = new Map<StandingSubjectKind, Set<string>>();
  // each item first named by an ask that is not its own is looked up side by side, each key once
  const looked = new Map<string, Promise<string | null> | null>();
  for (const ask of asks) {
    for (const on of answeredOnOf(ask)) {
      if (looked.has(on.key)) continue;
      const own = on.key === ask.subjectKey.toUpperCase();
      looked.set(on.key, own ? null : itemIdOf(projectId, on.key));
    }
  }
  const found = new Map(
    await Promise.all([...looked].map(async ([key, id]) => [key, await id] as const)),
  );
  for (const ask of asks) {
    const items: string[] = [];
    for (const on of answeredOnOf(ask)) {
      if (!ids.has(on.key)) {
        const own = on.key === ask.subjectKey.toUpperCase();
        ids.set(on.key, own ? ask.subjectId : (found.get(on.key) ?? null));
      }
      const id = ids.get(on.key);
      if (!id) continue;
      items.push(id);
      byKind.set(on.kind, (byKind.get(on.kind) ?? new Set()).add(id));
    }
    itemsOf.set(ask.id, items);
  }
  const steward = await heldStewardOf(projectId);
  const decided = new Map<string, AskAnswer[]>();
  for (const [kind, kindIds] of byKind) {
    for (const d of await decisionsOn(kind, [...kindIds], steward ? [steward] : [])) {
      decided.set(d.subjectId, [...(decided.get(d.subjectId) ?? []), d]);
    }
  }
  const answered = (ask: AskRow) =>
    (itemsOf.get(ask.id) ?? []).some((id) =>
      (decided.get(id) ?? []).some((d) => holds(d, now) && d.at >= ask.at),
    );
  return new Set(asks.filter(answered).map((ask) => ask.id));
}

/**
 * The open asks the standings `rows` settle. Each ask is read side by side, the reads one item or one
 * release shares asked once: read one after another, a project's thirty asks sent a hundred and
 * seventy statements in a row on the owed read's path (ISS-2304).
 */
export async function asksToSettle(
  projectId: string,
  open: readonly AskRow[],
  rows: readonly ItemStanding[],
  now: Date,
): Promise<string[]> {
  const byKey = new Map(rows.map((r) => [r.subject.key.toUpperCase(), r]));
  const since = await answeredAsks(projectId, open, now);
  const answered = new Map<string, Promise<boolean>>();
  const waits = new Map<string, Promise<string | null>>();
  const once = <T>(held: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
    const was = held.get(key);
    if (was) return was;
    const made = read();
    held.set(key, made);
    return made;
  };
  const settles = async (ask: AskRow): Promise<boolean> => {
    if (isReleaseAsk(ask)) {
      const version = ask.wrote?.ref ?? '';
      const line = await once(
        waits,
        version,
        async () => (await stewardPorts().holdingRelease(projectId, version))?.line ?? null,
      );
      return since.has(ask.id) || !line || !ask.did.includes(line);
    }
    const standing = byKey.get(aboutKeyOf(ask));
    if (!standing || since.has(ask.id)) return true;
    const [person, began] = await Promise.all([
      waitsOnPerson(projectId, standing),
      standingBeganAt(standing),
    ]);
    if (person) return true;
    const off =
      !onStanding(ask.at, began) ||
      (ask.subjectId === standing.subject.id && ask.basis !== standing.basis);
    if (off) return true;
    return once(
      answered,
      standing.subject.key,
      async () => (await answerOf(projectId, standing, now, began)) !== null,
    );
  };
  const settled = await Promise.all(open.map(settles));
  return open.filter((_, i) => settled[i]).map((ask) => ask.id);
}

export async function openMasterAsks(projectId: string): Promise<AskRow[]> {
  return db
    .select(askColumns)
    .from(stewardActs)
    .innerJoin(stewardRuns, eq(stewardRuns.id, stewardActs.runId))
    .where(
      and(
        eq(stewardActs.projectId, projectId),
        isNotNull(stewardActs.masterAsk),
        isNull(stewardActs.askSettledAt),
        isNull(stewardActs.undoneAt),
      ),
    )
    .orderBy(stewardActs.at, stewardActs.id);
}

export async function settleAsks(ids: readonly string[], now: Date): Promise<number> {
  if (ids.length === 0) return 0;
  const settled = await db
    .update(stewardActs)
    .set({ askSettledAt: now })
    .where(and(inArray(stewardActs.id, [...ids]), isNull(stewardActs.askSettledAt)))
    .returning({ id: stewardActs.id });
  return settled.length;
}
