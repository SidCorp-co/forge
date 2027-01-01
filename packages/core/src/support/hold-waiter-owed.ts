// A message to the master from the person one of its holds or open room promises waits on is owed, however the
// receiver placed it (ISS-2288 c179, FB-1897): sidchat ISS-744 held on "waits on Jarvis: merged APK on .30", and
// Jarvis's "@babo ... APK merged and installed on .30" reads as a statement, so the receiver set it on a fact, an
// exchange that wakes no master (ISS-2207), and the master met it 30 minutes later inside another pass. The
// placement still decides every other message; this reads only the record: the mention of the bot the chat server
// parsed (`inbound.ts:addressedOf`) and the author's names against the name the hold's or promise's words give.

import { holdWaitersOf, personNamedBy, waitersNamedIn } from '../issues/index.js';
import { openPromisesOf } from './master-promise-read.js';

export interface HeardAuthor {
  id: string;
  actorKind: string;
  actorLabel: string | null;
  input: unknown;
}

const mentionsTheBot = (r: HeardAuthor) =>
  r.actorKind === 'member' && (r.input as { addressed?: unknown } | null)?.addressed === 'you';

/** The names a chat account goes by: its username, its display name, and each word of either. */
function namesOf(r: HeardAuthor): string[] {
  const display = (r.input as { displayName?: unknown } | null)?.displayName;
  const full = [r.actorLabel, typeof display === 'string' ? display : null].flatMap((n) =>
    n?.trim() ? [n.trim()] : [],
  );
  return [...new Set([...full, ...full.flatMap((n) => n.split(/[^\p{L}\p{N}]+/u))])];
}

export const waitsOnAuthor = (waiters: readonly { who: string }[], r: HeardAuthor): boolean =>
  mentionsTheBot(r) && waiters.some((w) => personNamedBy(w.who, namesOf(r)) !== null);

/** Whom the master of `projectId` waits on: the person each standing hold's words name, and each open room promise's. */
export async function waitersOf(
  projectId: string,
  now: Date = new Date(),
): Promise<{ who: string }[]> {
  const [holds, promises] = await Promise.all([
    holdWaitersOf(projectId, now),
    openPromisesOf(projectId).then((open) =>
      waitersNamedIn(
        projectId,
        open.map((p) => {
          const moved = p.moves.at(-1);
          return {
            words: [p.what, p.waitsOn, moved?.reason, moved?.waitsOn].filter(Boolean).join(' '),
          };
        }),
      ),
    ),
  ]);
  return [...holds, ...promises];
}

/** The ids among `rows` that mention the bot and come from whom a hold or open promise of `projectId` waits on. */
export async function raisedByWaitOf(
  projectId: string,
  rows: readonly HeardAuthor[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const asking = rows.filter(mentionsTheBot);
  if (asking.length === 0) return new Set();
  const waiters = await waitersOf(projectId, now);
  if (waiters.length === 0) return new Set();
  return new Set(asking.filter((r) => waitsOnAuthor(waiters, r)).map((r) => r.id));
}
