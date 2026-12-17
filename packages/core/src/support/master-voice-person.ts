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
  (r.input ?? {}) as { bot?: unknown; addressed?: unknown; editOf?: unknown; text?: unknown };

/**
 * A status line a machine posts (`✅ Machine "x" has room again; ...`): a status mark, then the word
 * Machine and a quoted name. A person-shaped chat account may post it, so the account says nothing;
 * the line's own shape does.
 */
export const MACHINE_NOTICE = /^\s*\p{Extended_Pictographic}\uFE0F?\s*Machine\s+["“]/u;
export const isMachineNotice = (text: unknown) =>
  typeof text === 'string' && MACHINE_NOTICE.test(text);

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
  // who answers others in a thread: an account whose message directly follows a message another
  // account addressed to someone besides the bot (`addressed: 'others'`: a mention of that someone) is
  // that someone answering, so its posts in the thread are an exchange among others, no master's wait
  const exchange = await db
    .select({
      thread: supportActions.thread,
      key: supportActions.actorKey,
      externalId: supportActions.externalId,
      input: supportActions.input,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        inArray(supportActions.thread, [...new Set(rows.map((r) => r.thread))]),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.input}->>'editOf' IS NULL`,
      ),
    )
    .orderBy(supportActions.createdAt);
  const responders = new Set<string>();
  const seen = new Set<string>();
  const lastOf = new Map<string, { key: string | null; others: boolean }>();
  for (const e of exchange) {
    const once = `${e.thread}\u0000${(e.externalId ?? '').split('@')[0]}`;
    if (seen.has(once)) continue; // the same message on a sibling record
    seen.add(once);
    const before = lastOf.get(e.thread);
    if (before?.others && before.key !== e.key && e.key)
      responders.add(`${e.thread}\u0000${e.key}`);
    lastOf.set(e.thread, {
      key: e.key,
      others: (e.input as { addressed?: unknown } | null)?.addressed === 'others',
    });
  }
  const persons = rows.filter(
    (r) =>
      inputOf(r).bot !== true &&
      !isMachineNotice(inputOf(r).text) &&
      inputOf(r).addressed !== 'others' &&
      !(r.actorKey && bots.has(r.actorKey)) &&
      !(r.actorKey && responders.has(`${r.thread}\u0000${r.actorKey}`)),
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
