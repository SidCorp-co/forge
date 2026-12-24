// A draft answering an owner notice, read against the notice's own lines (ISS-2047 c4): the evening
// message left out the scheduled-runs share the notice carried. A nudge the master sees in the draft
// check, never a refusal: a line may be reworded, never left out.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

const NUMBER = /\d+/g;

const numbersOf = (t: string): string[] => t.match(NUMBER) ?? [];

/** A line is carried when one of its numbers shows in the draft, in whatever words; a line with no number is not judged. */
export function noticeLinesMissing(draft: string, lines: readonly string[]): string[] {
  const held = new Set(numbersOf(draft));
  return lines.filter((l) => {
    const nums = numbersOf(l);
    return nums.length > 0 && !nums.some((n) => held.has(n));
  });
}

export const noticeMissingNote = (missing: readonly string[]): string =>
  missing.length === 0
    ? ''
    : `The notice this answers carried ${missing.length} line${missing.length === 1 ? '' : 's'} whose figures the draft shows none of: ${missing.map((l) => `"${l.length > 120 ? `${l.slice(0, 119)}…` : l}"`).join('; ')}. Every line of the notice is said, in your own words; a line may be reworded, never left out.`;

/** The lines of the owner notice handed in this thread, or none where the thread is no notice's. */
export async function noticeLinesOfThread(rid: string, thread: string): Promise<string[]> {
  const [row] = await db
    .select({ input: supportActions.input })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
      ),
    )
    .limit(1);
  const lines = (row?.input as { ownerNotice?: { lines?: unknown } } | null)?.ownerNotice?.lines;
  return Array.isArray(lines) ? lines.filter((l): l is string => typeof l === 'string') : [];
}
