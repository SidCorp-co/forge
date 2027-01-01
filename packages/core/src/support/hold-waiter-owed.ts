// A message to the master from the person one of its holds waits on is owed, however the receiver placed it
// (ISS-2288 c179, FB-1897): sidchat ISS-744 held on "waits on Jarvis: merged APK on .30", and Jarvis's
// "@babo ... APK merged and installed on .30" reads as a statement, so the receiver set it on a fact, an
// exchange that wakes no master (ISS-2207), and the master met it 30 minutes later inside another pass. The
// placement still decides every other message; this reads only the record: the mention of the bot the chat server
// parsed (`inbound.ts:addressedOf`) and the author's names against the name the hold's words give.

import { type HoldWaiter, holdWaitersOf, personNamedBy } from '../issues/index.js';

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

export const waitsOnAuthor = (waiters: readonly HoldWaiter[], r: HeardAuthor): boolean =>
  mentionsTheBot(r) && waiters.some((w) => personNamedBy(w.who, namesOf(r)) !== null);

/** The ids among `rows` that mention the bot and come from whom a hold of `projectId` waits on. */
export async function raisedByHoldOf(
  projectId: string,
  rows: readonly HeardAuthor[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const asking = rows.filter(mentionsTheBot);
  if (asking.length === 0) return new Set();
  const waiters = await holdWaitersOf(projectId, now);
  if (waiters.length === 0) return new Set();
  return new Set(asking.filter((r) => waitsOnAuthor(waiters, r)).map((r) => r.id));
}
