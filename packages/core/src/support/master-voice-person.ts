// Whether a recorded message is a PERSON's open question, read from the record beside the receiver's placement
// (ISS-1885, REQ-128 BC-14; ISS-2193, ISS-2207). Who a message is owed to is the receiver's placement
// (`placed-exchange.ts`, `master-voice-owed.ts`); this reads only facts the record holds: the chat server's
// own bot flag on the account (or an account that posted a flagged message), a message kept as the thread's
// context, and, where the room answers only mentions, whether the live path heard it. It reads no text and drops
// no one by seat, author or addressee: an "ok", a bold dated opening or a message addressed to others is owed
// where the receiver placed it as a wait. A message is open until a later row of ITS thread settles it
// (`thread-answer.ts:postAnswersMessage`): a master's post by a project the message was placed on, naming it in
// `answers` or, naming none, any post of that project in the same thread after it; the room agent's reply or a
// stated silence settle by time. A post by another project, or in another thread, settles nothing.

import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { roomsOnRid } from './store.js';
import {
  answersOfRow,
  postAnswersMessage,
  postAnswersOf,
  postProjectOf,
  settlesThread,
} from './thread-answer.js';

export interface HeardRow {
  id: string;
  roomId: string;
  thread: string;
  actorKey: string | null;
  externalId: string | null;
  input: unknown;
  createdAt: Date;
  /**
   * When the message was handed to its master (the receiver's placement time, `output.receiver.at`); a post
   * written before it answers nothing (ISS-2193). Absent: the message's own arrival.
   */
  handedAt?: Date | undefined;
  /** The projects the message is owed to (`output.voiced.projects`): a master post by another project answers it not. */
  projects?: readonly string[] | undefined;
}

const inputOf = (r: HeardRow) =>
  (r.input ?? {}) as {
    bot?: unknown;
    addressed?: unknown;
    editOf?: unknown;
    text?: unknown;
    context?: unknown;
  };

/**
 * A status line a machine posts (`✅ Machine "x" has room again; ...`): a status mark, then the word
 * Machine and a quoted name. A person-shaped chat account may post it, so the account says nothing;
 * the line's own shape does.
 */
export const MACHINE_NOTICE = /^\s*\p{Extended_Pictographic}\uFE0F?\s*Machine\s+["“]/u;
export const isMachineNotice = (text: unknown) =>
  typeof text === 'string' && MACHINE_NOTICE.test(text);

/**
 * A post shaped like a bot's report: it opens with a bold title carrying a day and
 * month (`**CDP hằng ngày – 15/12/2026**`, `**Kiểm tra mail 17/12: ...**`). Core holds no bot flag for an // i18n-allow: Vietnamese report titles
 * account a chat server marks as a person (levy posts as one), so the shape of the post is what is read.
 * Limit: `@babo` is not read (people address the bot by it); a person who writes a bold dated title is read as a bot and owes the master
 * nothing here; a bot that posts in another shape is read as a person.
 */
export const BOT_SHAPED = /^\s*\*\*[^\n]{0,120}?\b\d{1,2}\/\d{1,2}\b/u;
export const isBotShaped = (text: unknown) => typeof text === 'string' && BOT_SHAPED.test(text);

/** The ids among `rows` (all of chat room `rid`) that are a person's message nothing has settled. */
export async function personsOpenQuestions(rid: string, rows: HeardRow[]): Promise<Set<string>> {
  return (await personsReading(rid, rows)).open;
}

/** The person's messages among `rows`, and which of them nothing has settled. */
export async function personsReading(
  rid: string,
  rows: HeardRow[],
): Promise<{ persons: HeardRow[]; open: Set<string> }> {
  const none = { persons: [] as HeardRow[], open: new Set<string>() };
  if (rows.length === 0) return none;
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
  const records = await roomsOnRid(rid);
  // a room whose binding answers only mentions owes a message only where the live path heard it
  const mentionsOnly = new Map<string, boolean>();
  for (const rec of records)
    mentionsOnly.set(rec.id, answersOfConfig({ rid }, await supportConfigOf(rec)) === 'mentions');
  const persons = rows.filter((r) => {
    const i = inputOf(r);
    if (i.bot === true) return false; // the chat server's own flag on the account, a recorded fact
    if (i.context === true) return false; // kept as the thread's context, handed to no turn
    if (mentionsOnly.get(r.roomId) && i.addressed === undefined) return false;
    if (r.actorKey && bots.has(r.actorKey)) return false;
    return true;
  });
  if (persons.length === 0) return none;
  const later = await db
    .select({
      thread: supportActions.thread,
      at: supportActions.createdAt,
      externalId: supportActions.externalId,
      kind: supportActions.kind,
      tool: supportActions.tool,
      named: sql<unknown>`${postAnswersOf}`,
      project: sql<string | null>`${postProjectOf}`,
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
          // what the old room session decided on the thread (a reply, `silent`, a routed-elsewhere note)
          // and the rows it wrote when it took the message in hand: the message is settled, not owed
          settlesThread,
          and(
            eq(supportActions.actorKind, 'session'),
            inArray(supportActions.kind, ['diagnose', 'feedback_recorded']),
          ),
        ),
        ne(supportActions.actorKind, 'core'),
      ),
    );
  const open = new Set(
    persons
      .filter(
        (p) =>
          !later.some(
            (l) =>
              l.thread === p.thread &&
              postAnswersMessage(
                { at: l.at, tool: l.tool, answers: answersOfRow(l.named), project: l.project },
                {
                  id: p.id,
                  createdAt: p.createdAt,
                  handedAt: p.handedAt,
                  projects: p.projects ?? [],
                },
              ),
          ),
      )
      .map((p) => p.id),
  );
  return { persons, open };
}
