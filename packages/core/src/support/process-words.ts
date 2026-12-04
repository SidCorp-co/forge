// The words of our process in a users' room (ISS-1561 6a, owner 2026-12-04): see the pattern. // i18n-allow: names the Vietnamese words policed
// verdict, master, landing, a branch, commit, a session. A person in a users' room reads what
// changed for them, never how the work was recorded, so a reply holding one is refused by name and the
// agent writes it again in plain words. Only a room session's `reply` into a room the product's users
// read is read; the technical thread and a team room are not. The same words are counted by the daily
// rule (`reply-patterns.ts:PROCESS_WORDS_PATTERN`, read inside `ledger_text`): one source for both.

import { readersOf } from './grants.js';
import { no, type Outcome } from './outcome.js';
import { PROCESS_WORDS_PATTERN } from './reply-patterns.js';
import { insertAction, type RoomRow } from './store.js';

/** The first process word a text holds, as it was written, or null. */
export function processWordIn(text: string): string | null {
  const found = new RegExp(PROCESS_WORDS_PATTERN, 'i').exec(text);
  return found ? found[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim() : null;
}

/** Null where the post may go; otherwise the refusal, recorded on the thread with nothing posted. */
export async function processWordRefusal(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  text: string,
  tool: string,
): Promise<Outcome<never> | null> {
  if (tool !== 'reply') return null;
  const quote = processWordIn(text);
  if (!quote) return null;
  if ((await readersOf(room)) !== 'users') return null;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread,
    kind: 'refused',
    actorKind: 'session',
    tool,
    input: { text },
    output: { code: 'SUPPORT_PROCESS_WORD', quote },
  });
  return no(
    'SUPPORT_PROCESS_WORD',
    '/text',
    `nothing was posted: the reply says "${quote}", a word of how our work is recorded and run, and a person in a users' room reads what changed for them. Say it in plain words (what is fixed, what they see now, what to do), with no ledger, record, verdict, master, landing, branch, commit or session; the technical thread is where those words belong.`,
  );
}
