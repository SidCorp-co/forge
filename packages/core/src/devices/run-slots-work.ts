// Works out what each project may run on a box, slot lending included, beside the calls that ask
// (REQ-137 BC-7, ISS-1994): a declaration once read every project's admissible work under the box's lock.

import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { devices } from '../db/schema.js';
import { background } from '../lib/background.js';
import { logger } from '../lib/logger.js';
import { readAdmissibleIssues } from './admissible.js';
import { freshBoxHealth, readStoredBoxHealth } from './box-health.js';
import { type BoxSlots, keepBoxSlots } from './box-slots.js';
import { devicesPorts } from './ports.js';
import {
  allotSlots,
  ceilingOf,
  type ProjectNow,
  roomToLend,
  URGENT_PRIORITIES,
  wantsOf,
} from './run-slots.js';
import { runsInUse } from './runs-in-use.js';
import { slotOwedTo } from './slot-owed.js';

async function boundProjects(deviceId: string): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT DISTINCT r.project_id::text AS id
        FROM runners r JOIN projects p ON p.id = r.project_id
       WHERE r.device_id = ${deviceId} AND p.archived_at IS NULL`),
  );
  return rows.map((r) => r.id);
}

async function projectSlugs(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = rowsOf<{ id: string; slug: string }>(
    await db.execute(sql`
      SELECT id::text AS id, slug FROM projects WHERE id::text IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`),
  );
  return new Map(rows.map((r) => [r.id, r.slug]));
}

export async function workOutBoxSlots(deviceId: string): Promise<BoxSlots> {
  const [[device], bound, runs, admissible, steward] = await Promise.all([
    db
      .select({
        maxSubagents: devices.maxSubagents,
        boxHealth: devices.boxHealth,
        boxHealthAt: devices.boxHealthAt,
      })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1),
    boundProjects(deviceId),
    runsInUse(db, deviceId),
    readAdmissibleIssues({ deviceId }),
    devicesPorts().stewardSlotDemand(db, deviceId),
  ]);
  const ready = new Map<string, { n: number; urgent: boolean }>();
  for (const item of admissible.items) {
    const held = ready.get(item.projectId) ?? { n: 0, urgent: false };
    ready.set(item.projectId, {
      n: held.n + 1,
      urgent: held.urgent || URGENT_PRIORITIES.has(item.priority ?? ''),
    });
  }
  const ids = [...new Set([...bound, ...runs.keys(), ...ready.keys(), ...steward.keys()])];
  const slugs = await projectSlugs(ids);
  const now = await Promise.all(
    ids.map(
      async (
        projectId,
      ): Promise<ProjectNow & { waiting: number; name?: string; runs: number; jobs: number }> => {
        const [limit, owedTo] = await Promise.all([
          devicesPorts().readBuilderLimit(projectId),
          slotOwedTo(deviceId, projectId),
        ]);
        const mine = runs.get(projectId) ?? { runs: 0, builders: 0 };
        const jobs = steward.get(projectId) ?? { live: 0, waiting: 0, urgent: false };
        const work = ready.get(projectId) ?? { n: 0, urgent: false };
        const inUse = mine.runs + jobs.live;
        const name = slugs.get(projectId);
        return {
          projectId,
          ...(name === undefined ? {} : { name }),
          runs: mine.runs,
          jobs: jobs.live,
          inUse,
          wants: wantsOf({
            runs: inUse,
            readyBuilders: work.n,
            readySteward: jobs.waiting,
            builderRuns: mine.builders,
            builderMax: limit?.max ?? null,
          }),
          urgent: work.urgent || jobs.urgent,
          owed: owedTo !== null,
          waiting: work.n + jobs.waiting,
        };
      },
    ),
  );
  const capacity = device?.maxSubagents ?? null;
  const allotted = allotSlots(now, capacity ?? 0);
  const stored = readStoredBoxHealth(device?.boxHealth, device?.boxHealthAt ?? null);
  return {
    capacity,
    room: roomToLend(freshBoxHealth(stored, new Date())),
    projects: now.map(({ owed: _owed, ...p }) => {
      const held = allotted.get(p.projectId) ?? { share: 0, lent: 0 };
      return {
        ...p,
        slots: held.share + held.lent,
        lent: held.lent,
        ceiling: ceilingOf(now, capacity ?? 0, p.projectId),
      };
    }),
  };
}

export async function refreshBoxSlots(deviceId: string): Promise<void> {
  const at = new Date();
  await keepBoxSlots(deviceId, await workOutBoxSlots(deviceId), at);
}

const refreshes = background();
const under = new Map<string, { again: boolean }>();

export function refreshBoxSlotsLater(deviceId: string): void {
  const running = under.get(deviceId);
  if (running) {
    running.again = true;
    return;
  }
  const mine = { again: false };
  under.set(deviceId, mine);
  refreshes.start(
    async () => {
      try {
        do {
          mine.again = false;
          await refreshBoxSlots(deviceId);
        } while (mine.again);
      } finally {
        under.delete(deviceId);
      }
    },
    (err) => logger.error({ err, deviceId }, 'run-slots: a box could not be worked out'),
  );
}

export const boxSlotsSettled = (): Promise<void> => refreshes.settled();

export async function sweepBoxSlots(): Promise<void> {
  const online = await db
    .select({ id: devices.id })
    .from(devices)
    .where(eq(devices.status, 'online'));
  for (const { id } of online) refreshBoxSlotsLater(id);
  await boxSlotsSettled();
}
