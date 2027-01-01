// A draft answering an owner notice, read against the notice's own lines (ISS-2047 c4) as their asks stand now
// (ISS-2288 c180). A nudge the master sees in the draft check, never a refusal.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { askIdOfLine, withoutAskTail, withoutSettledAsks } from './owner-ask-store.js';

const NUMBER = /\d+/g;

const numbersOf = (t: string): string[] => t.match(NUMBER) ?? [];

export function noticeLinesMissing(draft: string, lines: readonly string[]): string[] {
  const held = new Set(numbersOf(draft));
  return lines.filter((l) => {
    const nums = numbersOf(withoutAskTail(l));
    return nums.length > 0 && !nums.some((n) => held.has(n));
  });
}

const cut = (said: string) => (said.length > 120 ? `${said.slice(0, 119)}…` : said);
const quoted = (line: string) =>
  `"${cut(withoutAskTail(line))}"${askIdOfLine(line) ? ` (ask ${askIdOfLine(line)})` : ''}`;

export const noticeMissingNote = (missing: readonly string[]): string =>
  missing.length === 0
    ? ''
    : `The notice this answers carried ${missing.length} line${missing.length === 1 ? '' : 's'} whose figures the draft shows none of: ${missing.map(quoted).join('; ')}. Every line of the notice is said, in your own words; a line may be reworded, never left out, but an ask whose work is done is settled with the call on its line and left out.`;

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
  return withoutSettledAsks(
    Array.isArray(raw) ? raw.filter((l): l is string => typeof l === 'string') : [],
  );
}
