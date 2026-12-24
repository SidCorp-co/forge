// What a turn in a project's technical thread is told of what its owner owes (ISS-1603). His message
// there opens ONE turn, in that thread, and its reply is posted there: it is never copied into a users'
// room's thread, where it opened a turn per room whose reply landed in a stale thread. The asks the
// project's rooms put to him in this thread that he has not answered, and the cases waiting on his
// seat, ride that one turn as facts, so the agent settles the ones his words answer from here
// (`support.answer_question`, `support.case_say`), and reads a room's thread it is pointed at
// (`technical-thread-room.ts:roomsHoldingThread`). Core writes no word of the answer.

import { casesWaitingOnOwner } from '../cases/index.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { orgSiblingProjects } from '../projects/index.js';
import { openAsksOf } from './owner-answer.js';
import type { AskedAt, AskInput } from './owner-ask.js';
import { type ActionRow, type RoomRow, roomById } from './store.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

const SHOWN = 8;
const WORDS = 240;
const clipped = (t: string) => (t.length > WORDS ? `${t.slice(0, WORDS - 1).trimEnd()}…` : t);

/** The asks put in `thread` of the shared room `rid` that his reply has not answered yet. */
async function waitingAsks(rid: string, thread: string): Promise<ActionRow[]> {
  return (await openAsksOf(rid)).filter((a) => (a.output as AskedAt).thread === thread);
}

/**
 * The note a turn in the project's own technical thread carries: what waits on the owner, oldest
 * first; null where `thread` is no project's recorded thread of this room, or nothing waits.
 */
export async function technicalOwesNote(room: RoomRow, thread: string): Promise<string | null> {
  if (room.kind !== 'operations') return null;
  // a thread several projects record is each one's: what waits on his seat in ANY of them is shown (ISS-2193)
  const slugs = (await projectSlugsOfRecordedThreads(room)).get(thread) ?? [];
  const siblings = await orgSiblingProjects(room.projectId);
  const projectIds = slugs.flatMap((slug) => siblings.find((p) => p.slug === slug)?.id ?? []);
  if (projectIds.length === 0) return null;
  const asks = await waitingAsks(room.rid, thread);
  const cases = (await Promise.all(projectIds.map((id) => casesWaitingOnOwner(id)))).flat();
  if (asks.length === 0 && cases.length === 0) return null;
  const lines: string[] = [];
  for (const a of asks.slice(0, SHOWN)) {
    const asked = a.input as AskInput;
    const from = (await roomById(a.roomId))?.rid ?? 'a room';
    const handle = asked.questionId ? `forgeQuestion ${asked.questionId}` : `ask ${a.id}`;
    // where it was asked from, so his plain answer is settled by id and heard where the person waits
    const where = `room ${from}, thread ${a.thread}${asked.caseId ? `, case ${asked.caseId}` : ''}`;
    lines.push(
      `- put to him from ${where} (${handle}):\n${markUntrusted(clipped(asked.question ?? ''), { source: 'the question put to the owner' })}`,
    );
  }
  for (const c of cases.slice(0, SHOWN)) {
    lines.push(
      `- case ${c.id} waits on him${c.recommendation ? `, recommended: ${clipped(c.recommendation)}` : ''}:\n${markUntrusted(clipped(c.body), { source: 'the case as its writer put it' })}`,
    );
  }
  return [
    'What the owner owes in this project, shown because he wrote in its technical thread. Your reply to him is posted in THIS thread and nowhere else; nothing was handed to any room:',
    ...lines,
    'Where his words answer one, settle it from here citing his message, without his replying to its line: support.answer_question { thread, forgeQuestion, message } for a question, support.answer_question { thread, ask, message } for an ask, support.answer_question { thread, case, message } for a case waiting on him (your own case_say as the room agent does not move his seat); the answer then reaches the thread of the asker. Where you cannot tell which he means, ask him once here. To see what someone reported in a room, read that thread with support.thread { thread } (a room of this organization, history only) and support.case_read.',
  ].join('\n');
}
