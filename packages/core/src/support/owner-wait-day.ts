// ISS-1603 c6: an owner wait open a day after his thread was told goes to the master to raise once (`answers` names the row).

import { and, eq, gt, isNotNull, lte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { readProjectDocument } from '../project-config/index.js';
import { OWNER_WAIT_TOOL, waitsOfTheOwner } from './owner-wait-surface.js';
import { answersOfRow, MASTER_POST, postAnswersOf } from './thread-answer.js';
import { projectWaits } from './wait-reminder-waits.js';

export const OWNER_WAIT_DAY_MS = 24 * 60 * 60_000;
const SURFACED_LOOKBACK_MS = 30 * OWNER_WAIT_DAY_MS;

export interface OwnerWaitPastADay {
  wait: string;
  ask: string;
  link: string;
  since: string;
  owes: string[];
  surfaced: { row: string; rid: string; thread: string; at: string };
  raisedAt: string | null;
}

export async function ownerWaitsPastADay(
  projectId: string,
  now: Date = new Date(),
): Promise<OwnerWaitPastADay[]> {
  const surfacedAll = await db
    .select({
      row: supportActions.id,
      externalId: supportActions.externalId,
      wait: sql<string>`${supportActions.input}->>'wait'`,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, OWNER_WAIT_TOOL),
        sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`,
        lte(supportActions.createdAt, new Date(now.getTime() - OWNER_WAIT_DAY_MS)),
        gt(supportActions.createdAt, new Date(now.getTime() - SURFACED_LOOKBACK_MS)),
      ),
    );
  if (surfacedAll.length === 0) return [];
  const [project] = await db
    .select({ slug: projects.slug, owner: projects.createdBy })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) return [];
  const decider = (await readProjectDocument(projectId))?.document.productDecider?.userId;
  const waits = waitsOfTheOwner(
    await projectWaits(projectId, project.slug, null, now),
    decider,
    project.owner,
  );
  const open = new Set(waits.map((w) => `owner-wait:${w.id}:${w.since}`));
  const due = surfacedAll.filter((s) => s.externalId !== null && open.has(s.externalId));
  if (due.length === 0) return [];
  const raises = await db
    .select({ at: supportActions.createdAt, named: sql<unknown>`${postAnswersOf}` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, MASTER_POST),
        isNotNull(supportActions.externalId),
        gt(supportActions.createdAt, new Date(Math.min(...due.map((s) => s.at.getTime())))),
        sql`${postAnswersOf} ?| ARRAY[${sql.join(
          due.map((s) => sql`${s.row}`),
          sql`, `,
        )}]::text[]`,
      ),
    );
  return due.flatMap((s) => {
    const w = waits.find((x) => x.id === s.wait);
    if (!w?.since) return [];
    const dayMark = s.at.getTime() + OWNER_WAIT_DAY_MS;
    const raised = raises
      .filter((r) => r.at.getTime() >= dayMark && answersOfRow(r.named).includes(s.row))
      .map((r) => r.at)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return [
      {
        wait: w.id,
        ask: w.ask,
        link: w.link,
        since: w.since,
        owes: w.owes.map((o) => o.name),
        surfaced: { row: s.row, rid: s.rid, thread: s.thread, at: s.at.toISOString() },
        raisedAt: raised ? raised.toISOString() : null,
      },
    ];
  });
}
