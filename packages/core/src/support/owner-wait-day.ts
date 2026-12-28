// ISS-1603 c6: an owner wait open a day after his thread was told goes to the master to raise once (`answers` names the row).
// FB-1686 (ISS-2282): a wait already put to him counts as raised, whenever it was put: a master post naming the row,
// a master settle of the row, or an ask on record in that thread (`owner-wait-asked.ts`); it is then held on him.

import { and, eq, gt, isNotNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projects } from '../db/schema.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { readProjectDocument } from '../project-config/index.js';
import { ownerAskedIn } from './owner-wait-asked.js';
import { OWNER_WAIT_TOOL, waitsOfTheOwner } from './owner-wait-surface.js';
import { answersOfRow, MASTER_POST, MASTER_SETTLE, postAnswersOf } from './thread-answer.js';
import { projectWaits, type Wait } from './wait-reminder-waits.js';

const OWNER_WAIT_DAY_MS = 24 * 60 * 60_000;
const SURFACED_LOOKBACK_MS = 30 * OWNER_WAIT_DAY_MS;

export interface OwnerWaitPastADay {
  wait: string;
  ask: string;
  link: string;
  since: string;
  owes: string[];
  surfaced: { row: string; rid: string; thread: string; at: string };
  raisedAt: string | null;
  /** The chat message the raise is on record by: the post, or the message a settle named. */
  raisedBy: string | null;
}

export async function ownerWaitsPastADay(
  projectId: string,
  now: Date = new Date(),
): Promise<OwnerWaitPastADay[]> {
  const surfacedAll = await db
    .select({
      row: supportActions.id,
      externalId: supportActions.externalId,
      round: sql<string | null>`${supportActions.input}->>'round'`,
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
  const first = [...surfacedAll].sort((a, b) => a.at.getTime() - b.at.getTime());
  const told = waits.flatMap((w) => {
    const s = first.find((row) => isToldOf(w, row));
    return s && w.since ? [{ w, since: w.since, s }] : [];
  });
  const due = told.map((t) => t.s);
  if (due.length === 0) return [];
  const rows = due.map((s) => sql`${s.row}`);
  const named = sql`${postAnswersOf} ?| ARRAY[${sql.join(rows, sql`, `)}]::text[]`;
  const raises = await db
    .select({
      at: supportActions.createdAt,
      tool: supportActions.tool,
      named: sql<unknown>`${postAnswersOf}`,
      message: sql<
        string | null
      >`CASE WHEN ${supportActions.tool} = ${MASTER_SETTLE} THEN ${supportActions.input}->>'answer' ELSE ${supportActions.externalId} END`,
    })
    .from(supportActions)
    .where(
      and(
        or(
          and(eq(supportActions.tool, MASTER_POST), isNotNull(supportActions.externalId)),
          and(
            eq(supportActions.tool, MASTER_SETTLE),
            sql`${supportActions.output}->'reopened' IS NULL`,
          ),
        ),
        gt(supportActions.createdAt, new Date(Math.min(...due.map((s) => s.at.getTime())))),
        named,
      ),
    );
  return Promise.all(
    told.map(async ({ w, since, s }) => {
      const onRecord = raises
        .filter((r) => r.at.getTime() > s.at.getTime() && answersOfRow(r.named).includes(s.row))
        .map((r) => ({ at: r.at, by: r.message }));
      const asked = await ownerAskedIn(projectId, w, { rid: s.rid, thread: s.thread });
      if (asked) onRecord.push({ at: new Date(asked.at), by: asked.messageId });
      const raised = onRecord.sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      return {
        wait: w.id,
        ask: w.ask,
        link: w.link,
        since,
        owes: w.owes.map((o) => o.name),
        surfaced: { row: s.row, rid: s.rid, thread: s.thread, at: s.at.toISOString() },
        raisedAt: raised ? raised.at.toISOString() : null,
        raisedBy: raised?.by ?? null,
      };
    }),
  );
}

function isToldOf(
  w: Wait,
  row: { wait: string; round: string | null; externalId: string | null },
): boolean {
  if (row.wait !== w.id) return false;
  if (row.round !== null) return row.round === w.round;
  // a row from before rounds were kept: a case's wait is told apart by its start, another by its id
  return !w.id.startsWith('case:') || row.externalId === `owner-wait:${w.id}:${w.since}`;
}
