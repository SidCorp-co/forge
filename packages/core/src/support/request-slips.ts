import { and, eq, gt, inArray, isNotNull, lt, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { OVERDUE_AFTER_MS, STATUS_DUE_AFTER_MS } from './master-voice-status.js';
import { placedTreeOn } from './placed-owner.js';
import { REACT_TOOL } from './react-act.js';
import {
  answersOfRow,
  answersThread,
  MASTER_POST,
  postAnswersOf,
  postPromisedOf,
} from './thread-answer.js';

export type RequestSlip = 'no-reaction-in-10-min' | 'no-result-yet' | 'more-than-one-result';

export interface RequestSlipRow {
  id: string;
  rid: string;
  thread: string;
  messageId: string | null;
  createdAt: Date;
  reactedAt: Date | null;
  results: string[];
  slips: RequestSlip[];
}

const DEFAULT_WINDOW_MS = 3 * 24 * 60 * 60_000;

// A voiced request that broke "a reaction within 10 minutes, then one result" (ISS-2288 c9, owner 2026-12-04); a
// result is a delivered master post (answersThread: no report) naming it in `answers` with no `promise`.
export function requestSlips(
  roomIds: readonly string[],
  now: Date = new Date(),
  windowMs: number = DEFAULT_WINDOW_MS,
): Promise<RequestSlipRow[]> {
  if (roomIds.length === 0) return Promise.resolve([]);
  return slipsWhere(inArray(supportActions.roomId, [...roomIds]), now, windowMs);
}

export const SLIPS_LISTED_WINDOW_MS = 24 * 60 * 60_000;

export async function projectRequestSlips(
  projectId: string,
  now: Date = new Date(),
): Promise<RequestSlipRow[]> {
  const placedOnIt = sql`(${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text) OR ${placedTreeOn(projectId)})`;
  const slips = await slipsWhere(placedOnIt, now, SLIPS_LISTED_WINDOW_MS);
  return slips
    .map((r) => ({
      ...r,
      slips: r.slips.filter(
        (k) => k !== 'no-result-yet' || now.getTime() - r.createdAt.getTime() >= OVERDUE_AFTER_MS,
      ),
    }))
    .filter((r) => r.slips.length > 0);
}

async function slipsWhere(scope: SQL, now: Date, windowMs: number): Promise<RequestSlipRow[]> {
  const asked = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      messageId: supportActions.externalId,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        scope,
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        isNotNull(sql`${supportActions.output}->'voiced'`),
        sql`COALESCE(${supportActions.input}->>'bot', 'false') <> 'true'`,
        sql`COALESCE(${supportActions.input}->>'context', 'false') <> 'true'`,
        lt(supportActions.createdAt, new Date(now.getTime() - STATUS_DUE_AFTER_MS)),
        gt(supportActions.createdAt, new Date(now.getTime() - windowMs)),
      ),
    );
  if (asked.length === 0) return [];
  const roomIds = [...new Set(asked.map((a) => a.roomId))];
  const messageIds = asked.flatMap((a) => (a.messageId ? [a.messageId] : []));
  const reactions = messageIds.length
    ? await db
        .select({ messageId: supportActions.externalId, at: supportActions.createdAt })
        .from(supportActions)
        .where(
          and(
            inArray(supportActions.roomId, [...roomIds]),
            eq(supportActions.kind, 'operation'),
            eq(supportActions.tool, REACT_TOOL),
            inArray(supportActions.externalId, messageIds),
          ),
        )
    : [];
  const answers = await db
    .select({
      id: supportActions.id,
      tool: supportActions.tool,
      named: sql<unknown>`${postAnswersOf}`,
      promised: sql<boolean>`${postPromisedOf}`,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, [...roomIds]),
        answersThread,
        isNotNull(supportActions.externalId),
        sql`${postAnswersOf} ?| ARRAY[${sql.join(
          asked.map((a) => sql`${a.id}`),
          sql`, `,
        )}]::text[]`,
      ),
    );
  const posts = answers.filter((p) => p.tool === MASTER_POST && !p.promised);
  return asked
    .map((a) => {
      const due = a.createdAt.getTime() + STATUS_DUE_AFTER_MS;
      const reactedAt =
        reactions
          .filter((r) => r.messageId === a.messageId)
          .map((r) => r.at)
          .sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
      const results = posts.filter((p) => answersOfRow(p.named).includes(a.id)).map((p) => p.id);
      const slips: RequestSlip[] = [];
      if (!reactedAt || reactedAt.getTime() > due) slips.push('no-reaction-in-10-min');
      if (results.length === 0) slips.push('no-result-yet');
      if (results.length > 1) slips.push('more-than-one-result');
      const { roomId: _room, ...row } = a;
      return { ...row, reactedAt, results, slips };
    })
    .filter((r) => r.slips.length > 0);
}
