// The support domain's delivery ledger: which inbound messages a turn took, how each reached the
// session, what became of one written into a running turn, and how long each waited for an answer.
// Kept beside `store.ts`, which owns the rest of the support tables' reads and writes.

import type { SupportDeliveryPath } from '@forge/contracts/support';
import { and, asc, desc, eq, gte, inArray, isNull, lt, not, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { SETTLING } from './case-events.js';
import { IN_RECEIVER } from './receiver-state.js';
import type { ActionRow } from './store.js';
import { reportHandedAt } from './thread-answer.js';

/**
 * Take every undelivered inbound message of a room for one turn, oldest first, recording how it
 * reaches the session with the claim: a message stamped delivered with no `path` was kept as
 * context and never handed to a turn (`inbound.ts`), so no turn's end may report it unanswered.
 */
export async function claimUndelivered(
  roomId: string,
  at: Date,
  path: SupportDeliveryPath,
): Promise<ActionRow[]> {
  return db
    .update(supportActions)
    .set({
      deliveredAt: at,
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ path })}::jsonb`,
    })
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        not(IN_RECEIVER),
      ),
    )
    .returning()
    .then((rows) => rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()));
}

/** Give back what a turn took when the turn never reached its box. */
export async function unclaim(ids: readonly string[], at: Date): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(supportActions)
    .set({
      deliveredAt: null,
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) - 'path'`,
    })
    .where(and(inArray(supportActions.id, [...ids]), eq(supportActions.deliveredAt, at)));
}

/** A message handed to a turn: its claim recorded how it reached the session. */
const HANDED = sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? 'path'`;

/**
 * The messages the room's last turn took that the session wrote nothing back to: each delivered at
 * or after `since`, when that turn was handed over (a message written into the running turn is
 * delivered later) and, given `until` (when the turn ended), before it, with no session action in
 * its thread since it was handed. With no `since` (core restarted while the turn ran) the turn is read as the newest
 * handed over, which an injected message never starts. A message kept only as context, never
 * handed to a turn, is never one of them.
 */
export async function unansweredOfLastTurn(
  roomId: string,
  since: Date | null,
  until?: Date,
): Promise<ActionRow[]> {
  let from = since;
  if (!from) {
    const [last] = await db
      .select({
        at: sql<Date | null>`max(${supportActions.deliveredAt})`.mapWith((v) =>
          v ? new Date(v) : null,
        ),
      })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, roomId),
          eq(supportActions.kind, 'message_in'),
          sql`${supportActions.output}->>'path' IN ('start', 'send')`,
        ),
      );
    from = last?.at ?? null;
  }
  if (!from) return [];
  const taken = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        gte(supportActions.deliveredAt, from),
        until ? lt(supportActions.deliveredAt, until) : undefined,
        HANDED,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const answered = await db
    .select({
      thread: supportActions.thread,
      at: sql<Date>`max(${supportActions.createdAt})`.mapWith((v) => new Date(v)),
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.actorKind, 'session'),
        gte(supportActions.createdAt, from),
      ),
    )
    .groupBy(supportActions.thread);
  // a message is answered by the session acting in its thread once it was handed, not before: one
  // written into the turn after its thread's reply is still owed one (ISS-977)
  const lastAct = new Map(answered.map((a) => [a.thread, a.at] as const));
  return taken.filter((m) => {
    const at = lastAct.get(m.thread);
    return !at || !m.deliveredAt || at < m.deliveredAt;
  });
}

/** Of `ids`, the messages a failed turn was already reported for. */
export async function toldFailed(roomId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ output: supportActions.output })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'refused'),
        eq(supportActions.tool, 'turn_failed'),
      ),
    );
  const told = new Set(
    rows.flatMap((r) => ((r.output as { messages?: string[] } | null)?.messages ?? []) as string[]),
  );
  return new Set(ids.filter((id) => told.has(id)));
}

/**
 * Of `messages`, those whose failure was already reported in any room: by id in their own room, or by
 * the chat server's message id in another room of the same group, where one message is one row per
 * binding (ISS-1678: the technical thread was told once per room per try).
 */
export async function toldFailedAnywhere(
  roomId: string,
  messages: readonly { id: string; externalId: string | null }[],
): Promise<Set<string>> {
  const told = await toldFailed(
    roomId,
    messages.map((m) => m.id),
  );
  const external = messages.filter((m) => m.externalId && !told.has(m.id));
  if (external.length === 0) return told;
  const twins = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      externalId: supportActions.externalId,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        inArray(
          supportActions.externalId,
          external.map((m) => m.externalId as string),
        ),
      ),
    );
  const twinIds = twins.filter((t) => !external.some((m) => m.id === t.id));
  if (twinIds.length === 0) return told;
  // one read of the failure history per room the twins sit in, never one per twin
  const byRoom = new Map<string, string[]>();
  for (const t of twinIds) byRoom.set(t.roomId, [...(byRoom.get(t.roomId) ?? []), t.id]);
  const reported = new Set<string>();
  for (const [twinRoom, ids] of byRoom) {
    for (const id of await toldFailed(twinRoom, ids)) reported.add(id);
  }
  for (const m of external) {
    if (twins.some((t) => t.externalId === m.externalId && reported.has(t.id))) told.add(m.id);
  }
  return told;
}

/** Record on each message written into a running turn the inbox seq it went as. */
export async function markInjected(ids: readonly string[], injectSeq: number): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ injectSeq })}::jsonb`,
    })
    .where(inArray(supportActions.id, [...ids]));
}

/** Messages written into a running turn whose fate the box has not yet settled. */
export async function unsettledInjects(roomId?: string): Promise<ActionRow[]> {
  return db
    .select()
    .from(supportActions)
    .where(
      and(
        roomId ? eq(supportActions.roomId, roomId) : undefined,
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.deliveredAt} IS NOT NULL`,
        sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? 'injectSeq'`,
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'injectSettled')`,
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(500);
}

export async function settleInjected(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || '{"injectSettled": true}'::jsonb`,
    })
    .where(inArray(supportActions.id, [...ids]));
}

/**
 * Messages a turn took and left unanswered, for a cause on Forge's side, wait again for the next
 * turn (ISS-977): each counts the try it spent (`tries`), names the cause, and is stamped with when
 * it may go again (`retryAt`: `delays[n - 1]` ms after `now` for its new count n, the last delay
 * standing for every count past the list). Only a message still read
 * delivered is given back, and given `at`, only one delivered at that hand-over: two paths reading
 * one failure count it once. Answers what was given back, each with its new count.
 */
export async function giveBackFailed(
  ids: readonly string[],
  cause: string,
  now: Date,
  delays: readonly number[],
  at?: Date,
): Promise<{ id: string; thread: string; tries: number; retryAt: string }[]> {
  if (ids.length === 0) return [];
  const tries = sql`(COALESCE((${supportActions.output}->>'tries')::int, 0) + 1)`;
  const last = delays.length;
  const delay = sql.join(
    delays.map((ms, i) => sql`WHEN ${tries} = ${i + 1}::int THEN ${ms}::int`),
    sql` `,
  );
  const retryAt = sql`(${now.toISOString()}::timestamptz
    + (CASE ${delay} ELSE ${delays[last - 1] ?? 0}::int END) * interval '1 millisecond')`;
  const rows = await db
    .update(supportActions)
    .set({
      deliveredAt: null,
      output: sql`(COALESCE(${supportActions.output}, '{}'::jsonb) - 'injectSeq' - 'injectSettled' - 'path')
        || jsonb_build_object('tries', ${tries}, 'retryAt', ${retryAt}, 'lastCause', ${cause}::text)`,
    })
    .where(
      and(
        inArray(supportActions.id, [...ids]),
        eq(supportActions.kind, 'message_in'),
        at ? eq(supportActions.deliveredAt, at) : sql`${supportActions.deliveredAt} IS NOT NULL`,
      ),
    )
    .returning({
      id: supportActions.id,
      thread: supportActions.thread,
      output: supportActions.output,
    });
  return rows.map((r) => {
    const out = r.output as { tries: number; retryAt: string };
    return { id: r.id, thread: r.thread, tries: Number(out.tries), retryAt: out.retryAt };
  });
}

/** A waiting message no back-off holds: one never tried, or one whose `retryAt` has come. */
const READY = sql`((NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'retryAt')
  OR (${supportActions.output}->>'retryAt')::timestamptz <= now()) AND NOT ${SETTLING} AND NOT ${IN_RECEIVER})`;

/**
 * The room's session completed a turn: whatever was backing off from a failed try goes now, since
 * the fault it waited out has cleared (ISS-977). Its count of tries stands.
 */
export async function endBackOff(roomId: string): Promise<void> {
  await db
    .update(supportActions)
    .set({ output: sql`${supportActions.output} - 'retryAt'` })
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? 'retryAt'`,
      ),
    );
}

/** Whether a room holds a waiting message that may go now (ISS-977: one backing off may not). */
export async function hasReady(roomId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        READY,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** When the room's oldest message that may go now was recorded; null when none waits. */
export async function oldestReadyAt(roomId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: sql<Date | null>`min(${supportActions.createdAt})` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        READY,
      ),
    );
  return row?.at ? new Date(row.at) : null;
}

/**
 * A message the box did not take into a turn waits again for the next one. One a failed turn's
 * give-back already handed back (`giveBackFailed` drops its `injectSeq`) is left as that left it.
 */
export async function giveBackInjected(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(supportActions)
    .set({
      deliveredAt: null,
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) - 'injectSeq' - 'path'`,
    })
    .where(
      and(
        inArray(supportActions.id, [...ids]),
        sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? 'injectSeq'`,
      ),
    );
}

/**
 * The session posted in `thread` at `at`: every message of the thread it had been handed and not yet
 * answered is answered now, its latency read from its Rocket.Chat timestamp (its receipt where the
 * server sent none). A reply that only relays a report (`thread-answer.ts:reportHandedAt`) answers
 * nothing handed before the report (ISS-1685).
 */
export async function settleLatency(roomId: string, thread: string, at: Date): Promise<void> {
  const iso = at.toISOString();
  const relayed = await reportHandedAt(roomId, thread, at);
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || jsonb_build_object(
        'answeredAt', ${iso}::text,
        'latencyMs', GREATEST(0, ROUND(EXTRACT(EPOCH FROM (${iso}::timestamptz - COALESCE(
          (${supportActions.input}->>'ts')::timestamptz, ${supportActions.createdAt}))) * 1000))::int
      )`,
    })
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.deliveredAt} IS NOT NULL`,
        sql`${supportActions.createdAt} <= ${iso}::timestamptz`,
        relayed ? gte(supportActions.deliveredAt, relayed) : undefined,
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'latencyMs')`,
        // a message dropped for its age was never answered (ISS-1105)
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'dropped')`,
      ),
    );
}

/** The latency of a room's last answered messages, newest first, with how each was delivered. */
export async function latencySamples(
  roomId: string,
  limit: number,
): Promise<{ ms: number; path: string | null }[]> {
  const rows = await db
    .select({
      ms: sql<number>`(${supportActions.output}->>'latencyMs')::int`,
      path: sql<string | null>`${supportActions.output}->>'path'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        sql`COALESCE(${supportActions.output}, '{}'::jsonb) ? 'latencyMs'`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(limit);
  return rows.map((r) => ({ ms: Number(r.ms), path: r.path }));
}

/**
 * Every room, for the warm sweep: one whose session is gone is given a new one there, as a master's
 * pane is placed again (REQ-77 BC-1); one its binding no longer names is left alone by the sweep.
 */
export async function roomsToWarm(): Promise<{ id: string; sessionId: string | null }[]> {
  return db.select({ id: supportRooms.id, sessionId: supportRooms.sessionId }).from(supportRooms);
}

/** The rooms of every project in `projectIds`. */
export async function roomsOfProjects(projectIds: readonly string[]): Promise<string[]> {
  if (projectIds.length === 0) return [];
  const rows = await db
    .select({ id: supportRooms.id })
    .from(supportRooms)
    .where(inArray(supportRooms.projectId, [...projectIds]));
  return rows.map((r) => r.id);
}

/**
 * The threads of a room holding a message no turn took, each with its thread's conversation, the
 * thread whose message waited longest first.
 */
export async function undeliveredThreads(roomId: string): Promise<
  {
    thread: string;
    conversationId: string | null;
    /** When its oldest waiting message arrived, and its newest (ISS-1406). */
    since: Date;
    last: Date;
  }[]
> {
  const rows = await db
    .select({
      thread: supportActions.thread,
      conversationId: supportActions.conversationId,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        not(IN_RECEIVER),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const seen = new Map<string, { conversationId: string | null; since: Date; last: Date }>();
  for (const r of rows) {
    const held = seen.get(r.thread);
    if (held) held.last = r.at;
    else seen.set(r.thread, { conversationId: r.conversationId, since: r.at, last: r.at });
  }
  return [...seen].map(([thread, w]) => ({ thread, ...w }));
}

/**
 * Drop each message of a room that waited since before `cutoff` with no turn taking it (ISS-1105):
 * stamped delivered and marked `dropped` with when and why, so no turn takes it, no thread is told
 * of it and no latency is read from it. Answers what was dropped, oldest first.
 */
export async function dropWaitingBefore(
  roomId: string,
  cutoff: Date,
  now: Date,
  why: string,
): Promise<ActionRow[]> {
  const rows = await db
    .update(supportActions)
    .set({
      deliveredAt: now,
      output: sql`(COALESCE(${supportActions.output}, '{}'::jsonb) - 'retryAt')
        || jsonb_build_object('dropped', jsonb_build_object('at', ${now.toISOString()}::text, 'why', ${why}::text))`,
    })
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        lt(supportActions.createdAt, cutoff),
      ),
    )
    .returning();
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Every inbound message of a room no turn has taken, backing off or not, oldest first. */
export async function waitingMessages(roomId: string): Promise<ActionRow[]> {
  return db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        isNull(supportActions.deliveredAt),
        not(IN_RECEIVER),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
}

/** Rooms holding an inbound message no turn has taken and no back-off holds (ISS-977). */
export async function roomsWithUndelivered(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(and(eq(supportActions.kind, 'message_in'), isNull(supportActions.deliveredAt), READY));
  return rows.map((r) => r.roomId);
}

/** The room a support action belongs to; null where there is no such action. */
export async function roomOfAction(actionId: string): Promise<string | null> {
  const [row] = await db
    .select({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(eq(supportActions.id, actionId))
    .limit(1);
  return row?.roomId ?? null;
}

/**
 * The member who wrote `message` in `thread`, where that message was handed to the room's current
 * turn: delivered to the session with a path, at or after the turn's own hand-over (the newest
 * `start` or `send`), so one written into the running turn counts and one an earlier turn took does
 * not. Null where the room holds no such message. An operations act runs for this writer (ISS-716).
 */
export async function writerOfHandedMessage(
  roomId: string,
  thread: string,
  message: string,
): Promise<{ key: string; label: string | null } | null> {
  const turnStart = sql`(SELECT max(t.delivered_at) FROM support_actions t
    WHERE t.room_id = ${roomId} AND t.kind = 'message_in' AND t.output->>'path' IN ('start', 'send'))`;
  const [row] = await db
    .select({ key: supportActions.actorKey, label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.externalId, message),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        HANDED,
        sql`${supportActions.deliveredAt} >= ${turnStart}`,
      ),
    )
    .limit(1);
  return row?.key ? { key: row.key, label: row.label } : null;
}
