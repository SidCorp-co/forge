// Whom a project's standing holds wait on, by the name their words give (ISS-2288 c179, FB-1897): sidchat ISS-744
// held on "waits on Jarvis: merged APK on .30", and Jarvis's "@babo ... installed on .30" is what the hold waited for.
// A hold is an issue's newest reasoned decision, on a status that holds a wait, whose date has not passed; its words
// are read by the rule the stale list and the events door read (`wait-words.ts:namesWhatItWaitsOn`).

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
  /** The person the hold's words say it waits on, as they name them ("Jarvis", "anh Thanh"). */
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

/**
 * Each of `items` whose words say they wait on a person, with whom they name; the one reading a hold's and a
 * master's room promise's words both take (ISS-2288 c179).
 */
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
