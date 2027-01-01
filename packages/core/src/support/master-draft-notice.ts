// A draft answering an owner notice, read against the notice's own lines (ISS-2047 c4): the evening
// message left out the scheduled-runs share the notice carried. A nudge the master sees in the draft
// check, never a refusal: a line may be reworded, never left out, but a line whose owner ask was settled
// since the notice was handed is no longer owed (ISS-2288 c180), read from the asks as they stand now.

import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { askIdOfLine, withoutAskTail } from './owner-ask-store.js';

const NUMBER = /\d+/g;

const numbersOf = (t: string): string[] => t.match(NUMBER) ?? [];

/** A line is carried when one of its numbers shows in the draft, in whatever words; a line with no number is not judged. */
export function noticeLinesMissing(draft: string, lines: readonly string[]): string[] {
  const held = new Set(numbersOf(draft));
  return lines.filter((l) => {
    const nums = numbersOf(withoutAskTail(l));
    return nums.length > 0 && !nums.some((n) => held.has(n));
  });
}

export const noticeMissingNote = (missing: readonly string[]): string =>
  missing.length === 0
    ? ''
    : `The notice this answers carried ${missing.length} line${missing.length === 1 ? '' : 's'} whose figures the draft shows none of: ${missing.map(quoted).join('; ')}. Every line of the notice is said, in your own words; a line may be reworded, never left out, but an ask whose work is done is settled with the call on its line and left out.`;

function quoted(line: string): string {
  const said = withoutAskTail(line);
  const ask = askIdOfLine(line);
  return `"${said.length > 120 ? `${said.slice(0, 119)}…` : said}"${ask ? ` (ask ${ask})` : ''}`;
}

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
  const raw = (row?.input as { ownerNotice?: { lines?: unknown } } | null)?.ownerNotice?.lines;
  const lines = Array.isArray(raw) ? raw.filter((l): l is string => typeof l === 'string') : [];
  const asks = [...new Set(lines.flatMap((l) => askIdOfLine(l) ?? []))];
  if (asks.length === 0) return lines;
  const settled = new Set(
    (
      await db
        .select({ id: supportOwnerAsks.id })
        .from(supportOwnerAsks)
        .where(and(inArray(supportOwnerAsks.id, asks), ne(supportOwnerAsks.status, 'open')))
    ).map((r) => r.id),
  );
  return lines.filter((l) => !settled.has(askIdOfLine(l) ?? ''));
}
