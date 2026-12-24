// The owner's one evening message (ISS-1855, REQ-130 BC-4, BC-5): the day's asks with their record,
// status and what each waits on, naming an ask past its due with no word since; a day with nothing
// slipped is one line. Composed from the records alone, in plain words, and told by the sweep
// (`owner-summary-sweep.ts`). It asks nothing of an agent and moves no ask.

import { and, eq, gte, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { type OwnerAskRow, slippedAsk } from './owner-ask-store.js';

/** The day an evening message covers. */
const DAY_MS = 86_400_000;

export interface OwnerAskSummary {
  projectId: string;
  title: string;
  /** Null where nothing slipped: the title is the whole message. */
  body: string | null;
  asks: number;
  slipped: number;
}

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
    .selectDistinct({ projectId: supportActions.projectId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'reply'),
        gte(supportActions.createdAt, since),
        sql`${supportActions.input} ->> 'tookAsk' = 'true'`,
      ),
    );
  return [...new Set([...rows.map((r) => r.projectId), ...taken.map((r) => r.projectId)])];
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

function lineOf(a: OwnerAskRow, now: Date): string {
  const due = a.dueAt.toISOString().slice(0, 16).replace('T', ' ');
  const parts = [
    `${a.what} (${a.askedBy}, carried by ${a.carriedBy})`,
    STATUS_WORDS[a.status],
    a.waitsOn ? `waits on ${a.waitsOn}` : null,
    a.status === 'open' ? `due ${due} UTC` : null,
    slippedAsk(a, now) ? 'past its due with no word since' : null,
    a.note ? `last word: ${a.note}` : null,
  ];
  return parts.filter(Boolean).join('; ');
}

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
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'reply'),
        gte(supportActions.createdAt, since),
        sql`${supportActions.input} ->> 'tookAsk' = 'true'`,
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
  if (asks.length === 0 && unrecorded.length === 0) return null;
  const slipped = asks.filter((a) => slippedAsk(a, now));
  const noun = asks.length === 1 ? 'ask' : 'asks';
  if (slipped.length === 0 && unrecorded.length === 0) {
    return {
      projectId,
      title: `Today: ${asks.length} ${noun}, none slipped`,
      body: null,
      asks: asks.length,
      slipped: 0,
    };
  }
  return {
    projectId,
    title: `Today: ${asks.length} ${noun}, ${slipped.length + unrecorded.length} slipped`,
    body: [
      ...asks.map((a) => `- ${lineOf(a, now)}`),
      ...unrecorded.map(
        (at) =>
          `- an ask taken at ${at.toISOString().slice(11, 16)} UTC has no record: no owner, no due time`,
      ),
    ].join('\n'),
    asks: asks.length + unrecorded.length,
    slipped: slipped.length + unrecorded.length,
  };
}
