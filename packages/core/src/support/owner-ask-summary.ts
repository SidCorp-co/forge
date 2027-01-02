// The owner's one evening message (ISS-1855, REQ-130 BC-4, BC-5): the day's asks with their record,
// status and what each waits on, naming an ask past its due with no word since and an ask its master
// answered with no mark, promise or record (`untracked-take.ts`); a day with nothing slipped is one line. Composed from the records alone, in plain words, and told by the sweep
// (`owner-summary-sweep.ts`). It asks nothing of an agent and moves no ask.

import { and, eq, gte, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { PROMISE_TOOL, type PromiseOwed, roomPromisesOwed } from './master-promise.js';
import { askTailOf, type OwnerAskRow, slippedAsk } from './owner-ask-store.js';
import { recordWordsOf } from './owner-ask-words.js';
import { MASTER_POST } from './thread-answer.js';
import { type UntrackedTake, untrackedTakeProjects, untrackedTakesOf } from './untracked-take.js';

/** The day an evening message covers. */
const DAY_MS = 86_400_000;

export interface OwnerAskSummary {
  projectId: string;
  title: string;
  /** Null where nothing slipped: the title is the whole message. */
  body: string | null;
  lines: string[];
  asks: number;
  slipped: number;
}

const chargedProject = sql<string>`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text)`;

const isTake = and(
  or(
    eq(supportActions.kind, 'reply'),
    and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, MASTER_POST)),
  ),
  sql`${supportActions.input} ->> 'tookAsk' = 'true'`,
);

/** Projects with an ask the day carried: an open one, or one made or settled within it. */
export async function projectsWithOwnerAsks(now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - DAY_MS);
  const rows = await db
    .selectDistinct({ projectId: supportOwnerAsks.projectId })
    .from(supportOwnerAsks)
    .where(
      or(
        eq(supportOwnerAsks.status, 'open'),
        gte(supportOwnerAsks.createdAt, since),
        gte(supportOwnerAsks.settledAt, since),
      ),
    );
  const taken = await db
    .selectDistinct({ projectId: chargedProject })
    .from(supportActions)
    .where(
      or(
        and(isTake, gte(supportActions.createdAt, since)),
        and(
          eq(supportActions.tool, PROMISE_TOOL),
          sql`${supportActions.output}->'released' IS NULL`,
          sql`(${supportActions.input}->>'dueAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
          sql`NOT EXISTS (SELECT 1 FROM support_actions c WHERE c.tool = ${MASTER_POST}
                AND c.external_id IS NOT NULL AND c.input->>'closes' = ${supportActions.id}::text)`,
        ),
      ),
    );
  return [
    ...new Set([
      ...rows.map((r) => r.projectId),
      ...taken.map((r) => String(r.projectId)),
      ...(await untrackedTakeProjects(now)),
    ]),
  ];
}

export async function projectsWithIssueMoves(now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const rows = (await db.execute(sql`
    SELECT DISTINCT i.project_id::text AS project_id
      FROM kernel_transitions k JOIN issues i ON i.id = k.entity_id
     WHERE k.entity = 'issue' AND k.created_at > ${since}::timestamptz`)) as unknown as {
    project_id: string;
  }[];
  return rows.map((r) => r.project_id);
}

const STATUS_WORDS = { open: 'open', done: 'done', dropped: 'dropped' } as const;

function personLineOf(a: OwnerAskRow, now: Date, record: readonly string[]): string {
  const due = a.dueAt.toISOString().slice(0, 16).replace('T', ' ');
  const newest = [
    record.length > 0 ? `the record now: ${record.join(', ')}` : null,
    a.note ? `newest word: ${a.note}` : null,
  ].filter(Boolean);
  const asked = `${a.what} (${a.askedBy}, carried by ${a.carriedBy})`;
  const parts = [
    ...newest,
    newest.length > 0 ? `asked: ${asked}` : asked,
    STATUS_WORDS[a.status],
    a.waitsOn ? `waits on ${a.waitsOn}` : null,
    a.status === 'open' ? `due ${due} UTC` : null,
    slippedAsk(a, now) ? 'past its due with no word since' : null,
  ];
  return parts.filter(Boolean).join('; ');
}

function lineOf(a: OwnerAskRow, now: Date, record: readonly string[]): string {
  return `${personLineOf(a, now, record)}${a.status === 'open' ? askTailOf(a) : ''}`;
}

const promiseLine = (p: PromiseOwed) =>
  `- ${p.what} (promised in a room): past its due by ${Math.max(1, Math.round(p.sinceMs / 3_600_000))} h with no post keeping it`;

const hhmm = (at: Date) => at.toISOString().slice(11, 16);

const untrackedLine = (t: UntrackedTake) =>
  `- "${t.what}" (asked in a room at ${hhmm(t.askedAt)} UTC, answered there at ${t.answeredAt ? hhmm(t.answeredAt) : 'an unknown time'} UTC) has no record: no owner, no due time`;

/** Minutes within which a record beside a reply that took an ask counts as that ask's record. */
const RECORD_WINDOW_MINUTES = 10;

/**
 * Replies of the day that said they took an ask (`tookAsk`, a fact the agent states on the reply,
 * never read from its words) with no owner ask recorded within ten minutes of them (ISS-1871).
 */
async function unrecordedTakes(projectId: string, now: Date): Promise<Date[]> {
  const since = new Date(now.getTime() - DAY_MS);
  const rows = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        sql`${chargedProject} = ${projectId}`,
        isTake,
        gte(supportActions.createdAt, since),
        sql`${supportActions.input} ->> 'promise' IS NULL`,
        sql`NOT EXISTS (SELECT 1 FROM support_owner_asks a
              WHERE a.project_id = ${projectId}::uuid
                AND a.created_at BETWEEN ${supportActions.createdAt} - make_interval(mins => ${RECORD_WINDOW_MINUTES})
                                     AND ${supportActions.createdAt} + make_interval(mins => ${RECORD_WINDOW_MINUTES}))`,
      ),
    )
    .orderBy(supportActions.createdAt);
  return rows.map((r) => r.at);
}

export async function ownerAskSummaryOf(
  projectId: string,
  now: Date,
): Promise<OwnerAskSummary | null> {
  const since = new Date(now.getTime() - DAY_MS);
  const asks = await db
    .select()
    .from(supportOwnerAsks)
    .where(
      and(
        eq(supportOwnerAsks.projectId, projectId),
        or(
          eq(supportOwnerAsks.status, 'open'),
          gte(supportOwnerAsks.createdAt, since),
          gte(supportOwnerAsks.settledAt, since),
        ),
      ),
    )
    .orderBy(supportOwnerAsks.createdAt);
  const unrecorded = await unrecordedTakes(projectId, now);
  const untracked = await untrackedTakesOf(projectId, now);
  const late = (await roomPromisesOwed(projectId, now)).filter((p) => p.sinceMs > 0);
  if (asks.length === 0 && unrecorded.length + untracked.length + late.length === 0) return null;
  const slipped = asks.filter((a) => slippedAsk(a, now));
  const noun = asks.length === 1 ? 'ask' : 'asks';
  const missed = unrecorded.length + untracked.length + late.length;
  if (slipped.length === 0 && missed === 0) {
    return {
      projectId,
      title: `Today: ${asks.length} ${noun}, none slipped`,
      body: null,
      lines: [],
      asks: asks.length,
      slipped: 0,
    };
  }
  const others = [
    ...unrecorded.map(
      (at) =>
        `- an ask taken at ${at.toISOString().slice(11, 16)} UTC has no record: no owner, no due time`,
    ),
    ...untracked.map(untrackedLine),
    ...late.map(promiseLine),
  ];
  const words = await recordWordsOf(projectId, asks);
  const recordOf = (a: OwnerAskRow) => words.get(a.id) ?? [];
  return {
    projectId,
    title: `Today: ${asks.length} ${noun}, ${slipped.length + missed} slipped`,
    body: [...asks.map((a) => `- ${personLineOf(a, now, recordOf(a))}`), ...others].join('\n'),
    lines: [...asks.map((a) => `- ${lineOf(a, now, recordOf(a))}`), ...others],
    asks: asks.length + missed,
    slipped: slipped.length + missed,
  };
}
