// An owner idea or problem with no record after one working day is owed (ISS-1541, REQ-117 BC-6). The
// owner writes in his project's technical channel (a channel agent's room, where the binding names him
// by the chat server's account id: `grants.ts:isNamedOwner`) and what he raises there is for the agent
// that talks with him to turn into a requirement or feedback. When a working day has gone by and the
// thread holds neither (a Feedback the agent recorded in it, a followed Feedback link, or a conversation
// tied to a requirement), the day's run records the finding (`reply-bars-daily.ts`, observe only: no
// issue is sent back) and hands that same agent the owed message in the thread, once. Core writes
// nothing for the agent: the note states the facts and the agent decides.
//
// No message text is read: that a message RAISES something is read from its length alone (the first
// words of a greeting or a yes are short; an idea or a problem takes a sentence or two). A coarse bar
// by design: it can miss a short raise, and a long answer to a question counts until a record is linked;
// the count is an observation, and the rule is named so the bar can be tuned on what it finds.
//
// Not covered: an operations room, whose binding names no owner by chat identity.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { deliverWaiting } from './dispatch.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { insertAction, roomById } from './store.js';

/** The rule an idea with no record is named under. */
export const IDEA_RULE = 'owner_idea_unlinked';
/** A message raises something when it runs at least this many characters (a sentence or two). */
export const IDEA_MIN_CHARS = 80;
/** How far back an owed message is still looked for: past a week it is the Audit's, not the day's. */
export const IDEA_LOOKBACK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How many threads a finding names before it counts the rest. */
const NAMED = 5;

/**
 * The moment a message must predate to have waited one WORKING day at `now`: one day back, a Saturday
 * or Sunday not counting (a message written Friday afternoon is owed from Tuesday morning).
 */
export function workingDayCutoff(now: Date): Date {
  let at = new Date(now.getTime() - DAY_MS);
  while (at.getUTCDay() === 0 || at.getUTCDay() === 6) at = new Date(at.getTime() - DAY_MS);
  return at;
}

/** One owner message that raised something no record holds. */
export interface UnlinkedIdea {
  projectId: string;
  roomId: string;
  rid: string;
  conversationId: string | null;
  thread: string;
  messageId: string | null;
  at: Date;
}

type Row = {
  room_id: string;
  rid: string;
  conversation_id: string | null;
  thread: string;
  actor_key: string | null;
  external_id: string | null;
  created_at: Date | string;
};

/**
 * The owner's messages in `projectId`'s channel-agent rooms written in `[from, before)`, long enough to
 * raise something, in a thread where nothing recorded since holds a Feedback or a requirement.
 */
export async function readUnlinkedIdeas(
  projectId: string,
  from: Date,
  before: Date,
): Promise<UnlinkedIdea[]> {
  const rows = (await db.execute(sql`
    SELECT a.room_id, r.rid, a.conversation_id, a.thread, a.actor_key, a.external_id, a.created_at
      FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE a.project_id = ${projectId} AND r.kind = 'agent'
       AND a.kind = 'message_in' AND a.actor_kind = 'member'
       AND a.created_at >= ${from.toISOString()}::timestamptz
       AND a.created_at < ${before.toISOString()}::timestamptz
       AND length(coalesce(a.input->>'text', '')) >= ${IDEA_MIN_CHARS}
       AND NOT EXISTS (
         SELECT 1 FROM support_actions l
          WHERE l.room_id = a.room_id AND l.thread = a.thread
            AND l.feedback_id IS NOT NULL AND l.created_at >= a.created_at)
       AND NOT EXISTS (
         SELECT 1 FROM support_feedback_links f
          WHERE f.room_id = a.room_id AND f.thread = a.thread)
       AND NOT EXISTS (
         SELECT 1 FROM conversations c
          WHERE c.id = a.conversation_id AND c.requirement_id IS NOT NULL)
     ORDER BY a.created_at
  `)) as unknown as Row[];
  const owners = new Map<string, string | null>();
  const out: UnlinkedIdea[] = [];
  for (const row of rows) {
    if (!owners.has(row.room_id)) {
      const room = await roomById(row.room_id);
      owners.set(row.room_id, room ? (grantsOf(await supportConfigOf(room)).owner ?? null) : null);
    }
    const owner = owners.get(row.room_id);
    if (!owner || row.actor_key !== owner) continue;
    out.push({
      projectId,
      roomId: row.room_id,
      rid: row.rid,
      conversationId: row.conversation_id,
      thread: row.thread,
      messageId: row.external_id,
      at: new Date(row.created_at),
    });
  }
  return out;
}

/** The day's findings, one per room: how many threads hold an owner idea with no record. */
export function ideaFindings(
  ideas: readonly UnlinkedIdea[],
): { room: string; rule: typeof IDEA_RULE; detail: string }[] {
  const byRoom = new Map<string, UnlinkedIdea[]>();
  for (const i of ideas) byRoom.set(i.rid, [...(byRoom.get(i.rid) ?? []), i]);
  return [...byRoom].map(([room, list]) => {
    const threads = [...new Set(list.map((i) => i.thread))];
    const named = threads.slice(0, NAMED).join(', ');
    const more = threads.length > NAMED ? ` and ${threads.length - NAMED} more` : '';
    return {
      room,
      rule: IDEA_RULE,
      detail: `${list.length} owner message(s) in ${threads.length} thread(s) raised an idea or a problem and, after one working day, no requirement or feedback is linked, the bar is a record: ${named}${more}; owed to the agent that talked with him`,
    };
  });
}

/** The note the agent is handed in the thread: facts only, the agent decides what to record. */
export const ideaOwedNote = (messageId: string | null): string =>
  `Owed work, as facts: the owner's message${messageId ? ` ${messageId}` : ''} in this thread raised an idea or a problem, and a working day later no Feedback or requirement is linked to the thread. It is yours: record it (or link the requirement it belongs to) in your own words, or tell him why it needs neither. It blocks nothing.`;

/**
 * Hand each unlinked message's agent the owed note, once per message: the note is one more
 * message in the owner's thread (`insertAction` keeps it unique per room and message). Returns how many
 * were handed now. A room that cannot be read is logged and skipped.
 */
export async function handIdeasOwed(ideas: readonly UnlinkedIdea[]): Promise<number> {
  const rooms = new Set<string>();
  let handed = 0;
  for (const i of ideas) {
    try {
      const row = await insertAction({
        roomId: i.roomId,
        projectId: i.projectId,
        conversationId: i.conversationId,
        thread: i.thread,
        kind: 'message_in',
        actorKind: 'core',
        input: { note: ideaOwedNote(i.messageId), owed: IDEA_RULE },
        externalId: `idea-owed-${i.messageId ?? i.at.getTime()}`,
      });
      if (row) {
        handed += 1;
        rooms.add(i.roomId);
      }
    } catch (err) {
      logger.error({ err, roomId: i.roomId }, 'support: an owed owner idea was not handed on');
    }
  }
  for (const roomId of rooms) await deliverWaiting(roomId);
  return handed;
}
