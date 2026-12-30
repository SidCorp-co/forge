import { and, eq, gt, gte, inArray, isNotNull, lt, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { carriedInError } from './master-voice-owed.js';
import { type HeardRow, personsReading } from './master-voice-person.js';
import { OVERDUE_AFTER_MS, STATUS_DUE_AFTER_MS } from './master-voice-status.js';
import { isExchange } from './placed-exchange.js';
import {
  keepPlacedOn,
  mayBePlacedOn,
  type PlacedPoint,
  placedAnywhere,
  placedOn,
  placedPointsOf,
  pointsKey,
} from './placed-owner.js';
import { REACT_TOOL } from './react-act.js';
import {
  answersOfRow,
  answersThread,
  MASTER_POST,
  postAnswersOf,
  postProjectOf,
  postPromisedOf,
  postReadOf,
  postSettlesOwed,
} from './thread-answer.js';

export type RequestSlip = 'no-reaction-in-10-min' | 'no-result-yet' | 'more-than-one-result';

export interface RequestSlipRow {
  id: string;
  rid: string;
  thread: string;
  messageId: string | null;
  /** Who wrote it, as the chat server named them, and its words (ISS-2288 c120). */
  author: string | null;
  text: string;
  createdAt: Date;
  reactedAt: Date | null;
  results: string[];
  slips: RequestSlip[];
}

const DEFAULT_WINDOW_MS = 3 * 24 * 60 * 60_000;

// ISS-2288 c9 (owner 2026-12-04): a request the owed reader holds or held, settled as it settles; a settle or a delivered
// master post naming it (a promise too: a master has no reaction door, FB-1736) within 10 minutes is heard as the reaction.
export function requestSlips(
  roomIds: readonly string[],
  now: Date = new Date(),
  windowMs: number = DEFAULT_WINDOW_MS,
): Promise<RequestSlipRow[]> {
  if (roomIds.length === 0) return Promise.resolve([]);
  return slipsWhere(
    { loose: inArray(supportActions.roomId, [...roomIds]), keep: () => true },
    now,
    windowMs,
  );
}

const SLIPS_LISTED_WINDOW_MS = 24 * 60 * 60_000;

export async function projectRequestSlips(
  projectId: string,
  now: Date = new Date(),
): Promise<RequestSlipRow[]> {
  const placedOnIt: SlipScope = {
    loose: sql`(${supportActions.output}->'voiced'->'projects' @> to_jsonb(${projectId}::text) OR ${mayBePlacedOn(projectId)})`,
    keep: (r, points) => r.projects.includes(projectId) || placedOn(points, projectId),
  };
  const slips = await slipsWhere(placedOnIt, now, SLIPS_LISTED_WINDOW_MS, projectId);
  return slips
    .map((r) => ({
      ...r,
      slips: r.slips.filter(
        (k) => k !== 'no-result-yet' || now.getTime() - r.createdAt.getTime() >= OVERDUE_AFTER_MS,
      ),
    }))
    .filter((r) => r.slips.length > 0);
}

type Asked = HeardRow & {
  rid: string;
  actorLabel: string | null;
  conversationId: string | null;
  retracted: boolean;
  actorKind: string;
  handed: string | null;
  createdAt: Date;
  projects: string[];
};

interface SlipScope {
  loose: SQL;
  keep: (row: { projects: readonly string[] }, points: readonly PlacedPoint[]) => boolean;
}

/** The voiced member messages the owed reader would hold, answered or not (`master-voice-owed.ts:owedRead`). */
async function owedOnce(scope: SlipScope, now: Date, windowMs: number, forProject?: string) {
  const rows = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      actorKey: supportActions.actorKey,
      actorLabel: supportActions.actorLabel,
      actorKind: supportActions.actorKind,
      conversationId: supportActions.conversationId,
      externalId: supportActions.externalId,
      input: supportActions.input,
      voiced: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      handed: sql<string | null>`${supportActions.output}->'receiver'->>'at'`,
      createdAt: supportActions.createdAt,
      marked: sql<boolean>`(${supportActions.output}->'voiced' ? 'retracted')`,
      carried: sql<boolean>`COALESCE(${carriedInError}, false)`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        scope.loose,
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        isNotNull(sql`${supportActions.output}->'voiced'`),
        lt(supportActions.createdAt, new Date(now.getTime() - STATUS_DUE_AFTER_MS)),
        gt(supportActions.createdAt, new Date(now.getTime() - windowMs)),
      ),
    );
  const points = await placedPointsOf(rows);
  const asked: Asked[] = rows.flatMap(({ voiced, marked, carried, conversationId, ...r }) => {
    const at = points.get(pointsKey({ conversationId, externalId: r.externalId })) ?? [];
    const projects = answersOfRow(voiced);
    if (!scope.keep({ projects }, at) || isExchange(at)) return [];
    const handedAt =
      r.handed && !Number.isNaN(Date.parse(r.handed)) ? new Date(r.handed) : undefined;
    // a retract mark the 0802 sweep wrote in error leaves a row still placed here voiced (`master-voice-owed.ts:owedRead`)
    const voicedStill =
      !marked || (carried && (forProject ? placedOn(at, forProject) : placedAnywhere(at)));
    return [{ ...r, conversationId, handedAt, projects, retracted: !voicedStill }];
  });
  if (forProject) await keepPlacedOn(asked, forProject, [], points);
  const reads = await Promise.all(
    [...new Set(asked.map((a) => a.rid))].map((rid) =>
      personsReading(
        rid,
        asked.filter((a) => a.rid === rid),
        forProject,
      ),
    ),
  );
  const persons = new Set(reads.flatMap((read) => read.persons.map((p) => p.id)));
  return asked.filter((a) => persons.has(a.id));
}

async function slipsWhere(
  scope: SlipScope,
  now: Date,
  windowMs: number,
  forProject?: string,
): Promise<RequestSlipRow[]> {
  const asked = await owedOnce(scope, now, windowMs, forProject);
  if (asked.length === 0) return [];
  const roomIds = [...new Set(asked.map((a) => a.roomId))];
  const messageIds = asked.flatMap((a) => (a.externalId ? [a.externalId] : []));
  const oldest = new Date(Math.min(...asked.map((a) => a.createdAt.getTime())));
  const reactionsRead = messageIds.length
    ? db
        .select({ messageId: supportActions.externalId, at: supportActions.createdAt })
        .from(supportActions)
        .where(
          and(
            inArray(supportActions.roomId, roomIds),
            eq(supportActions.kind, 'operation'),
            eq(supportActions.tool, REACT_TOOL),
            gte(supportActions.createdAt, oldest),
            inArray(supportActions.externalId, messageIds),
          ),
        )
    : [];
  const answersRead = db
    .select({
      id: supportActions.id,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      tool: supportActions.tool,
      delivered: sql<boolean>`${supportActions.externalId} IS NOT NULL`,
      named: sql<unknown>`${postAnswersOf}`,
      project: sql<string | null>`${postProjectOf}`,
      promised: sql<boolean>`${postPromisedOf}`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        inArray(supportRooms.rid, [...new Set(asked.map((a) => a.rid))]),
        gt(supportActions.createdAt, oldest),
        answersThread,
      ),
    );
  const [reactions, answers] = await Promise.all([reactionsRead, answersRead]);
  return asked
    .map((a) => {
      const due = a.createdAt.getTime() + STATUS_DUE_AFTER_MS;
      const reactedAt =
        reactions
          .filter((r) => r.messageId === a.externalId)
          .map((r) => r.at)
          .sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
      const settled = answers.filter(
        (p) => p.rid === a.rid && p.thread === a.thread && postSettlesOwed(postReadOf(p), a),
      );
      if (a.retracted && settled.length === 0) return null;
      const results = settled.filter((p) => p.tool === MASTER_POST && p.delivered).map((p) => p.id);
      const acked = answers.filter(
        (p) =>
          p.rid === a.rid &&
          p.tool === MASTER_POST &&
          p.delivered &&
          answersOfRow(p.named).includes(a.id),
      );
      const heard = [reactedAt, ...settled.map((p) => p.at), ...acked.map((p) => p.at)].some(
        (t) => t && t.getTime() <= due,
      );
      const slips: RequestSlip[] = [];
      if (!heard) slips.push('no-reaction-in-10-min');
      if (settled.length === 0) slips.push('no-result-yet');
      if (results.length > 1) slips.push('more-than-one-result');
      return {
        id: a.id,
        rid: a.rid,
        thread: a.thread,
        messageId: a.externalId,
        author: a.actorLabel,
        text: String((a.input as { text?: unknown } | null)?.text ?? ''),
        createdAt: a.createdAt,
        reactedAt,
        results,
        slips,
      };
    })
    .filter((r): r is RequestSlipRow => r !== null && r.slips.length > 0);
}
