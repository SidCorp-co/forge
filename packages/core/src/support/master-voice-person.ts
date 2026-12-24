// Whether a recorded message is a PERSON's open question, for the conversion backlog (ISS-1885, REQ-128
// BC-14). The backlog carries a message to a master only if all of these hold, read from the record:
// it was written by a person (not an account the server marks a bot, not the group's outside bot, not
// an account that has posted a flagged bot message), it does not address someone else, and no later post
// by anyone stands in its thread on any record of the chat room, and the old session decided nothing on
// it (a `silent`, `diagnose` or `feedback_recorded` row it wrote on the thread after the message). A bot's post, a machine notice from a
// flagged account, a message already answered and a human-to-human exchange are no master's wait.

import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { roomsOnRid } from './store.js';
import { answersMessage, answersThread, settlesThread } from './thread-answer.js';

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
 * A short acknowledgement ("oki", "thanks", a thumbs-up): shaped, small, and a question to nobody.
 * Its limit: only this closed list of words, up to 40 characters; any other short reply still counts.
 */
export const ACKNOWLEDGEMENT =
  /^\s*(?:ok(?:i|ie|e|ay)?|thanks?(?:\s+you)?|thx|cảm\s+ơn|cám\s+ơn|dạ|vâng|ừ|👍|🙏)(?:[\s!.,~]|xong|nhé|nha|nhỉ|ạ|rồi|em|anh|chị|bạn|nhiều|nhe|👍|🙏|❤️)*$/iu; // i18n-allow: Vietnamese acknowledgement words
export const isAcknowledgement = (text: unknown) =>
  typeof text === 'string' && text.length <= 40 && ACKNOWLEDGEMENT.test(text);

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
  const records = await roomsOnRid(rid);
  // a room whose binding answers only mentions owes a message only where the live path heard it
  const mentionsOnly = new Map<string, boolean>();
  for (const rec of records)
    mentionsOnly.set(rec.id, answersOfConfig({ rid }, await supportConfigOf(rec)) === 'mentions');
  // what an agent or master posted in these threads, for the acknowledgement rule
  const posted = await db
    .select({ thread: supportActions.thread, at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        inArray(supportActions.thread, [...new Set(rows.map((r) => r.thread))]),
        // an answer as every reader reads one: a report is none (ISS-1647, `thread-answer.ts`)
        answersThread,
      ),
    );
  const persons = rows.filter((r) => {
    const i = inputOf(r);
    if (i.bot === true || isMachineNotice(i.text) || isBotShaped(i.text)) return false;
    if (i.context === true) return false; // kept as the thread's context, handed to no turn
    if (mentionsOnly.get(r.roomId) && i.addressed === undefined) return false;
    if (r.actorKey && bots.has(r.actorKey)) return false;
    if (
      isAcknowledgement(i.text) &&
      posted.some((p) => p.thread === r.thread && p.at < r.createdAt)
    )
      return false;
    return true;
  });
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
  return new Set(
    persons
      .filter(
        (p) =>
          !later.some(
            (l) =>
              l.thread === p.thread &&
              answersMessage(l.at, { createdAt: p.createdAt, handedAt: p.handedAt }),
          ),
      )
      .map((p) => p.id),
  );
}
