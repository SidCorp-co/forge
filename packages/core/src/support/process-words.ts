// A users' room reads what changed for them, never our process, capacity or configuration (ISS-1561, ISS-1717 c11).

import { readersOf } from './grants.js';
import { no, type Outcome } from './outcome.js';
import { CAPACITY_PATTERN, PROCESS_WORDS_PATTERN } from './reply-patterns.js';
import { insertAction, type RoomRow } from './store.js';

export function processWordIn(text: string): string | null {
  const found = new RegExp(PROCESS_WORDS_PATTERN, 'i').exec(text);
  return found ? found[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim() : null;
}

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
  if (new RegExp(CAPACITY_PATTERN, 'i').test(` ${quote} `)) {
    return no(
      'SUPPORT_PROCESS_WORD',
      '/text',
      `nothing was posted: the reply says "${quote}", talk of our capacity or the room's configuration (a quota, a limit, a model, a token budget, a room setting), which a person in a users' room has no use for. Say what it means for them (what happens next and when, what they can do now) with none of it; capacity and configuration go to the technical thread.`,
    );
  }
  return no(
    'SUPPORT_PROCESS_WORD',
    '/text',
    `nothing was posted: the reply says "${quote}", a word of how our work is recorded and run, and a person in a users' room reads what changed for them. Say it in plain words (what is fixed, what they see now, what to do), with no ledger, record, verdict, master, landing, branch, commit or session; the technical thread is where those words belong.`,
  );
}
