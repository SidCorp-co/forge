// The owner's weekly gate-stalls report (ISS-2094 c12): each finished UTC week, every project a master
// worked is told how often agents stalled at each gate and how long they waited, zero said as zero.

import { projectsPassedBetween } from './masters/index.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { type GateStallRow, gateStallWeek } from './report-queries/index.js';

const DAY_MS = 86_400_000;
let toldWeek: string | null = null;

export function weekEndOf(now: Date): Date {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(midnight - ((now.getUTCDay() + 6) % 7) * DAY_MS);
}

const hours = (ms: number) => `${Math.round(ms / 360_000) / 10} h`;

export function gateStallWeekLine(rows: readonly GateStallRow[], from: string) {
  const stalls = rows.reduce((n, r) => n + r.stalls, 0);
  const waited = rows.reduce((n, r) => n + r.waitMs, 0);
  const title = `Gate stalls, week of ${from}: ${stalls} ${stalls === 1 ? 'stall' : 'stalls'}, ${hours(waited)} waiting`;
  if (rows.length === 0)
    return { title, body: 'Zero stalls: no agent waited on a gate this week.' };
  const lines = rows.map(
    (r) =>
      `${r.gate}: ${r.stalls} ${r.stalls === 1 ? 'stall' : 'stalls'}, ${hours(r.waitMs)} waiting${r.open > 0 ? `, ${r.open} still waiting` : ''}`,
  );
  return { title, body: lines.join('\n') };
}

export async function tellGateStallWeeks(now: Date = new Date()): Promise<number> {
  const until = weekEndOf(now);
  const from = new Date(until.getTime() - 7 * DAY_MS);
  const week = from.toISOString().slice(0, 10);
  if (toldWeek === week) return 0;
  let told = 0;
  for (const projectId of await projectsPassedBetween(from, until)) {
    const owner = await projectCreatorOf(projectId);
    if (!owner) continue;
    const line = gateStallWeekLine(await gateStallWeek(projectId, until), week);
    await emitNotification({
      userId: owner,
      projectId,
      type: 'ops_alert',
      severity: 'info',
      title: line.title,
      body: line.body,
      dedupeKey: `gate-stalls:${projectId}:${week}`,
    });
    told += 1;
  }
  toldWeek = week;
  return told;
}
