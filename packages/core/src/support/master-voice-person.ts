// Whether a recorded message is a PERSON's open question, for the conversion backlog (ISS-1885, REQ-128
// BC-14). The backlog carries a message to a master only if all of these hold, read from the record:
// it was written by a person (not an account the server marks a bot, not the group's outside bot, not
// an account that has posted a flagged bot message), it does not address someone else, and no later post
// by anyone stands in its thread on any record of the chat room. A bot's post, a machine notice from a
// flagged account, a message already answered and a human-to-human exchange are no master's wait.

import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { MASTER_POST } from './thread-answer.js';

export interface HeardRow {
  id: string;
  roomId: string;
  thread: string;
  actorKey: string | null;
  externalId: string | null;
  input: unknown;
  createdAt: Date;
}

const inputOf = (r: HeardRow) =>
  (r.input ?? {}) as { bot?: unknown; addressed?: unknown; editOf?: unknown };

/** The ids among `rows` (all of chat room `rid`) that are a person's message with nothing posted after it. */
export async function personsOpenQuestions(rid: string, rows: HeardRow[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const roomIds = (
    await db.select({ id: supportRooms.id }).from(supportRooms).where(eq(supportRooms.rid, rid))
  ).map((r) => r.id);
  const outside = await db
    .select({ key: supportChannelSwitches.outsideBotUserId })
    .from(supportChannelSwitches)
    .where(eq(supportChannelSwitches.rid, rid));
  const flagged = await db
    .selectDistinct({ key: supportActions.actorKey })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.input}->>'bot' = 'true'`,
      ),
    );
  const bots = new Set([...outside, ...flagged].flatMap((b) => (b.key ? [b.key] : [])));
  const persons = rows.filter(
    (r) =>
      inputOf(r).bot !== true &&
      inputOf(r).addressed !== 'others' &&
      !(r.actorKey && bots.has(r.actorKey)),
  );
  if (persons.length === 0) return new Set();
  const later = await db
    .select({
      thread: supportActions.thread,
      at: supportActions.createdAt,
      externalId: supportActions.externalId,
      kind: supportActions.kind,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        inArray(
          supportActions.thread,
          persons.map((p) => p.thread),
        ),
        gt(
          supportActions.createdAt,
          new Date(Math.min(...persons.map((p) => p.createdAt.getTime()))),
        ),
        or(
          // an edit is no new post: it is the message itself, in a later version
          and(
            eq(supportActions.kind, 'message_in'),
            sql`${supportActions.input}->>'editOf' IS NULL`,
          ),
          eq(supportActions.kind, 'reply'),
          and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, MASTER_POST)),
        ),
        ne(supportActions.actorKind, 'core'),
      ),
    );
  const baseId = (id: string | null) => (id ?? '').split('@')[0];
  return new Set(
    persons
      .filter(
        (p) =>
          !later.some(
            (l) =>
              l.thread === p.thread &&
              l.at > p.createdAt &&
              // the same message on a sibling record of the room is not a later post
              !(l.kind === 'message_in' && baseId(l.externalId) === baseId(p.externalId)),
          ),
      )
      .map((p) => p.id),
  );
}
