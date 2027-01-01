// Whom a project's standing holds wait on, by the name their words give (ISS-2288 c179): the stale list's rule (`wait-words.ts`).
import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { personNamedBy } from './park-owed.js';
import { projectPeopleOf } from './project-people.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import { roomNameIn } from './room-name.js';
import { namesWhatItWaitsOn, STATUSES_THAT_HOLD_A_WAIT } from './wait-words.js';

export interface HoldWaiter {
  issueId: string;
  who: string;
}

export async function holdWaitersOf(
  projectId: string,
  now: Date = new Date(),
): Promise<HoldWaiter[]> {
  const statuses = sql.join(
    STATUSES_THAT_HOLD_A_WAIT.map((s) => sql`${s}`),
    sql`, `,
  );
  const held = (await db.execute(sql`
    SELECT i.id::text AS id FROM issues i
     WHERE i.project_id = ${projectId}::uuid AND i.archived_at IS NULL
       AND i.status IN (${statuses})
       AND EXISTS (SELECT 1 FROM activity_log a
                    WHERE a.issue_id = i.id AND a.action = ${recordAction('decision')})
  `)) as unknown as { id: string }[];
  if (held.length === 0) return [];
  const latest = new Map<string, Awaited<ReturnType<typeof reasonedDecisionsOn>>[number]>();
  for (const d of await reasonedDecisionsOn(held.map((h) => h.id)))
    if (!latest.has(d.issueId)) latest.set(d.issueId, d);
  const standing = [...latest.values()].filter((d) => d.until === null || d.until > now);
  return (
    await waitersNamedIn(
      projectId,
      standing.map((d) => ({
        issueId: d.issueId,
        words: `${d.decision ?? ''} ${d.why} ${d.condition ?? ''}`,
      })),
    )
  ).map(({ issueId, who }) => ({ issueId, who }));
}

export async function waitersNamedIn<T extends { words: string }>(
  projectId: string,
  items: readonly T[],
): Promise<(T & { who: string })[]> {
  if (items.length === 0) return [];
  const people = await projectPeopleOf(projectId);
  return items.flatMap((item) => {
    if (!namesWhatItWaitsOn({ condition: null, decision: null, why: item.words }, people))
      return [];
    const who = roomNameIn(item.words) ?? personNamedBy(item.words, people);
    return who ? [{ ...item, who }] : [];
  });
}
