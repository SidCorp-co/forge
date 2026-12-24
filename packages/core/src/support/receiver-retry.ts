// A receiver turn that timed out while its session was reaped (ISS-2161, ISS-2190) is tried again while

import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { type ActionRow, insertAction } from './store.js';
import {
  answersOfRow,
  answersThread,
  postAnswersOf,
  postProjectOf,
  postSettlesFailed,
} from './thread-answer.js';
import { treeFactsOf } from './tree-facts.js';

export function splitOverdue<R extends Pick<ActionRow, 'output'>>(
  rows: readonly R[],
  tries: number,
): { again: R[]; spent: R[] } {
  const again: R[] = [];
  const spent: R[] = [];
  for (const r of rows) {
    const attempt =
      (r.output as { receiver?: { attempt?: number } } | null)?.receiver?.attempt ?? 0;
    (attempt < tries ? again : spent).push(r);
  }
  return { again, spent };
}

export const notStartedBoundMs = (waitMs: number, tries: number): number => waitMs * tries;

const FAILED = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.output}->'receiver'->>'state' = 'failed')`;
const settled = sql`jsonb_set(${supportActions.output}, '{receiver,state}', '"placed"'::jsonb)`;

/**
 * The failed messages of the window that something already settled (ISS-2190), by the one rule
 * `thread-answer.ts:postSettlesFailed` states; a master post that names nothing settles nothing, so a
 * failed message is never read as answered by an unrelated post. Read as rows and judged in code, so
 * the receiver's retry and the owed read share one definition and not a second copy in SQL.
 */
async function settledFailedOf(now: Date, windowMs: number): Promise<Set<string>> {
  const since = new Date(now.getTime() - windowMs);
  const failed = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      createdAt: supportActions.createdAt,
      projects: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
    })
    .from(supportActions)
    .where(and(FAILED, gt(supportActions.createdAt, since)));
  const done = new Set<string>();
  if (failed.length === 0) return done;
  const rooms = [...new Set(failed.map((m) => m.roomId))];
  const oldest = new Date(Math.min(...failed.map((m) => m.createdAt.getTime())));
  const [posts, placed] = await Promise.all([
    db
      .select({
        roomId: supportActions.roomId,
        thread: supportActions.thread,
        at: supportActions.createdAt,
        tool: supportActions.tool,
        named: sql<unknown>`${postAnswersOf}`,
        project: sql<string | null>`${postProjectOf}`,
      })
      .from(supportActions)
      .where(
        and(
          inArray(supportActions.roomId, rooms),
          gt(supportActions.createdAt, oldest),
          answersThread,
        ),
      ),
    db
      .select({
        roomId: supportActions.roomId,
        thread: supportActions.thread,
        at: supportActions.createdAt,
        projects: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      })
      .from(supportActions)
      .where(
        and(
          inArray(supportActions.roomId, rooms),
          eq(supportActions.kind, 'message_in'),
          sql`${supportActions.output}->'receiver'->>'state' = 'placed'`,
        ),
      ),
  ]);
  for (const m of failed) {
    const projects = answersOfRow(m.projects);
    const before = new Set(
      placed
        .filter((e) => e.roomId === m.roomId && e.thread === m.thread && e.at < m.createdAt)
        .flatMap((e) => answersOfRow(e.projects)),
    );
    const message = { id: m.id, createdAt: m.createdAt, projects };
    const answered = posts.some(
      (p) =>
        p.roomId === m.roomId &&
        p.thread === m.thread &&
        postSettlesFailed(
          { at: p.at, tool: p.tool, answers: answersOfRow(p.named), project: p.project },
          message,
          before,
        ),
    );
    if (answered) done.add(m.id);
  }
  return done;
}

const notIn = (ids: ReadonlySet<string>) =>
  ids.size === 0
    ? sql`true`
    : sql`m.id NOT IN (${sql.join(
        [...ids].map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`;

export async function settleFailedHandled(now: Date, windowMs: number): Promise<number> {
  const since = gt(supportActions.createdAt, new Date(now.getTime() - windowMs));
  const answeredIds = await settledFailedOf(now, windowMs);
  const answered = answeredIds.size
    ? await db
        .update(supportActions)
        .set({ output: settled })
        .where(and(FAILED, since, inArray(supportActions.id, [...answeredIds])))
        .returning({ id: supportActions.id })
    : [];
  const failed = await db
    .select()
    .from(supportActions)
    .where(
      and(
        FAILED,
        since,
        sql`${supportActions.conversationId} IS NOT NULL`,
        sql`${supportActions.externalId} IS NOT NULL`,
      ),
    )
    .limit(200);
  const facts = await treeFactsOf(
    failed.map((r) => ({ conversation: String(r.conversationId), external: String(r.externalId) })),
  );
  const placed = failed.filter((r) => facts.get(`${r.conversationId}|${r.externalId}`)?.placed);
  for (const r of placed)
    await db
      .update(supportActions)
      .set({ output: settled })
      .where(and(eq(supportActions.id, r.id), FAILED));
  return answered.length + placed.length;
}

export const REPLACE_TRIES = 2;

export async function replaceFailed(
  now: Date,
  windowMs: number,
  waitMs: number,
): Promise<{ replaced: string[]; exhausted: string[] }> {
  const answeredNow = await settledFailedOf(now, windowMs);
  const replaced = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver}',
      (m.output->'receiver') || jsonb_build_object('state', 'pending', 'attempt', 0, 'at', ${now.toISOString()}::text,
        'replaced', COALESCE((m.output->'receiver'->>'replaced')::int, 0) + 1))
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.conversation_id IS NOT NULL
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND (m.output->'receiver'->>'at') < ${new Date(now.getTime() - waitMs).toISOString()}
      AND COALESCE((m.output->'receiver'->>'replaced')::int, 0) < ${REPLACE_TRIES}
      AND ${notIn(answeredNow)}
    RETURNING m.id`);
  const spent = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver,exhausted}', 'true'::jsonb)
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND COALESCE((m.output->'receiver'->>'replaced')::int, 0) >= ${REPLACE_TRIES}
      AND m.output->'receiver'->>'exhausted' IS NULL
      AND ${notIn(answeredNow)}
    RETURNING m.id, m.room_id, m.project_id, m.thread, m.conversation_id`);
  const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((r) => r.id);
  for (const r of spent as unknown as Array<Record<string, string | null>>) {
    logger.error(
      { messageId: r.id, roomId: r.room_id, thread: r.thread },
      `support: a failed message was put back to the receiver ${REPLACE_TRIES} times and is still unplaced`,
    );
    await insertAction({
      roomId: String(r.room_id),
      projectId: String(r.project_id),
      conversationId: r.conversation_id ?? null,
      thread: String(r.thread),
      kind: 'refused',
      actorKind: 'core',
      tool: 'receiver_failed',
      input: { messages: [r.id] },
      output: { code: 'RECEIVER_RETRIES_SPENT', tries: REPLACE_TRIES, posted: false },
    });
  }
  return { replaced: ids(replaced), exhausted: ids(spent) };
}
