// Whether a recorded message is a PERSON's open question, for the conversion backlog (ISS-1885, REQ-128
// BC-14). The backlog carries a message to a master only if all of these hold, read from the record:
// it was written by a person (not an account the server marks a bot, not the group's outside bot, not
// an account that has posted a flagged bot message), it does not address someone else, and no later post
// by anyone stands in its thread on any record of the chat room, and the old session decided nothing on
// it (a `silent`, `diagnose` or `feedback_recorded` row it wrote on the thread after the message). A bot's post, a machine notice from a
// flagged account, a message already answered and a human-to-human exchange are no master's wait.

import { and, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { isProjectMember } from '../issues/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { answersOfConfig, supportConfigOf } from './grants.js';
import { type RoomRow, roomsOnRid } from './store.js';
import { roomAuth } from './thread.js';
import { answersThread, settlesThread } from './thread-answer.js';

export interface HeardRow {
  id: string;
  roomId: string;
  thread: string;
  actorKey: string | null;
  externalId: string | null;
  input: unknown;
  createdAt: Date;
  /**
   * True where this message was recorded live in a thread its master owns (`output.voiced.basis` is `thread`
   * and the block is no backlog's): the voice chose it for the master on the thread's own record, so it is
   * a person's wait whoever the person is, and only an answer or a stated silence settles it (ISS-2043).
   */
  ownThread?: boolean;
}

type Stamp = 'you' | 'others' | 'nobody';

const inputOf = (r: HeardRow) =>
  (r.input ?? {}) as {
    bot?: unknown;
    addressed?: unknown;
    editOf?: unknown;
    text?: unknown;
    context?: unknown;
  };

const baseId = (id: string | null) => (id ?? '').split('@')[0] as string;

/**
 * A short acknowledgement ("oki", "thanks", a thumbs-up): shaped, small, and a question to nobody.
 * Its limit: only this closed list of words, up to 40 characters; any other short reply still counts.
 */
export const ACKNOWLEDGEMENT =
  /^\s*(?:ok(?:i|ie|e|ay)?|thanks?(?:\s+you)?|thx|cảm\s+ơn|cám\s+ơn|dạ|vâng|ừ|👍|🙏)(?:[\s!.,~]|xong|nhé|nha|nhỉ|ạ|rồi|em|anh|chị|bạn|nhiều|nhe|👍|🙏|❤️)*$/iu; // i18n-allow: Vietnamese acknowledgement words
export const isAcknowledgement = (text: unknown) =>
  typeof text === 'string' && text.length <= 40 && ACKNOWLEDGEMENT.test(text);

/**
 * Whom a stored message is for: the stamp the live path wrote, else computed from its text. An unstamped
 * row (one kept as context, or recorded before the stamp) whose text leads with the @name of an account
 * that has posted in this chat room is addressed to that account; any other is plain.
 */
function stampOf(r: HeardRow, names: ReadonlySet<string>): Stamp {
  const given = inputOf(r).addressed;
  if (given === 'you' || given === 'others' || given === 'nobody') return given;
  const text = inputOf(r).text;
  const lead = typeof text === 'string' ? /^\s*@([A-Za-z0-9._-]+)/.exec(text) : null;
  const name = lead?.[1]?.replace(/[.]+$/, '').toLowerCase();
  return name && names.has(name) ? 'others' : 'nobody';
}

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

/** The chat accounts among `rows` that are linked to a member of the project whose record holds them. */
async function teamAccountsOf(records: RoomRow[], rows: HeardRow[]): Promise<Set<string>> {
  // the project's own team (a linked account holding a seat on it) reports and coordinates; it asks no member question
  const team = new Set<string>();
  const first = records[0];
  if (!first) return team;
  const { namespace } = await roomAuth(first);
  const orgOf = new Map<string, string[]>();
  for (const rec of records)
    if (!orgOf.has(rec.projectId))
      orgOf.set(
        rec.projectId,
        (await orgSiblingProjects(rec.projectId)).map((p) => p.id),
      );
  const siblings = (projectId: string) => orgOf.get(projectId) ?? [];
  const keyed = new Map<string, RoomRow>();
  for (const r of rows)
    if (r.actorKey && !keyed.has(r.actorKey))
      keyed.set(r.actorKey, records.find((x) => x.id === r.roomId) ?? first);
  for (const [key, rec] of keyed) {
    const who = await resolveSpeaker(
      { source: 'rocketchat', namespace, externalId: key },
      rec.projectId,
    );
    if (!who.linked) continue;
    if (await isProjectMember(rec.projectId, who.userId)) {
      team.add(key);
      continue;
    }
    // a linked member of ANOTHER project of the same org (roto in AdminHub's room) is a colleague reporting,
    // not a member asking: its report is no question owed to this room's master
    for (const p of siblings(rec.projectId))
      if (p !== rec.projectId && (await isProjectMember(p, who.userId))) {
        team.add(key);
        break;
      }
  }
  return team;
}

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
  // the accounts that posted in this chat room, by the name a mention uses
  const labels = await db
    .selectDistinct({ label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    );
  const names = new Set(labels.flatMap((l) => (l.label ? [l.label.toLowerCase()] : [])));
  // a room whose binding answers only mentions owes a message only where the live path heard it
  const mentionsOnly = new Map<string, boolean>();
  for (const rec of records)
    mentionsOnly.set(rec.id, answersOfConfig({ rid }, await supportConfigOf(rec)) === 'mentions');
  // who answers others in a thread: an account whose message directly follows a message another
  // account addressed to someone besides the bot (`addressed: 'others'`: a mention of that someone) is
  // that someone answering, so its posts in the thread are an exchange among others, no master's wait
  const exchange = await db
    .select({
      id: supportActions.id,
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      actorKey: supportActions.actorKey,
      externalId: supportActions.externalId,
      input: supportActions.input,
      createdAt: supportActions.createdAt,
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
  // one decision per message across the room's records: a copy addressed to others on any record is so on all
  const othersOf = new Set<string>();
  for (const e of exchange)
    if (stampOf(e, names) === 'others') othersOf.add(`${e.thread}\u0000${baseId(e.externalId)}`);
  const isOthers = (r: HeardRow) =>
    stampOf(r, names) === 'others' || othersOf.has(`${r.thread}\u0000${baseId(r.externalId)}`);
  const responders = new Set<string>();
  const seen = new Set<string>();
  const lastOf = new Map<string, { key: string | null; others: boolean }>();
  for (const e of exchange) {
    const once = `${e.thread}\u0000${baseId(e.externalId)}`;
    if (seen.has(once)) continue; // the same message on a sibling record
    seen.add(once);
    const before = lastOf.get(e.thread);
    if (before?.others && before.key !== e.actorKey && e.actorKey)
      responders.add(`${e.thread}\u0000${e.actorKey}`);
    lastOf.set(e.thread, { key: e.actorKey, others: isOthers(e) });
  }
  const team = await teamAccountsOf(records, rows);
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
    if (isOthers(r)) return false;
    if (mentionsOnly.get(r.roomId) && i.addressed === undefined) return false;
    if (r.actorKey && bots.has(r.actorKey)) return false;
    // a message that names the bot is a request to it, whoever wrote it (ISS-1885, BC-6): sidpeak's
    // release decider is a member of the project, her "@babo" got no status for 20 hours because her
    // seat read as the team reporting. Only a message that names nobody is the team's coordination.
    // in a thread its master owns the project's own people write to that master: the owner is a member of the
    // project, and a bot answering beside it answers others, so neither reads as the team talking among itself (ISS-2043)
    if (i.addressed !== 'you' && !r.ownThread) {
      if (r.actorKey && team.has(r.actorKey)) return false;
      if (r.actorKey && responders.has(`${r.thread}\u0000${r.actorKey}`)) return false;
    }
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
          // an edit is no new post: it is the message itself, in a later version
          and(
            eq(supportActions.kind, 'message_in'),
            sql`${supportActions.input}->>'editOf' IS NULL`,
          ),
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
              l.at > p.createdAt &&
              // in a thread its master owns another message, by a person or another bot, answers nothing:
              // only the master's own answer or a stated silence settles a wait there (ISS-2043)
              !(p.ownThread && l.kind === 'message_in') &&
              // the same message on a sibling record of the room is not a later post
              !(l.kind === 'message_in' && baseId(l.externalId) === baseId(p.externalId)),
          ),
      )
      .map((p) => p.id),
  );
}
