// A room whose turn failed with no model left to answer it hears of it from its own bot (ISS-1766).
// Core writes no line into a users' room (agent-is-the-voice, masters-speak-through-the-room-bot): it
// hands the room's bot the fact the way a master's hand-over does (`master-tell.ts`), a core
// `message_in` in the asker's thread, and the bot says it in its own words and the room's language.
//
// The bot's turn runs on a model too. Where every model is limited that turn fails the same way: the
// fact then waits as any message of a failed turn does (`turn-retry.ts:retryOrTell`, slow re-offers,
// the two-hour age bound) and goes with the first turn that runs once a model answers again. Nothing
// is dropped silently: the hand-over is recorded on the thread (`usage_limit_handed`) the moment it is
// made, once per message, so a failed turn of the fact itself hands nothing again.

import { recordCaseEvent } from './case-events.js';
import { LIMIT_HANDED_TOOL, limitHandedOf } from './limit-handed-read.js';
import { type ActionRow, insertAction, type RoomRow } from './store.js';
import { isMasterAnswer, waitsOnAnswer } from './turn-retry.js';

/** The note the bot reads: a fact for it, never words posted as they are. */
export const LIMIT_FACT_NOTE =
  'Facts for this thread. The model that answers this room is at its provider usage limit, so the message above in this thread has not been answered and cannot be until the limit lifts; it stays queued and is answered once it does. Tell the person who asked, in this thread yourself now, in your own words and in the language they write: that answering is paused for now and their message is kept, with no technical detail, no model or provider name and no promise of a time. Where the limit printed a reset time you do not hold, say none.';

/**
 * Hand the room's bot the usage-limit fact for each thread of `taken` that waits on an answer and was
 * not handed it yet. Answers how many threads were handed it. Posts nothing.
 */
export async function handLimitToBot(room: RoomRow, taken: readonly ActionRow[]): Promise<number> {
  const owed = taken.filter((m) => waitsOnAnswer(m) && !isMasterAnswer(m));
  const handed = await limitHandedOf(
    room.id,
    owed.map((m) => m.id),
  );
  const fresh = owed.filter((m) => !handed.has(m.id));
  const threads = new Map<string, ActionRow[]>();
  for (const m of fresh) threads.set(m.thread, [...(threads.get(m.thread) ?? []), m]);
  for (const [thread, msgs] of threads) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: msgs[0]?.conversationId ?? null,
      thread,
      kind: 'refused',
      actorKind: 'core',
      tool: LIMIT_HANDED_TOOL,
      output: { messages: msgs.map((m) => m.id) },
    });
    await recordCaseEvent({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: msgs[0]?.conversationId ?? null,
      thread,
      kind: 'message_in',
      actorKind: 'core',
      tool: LIMIT_HANDED_TOOL,
      input: { note: LIMIT_FACT_NOTE, tell: 'core' },
    });
  }
  return threads.size;
}
