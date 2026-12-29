// What the master already posted in the thread, from core's record, said before it posts again (FB-1313), an ask
// still unanswered shown whole and a draft asking it again flagged (FB-1737).

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reportFailure } from '../lib/error-tracking.js';
import { openAskShown, openAsksOf, type PostedLine, repeatedAskFlag } from './master-draft-repeat.js';

export const EARLIER_SHOWN = 5;
const LINES_READ = 100;
const FIRST_WORDS = 12;

export interface EarlierRead {
  note: string;
  flags: string[];
}

const firstWords = (text: string): string => {
  const words = text.trim().split(/\s+/u);
  return words.length > FIRST_WORDS ? `${words.slice(0, FIRST_WORDS).join(' ')}…` : words.join(' ');
};

export function earlierNoteOf(
  projectId: string,
  lines: readonly PostedLine[],
  draft = '',
): EarlierRead {
  if (lines.length === 0) {
    return {
      note: 'Core’s record holds no line of this thread, so what was said there could not be read here: this check cannot tell whether you posted it already.',
      flags: [],
    };
  }
  const own = lines.filter(
    (l) => l.tool === 'master_post' && (l.forProject ?? l.projectId) === projectId && l.text,
  );
  if (own.length === 0) return { note: '', flags: [] };
  const open = openAsksOf(projectId, lines);
  const shown = own
    .slice(0, EARLIER_SHOWN)
    .map((l) => `at ${l.at.toISOString()} "${firstWords(l.text as string)}"`);
  const waiting = open
    .slice(0, EARLIER_SHOWN)
    .map((a) => `at ${a.at.toISOString()} "${openAskShown(a)}"`);
  const flag = repeatedAskFlag(draft, open);
  return {
    note: `You posted in this thread already (newest first): ${shown.join('; ')}. Say nothing those said: edit one, or post only what is new.${
      waiting.length > 0
        ? ` Still unanswered by whom it asked: ${waiting.join('; ')}. Wait for that answer, or follow up on that post; never ask it again.`
        : ''
    }`,
    flags: flag ? [flag] : [],
  };
}

export async function earlierNote(
  projectId: string,
  rid: string,
  thread: string,
  draft = '',
): Promise<EarlierRead> {
  try {
    const rows = await db
      .select({
        tool: supportActions.tool,
        projectId: supportActions.projectId,
        forProject: sql<string | null>`${supportActions.input}->>'for'`,
        at: supportActions.createdAt,
        text: sql<string | null>`${supportActions.input}->>'text'`,
        kind: supportActions.kind,
        actorKind: supportActions.actorKind,
        label: supportActions.actorLabel,
      })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, rid),
          eq(supportActions.thread, thread),
          sql`NOT EXISTS (SELECT 1 FROM support_actions d WHERE d.tool = 'master_post_delete' AND d.external_id = ${supportActions.externalId})`,
        ),
      )
      .orderBy(desc(supportActions.createdAt))
      .limit(LINES_READ);
    return earlierNoteOf(projectId, rows, draft);
  } catch (err) {
    reportFailure(err, { tags: { door: 'support.master-draft-checks', read: 'thread-lines' } });
    return {
      note: 'The lines of this thread could not be read, so this check cannot tell whether you posted it already.',
      flags: [],
    };
  }
}
