// Whether a recorded message is a PERSON's open question, read from the record beside the receiver's placement
// (ISS-1885, REQ-128 BC-14; ISS-2193, ISS-2207). Who a message is owed to is the receiver's placement
// (`placed-exchange.ts`, `master-voice-owed.ts`); this reads only facts the record holds: the chat server's
// own bot flag on the account (or an account that posted a flagged message), a message kept as the thread's
// context, and, where the room answers only mentions, whether the message mentioned the room's bot (ISS-2288 c103:
// there a message to others or to nobody is the room's talk). It reads no text and, in a room answering every
// message, drops no one by seat, author or addressee: an "ok", a bold dated opening or a message addressed to others
// is owed where the receiver placed it as a wait. A message is open until a later row of ITS thread settles it
// (`thread-answer.ts:postSettlesOwed`): a later answer of ITS thread that is to it (the room agent's reply; a master's
// post that is no report, a stated silence), settles it by time (ISS-2193). A row of another thread settles nothing.

import { and, eq, gt, inArray, isNotNull, min, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { roomsOnRid } from './store.js';
import {
  postAnswersOf,
  postedAnswer,
  postProjectOf,
  postPromisedOf,
  postReadOf,
  postSettlesOwed,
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

/**
 * In a mention-only room a wait mentions the bot (ISS-2288 c103), or mentions nobody in a thread the bot has
 * answered in (ISS-985); a message to others (an @jarvis question) is the room's talk, never owed.
 */
const heardByMention = (r: HeardRow, answeredFrom: ReadonlyMap<string, number>): boolean => {
  const { addressed } = inputOf(r);
  if (addressed === 'you') return true;
  const since = answeredFrom.get(r.thread);
  return addressed === 'nobody' && since !== undefined && since < r.createdAt.getTime();
};

async function botAnsweredFrom(
  roomIds: readonly string[],
  threads: readonly string[],
): Promise<Map<string, number>> {
  const rows = await db
    .select({ thread: supportActions.thread, at: min(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, [...roomIds]),
        inArray(supportActions.thread, [...threads]),
        isNotNull(supportActions.externalId),
        postedAnswer,
      ),
    )
    .groupBy(supportActions.thread);
  return new Map(rows.flatMap((r) => (r.at ? [[r.thread, r.at.getTime()]] : [])));
}

/**
 * The person's messages among `rows`, and which of them nothing has settled. `forProject` reads which room answers by
 * mention only through that project's own record of the room where it holds one, else the record the row sits on.
 */
export async function personsReading(
  rid: string,
  rows: HeardRow[],
  forProject?: string,
): Promise<{ persons: HeardRow[]; open: Set<string> }> {
  const none = { persons: [] as HeardRow[], open: new Set<string>() };
  if (rows.length === 0) return none;
  const [roomRows, outside, records] = await Promise.all([
    db.select({ id: supportRooms.id }).from(supportRooms).where(eq(supportRooms.rid, rid)),
    db
      .select({ key: supportChannelSwitches.outsideBotUserId })
      .from(supportChannelSwitches)
      .where(eq(supportChannelSwitches.rid, rid)),
    roomsOnRid(rid),
  ]);
  const roomIds = roomRows.map((r) => r.id);
  // only the accounts of `rows` are asked about, through the flagged lines' own index (0919), never the room's history
  const keys = [...new Set(rows.flatMap((r) => (r.actorKey ? [r.actorKey] : [])))];
  const [flagged, configs] = await Promise.all([
    keys.length === 0
      ? []
      : db
          .selectDistinct({ key: supportActions.actorKey })
          .from(supportActions)
          .where(
            and(
              inArray(supportActions.roomId, roomIds),
              inArray(supportActions.actorKey, keys),
              // literal, so a cached plan still matches the partial index's predicate
              sql`${supportActions.kind} = 'message_in' AND ${supportActions.input}->>'bot' = 'true'`,
            ),
          ),
    Promise.all(records.map((rec) => supportConfigOf(rec))),
  ]);
  const bots = new Set([...outside, ...flagged].flatMap((b) => (b.key ? [b.key] : [])));
  const mentionsOnly = new Map<string, boolean>();
  records.forEach((rec, i) => {
    mentionsOnly.set(rec.id, answersOfConfig({ rid }, configs[i] ?? null) === 'mentions');
  });
  const own = forProject ? records.find((rec) => rec.projectId === forProject) : undefined;
  const answeredFrom = [...mentionsOnly.values()].some(Boolean)
    ? await botAnsweredFrom(roomIds, [...new Set(rows.map((r) => r.thread))])
    : new Map<string, number>();
  const persons = rows.filter((r) => {
    const i = inputOf(r);
    if (i.bot === true) return false; // the chat server's own flag on the account, a recorded fact
    if (i.context === true) return false; // kept as the thread's context, handed to no turn
    if (mentionsOnly.get(own?.id ?? r.roomId) && !heardByMention(r, answeredFrom)) return false;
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
      promised: sql<boolean>`${postPromisedOf}`,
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
              postSettlesOwed(postReadOf(l), {
                id: p.id,
                createdAt: p.createdAt,
                handedAt: p.handedAt,
                projects: p.projects ?? [],
              }),
          ),
      )
      .map((p) => p.id),
  );
  return { persons, open };
}
