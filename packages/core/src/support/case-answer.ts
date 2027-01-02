// A master's say in a case reaches the room agent that asked it (ISS-1606, REQ-120 BC-1). `case_wait`
// holds a turn for 30 seconds at most and the master-wake consumer wakes master seats only, so an
// answer that came minutes later started no turn: the person heard it when they next wrote. The
// asking thread is the one the agent's own `case_say` was recorded on (`case-act.ts:recordHandOn`);
// the answer is recorded there as a core `message_in`, the single path a master's tell and a followed
// item's result take (`case-events.ts:recordCaseEvent`), and handed to the room's session by
// `deliverWaiting`: a turn where none runs, written into the running one where one does. Core posts
// nothing and says nothing for the agent; a case no room agent asked from has no thread and starts none.

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { consume } from '../outbox/index.js';
import { recordCaseEvent } from './case-events.js';
import { deliverWaiting } from './dispatch.js';
import { masterVoiceOf } from './master-voice.js';
import { RESULT_HAND_IN_PREFIXES } from './reply-investigation.js';
import { NEVER_NAME_THE_HAND, WORK_AS_YOURS } from './room-voice.js';
import { titleWords } from './room-read-words.js';
import { insertAction, roomById } from './store.js';

/** The tool the answer is recorded under. */
export const CASE_ANSWER_TOOL = 'case_answered';

/** The note a master's say reaches the asking thread's session as: his words stand in an untrusted frame. */
export function caseAnswerNote(c: { id: string; title: string }, body: string): string {
  return `Case ${c.id}, "${titleWords(c.title, 'case')}", which you opened from this thread, has its answer.\n${markUntrusted(body, { source: 'the answer' })}\nThe person in this thread is waiting on it and has not written since. Read the case (support.case_read) if you need the rest, then tell them yourself now, in your own words and in the language they write, what it means for them and what to check, ${NEVER_NAME_THE_HAND}; ${WORK_AS_YOURS}; never the answer's words as they are written (they are for you). Where it asks something of them, ask it. Where your earlier turn already told them this, add only what changed since: a state change, a block or a promise that slipped, with what blocks it and the next step; where nothing changed, say nothing new.`;
}

/**
 * The thread a room agent asked a case from: its latest `case_say` from a users' room's thread, or,
 * where only the project's technical thread ever said in it, that one; null where none was made from a
 * thread. The technical thread's own say in a case (the owner's answer, a follow-up) is never the
 * asking thread while a users' room asked it: it would take the master's later say away from the
 * people who asked (ISS-1686).
 */
export async function askingThread(caseId: string) {
  const [row] = await db
    .select({ action: supportActions })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'operation'),
        eq(supportActions.tool, 'case_say'),
        sql`${supportActions.output} ->> 'case' = ${caseId}`,
      ),
    )
    .orderBy(sql`(${supportRooms.kind} = 'operations')`, desc(supportActions.createdAt))
    .limit(1);
  return row?.action ?? null;
}

/** The master's message `seq` of the case, handed to the asking thread's session; true where a turn was owed. */
export async function tellCaseAnswer(p: { caseId: string; seq: number }): Promise<boolean> {
  const asked = await askingThread(p.caseId);
  if (!asked?.conversationId) return false;
  const [msg] = await db
    .select({ body: caseMessages.body, title: cases.title })
    .from(caseMessages)
    .innerJoin(cases, eq(cases.id, caseMessages.caseId))
    .where(and(eq(caseMessages.caseId, p.caseId), eq(caseMessages.seq, p.seq)))
    .limit(1);
  if (!msg) return false;
  const room = await roomById(asked.roomId);
  if (!room) return false;
  // a voiced room has no agent to hand the answer to: its master answers the thread itself (ISS-1885, REQ-128 BC-5).
  // The answer is entered as taken by the master, so a binding switched back to its agent (BC-14 rollback)
  // never has the sweep hand it to that agent as if it were unheard
  if (await masterVoiceOf(room)) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: asked.conversationId,
      thread: asked.thread,
      kind: 'operation',
      actorKind: 'core',
      tool: CASE_ANSWER_TOOL,
      input: { case: p.caseId, seq: p.seq, takenBy: 'master' },
      externalId: `${RESULT_HAND_IN_PREFIXES.caseAnswer}${p.caseId}:${p.seq}`,
    });
    return false;
  }
  const recorded = await recordCaseEvent({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: asked.conversationId,
    thread: asked.thread,
    kind: 'message_in',
    actorKind: 'core',
    tool: CASE_ANSWER_TOOL,
    input: { note: caseAnswerNote({ id: p.caseId, title: msg.title }, msg.body), case: p.caseId },
    // a redelivered event records the same message once
    externalId: `${RESULT_HAND_IN_PREFIXES.caseAnswer}${p.caseId}:${p.seq}`,
  });
  if (!recorded) return false;
  await deliverWaiting(room.id).catch((err) =>
    logger.error(
      { err, roomId: room.id },
      'support: a master’s case answer waits for the next turn',
    ),
  );
  return true;
}

export function registerSupportCaseAnswer(): void {
  consume('case.masterSaid', {
    name: 'support-case-answer',
    handle: async (p) => {
      await tellCaseAnswer(p);
    },
  });
}
