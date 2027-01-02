import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { runners } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { utf16String } from '../lib/utf16-string.js';
import {
  clearMasterFailures,
  type MasterFailureRow,
  openMasterFailure,
  tellMasterFailure,
} from './master-failures.js';
import { judgeFailingPlacement, TERMINAL_SESSION_STATUSES } from './master-outage.js';

export const PLACEMENT_WIRE_MAX = 50;
export const PLACEMENT_DETAIL_UNITS = 600;

const stoppedSchema = z
  .object({
    projectId: z.uuid(),
    slug: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    attempts: z.number().int().min(1).max(1_000_000),
    errorKind: z.string().trim().min(1).max(80),
    /** Unix second of the first failed start of this outage; an older box does not say. */
    firstAt: z.number().int().min(0).optional(),
    at: z.number().int().min(0),
    detail: utf16String(PLACEMENT_DETAIL_UNITS),
  })
  .strict();

const distinctProjects = (list: { projectId: string }[]) =>
  new Set(list.map((s) => s.projectId)).size === list.length;

const placementReportSchema = z
  .object({
    stopped: z
      .array(stoppedSchema)
      .max(PLACEMENT_WIRE_MAX)
      .refine(distinctProjects, { error: 'names a project twice' }),
    /** Masters with failed starts that the box still retries (ISS-2259); absent from an older box. */
    failing: z
      .array(stoppedSchema)
      .max(PLACEMENT_WIRE_MAX)
      .refine(distinctProjects, { error: 'names a project twice' })
      .default([]),
  })
  .strict()
  .refine(
    (r) => {
      const stopped = new Set(r.stopped.map((s) => s.projectId));
      return r.failing.every((f) => !stopped.has(f.projectId));
    },
    { error: 'names a project in both stopped and failing', path: ['failing'] },
  );

export type PlacementReport = z.infer<typeof placementReportSchema>;

export function parsePlacementReport(
  sent: unknown,
): { report: PlacementReport } | { refusal: string } {
  const parsed = placementReportSchema.safeParse(sent);
  if (parsed.success) return { report: parsed.data };
  const first = parsed.error.issues[0];
  const at = first?.path.length ? `masterPlacements.${first.path.join('.')}` : 'masterPlacements';
  return { refusal: `${at}: ${first?.message ?? 'not a placement report core can read'}` };
}

export function placementDetail(s: PlacementReport['stopped'][number]): string {
  return `${s.name} (${s.slug}) could not be started on ${s.attempts} attempts in a row (${s.errorKind}), the last at ${new Date(s.at * 1000).toISOString()}: ${s.detail}`;
}

const refused = (deviceId: string, reason: string) => {
  logger.warn(
    { deviceId, reason },
    'heartbeat: this box sent a placement report core cannot act on, so nothing was opened or cleared',
  );
  return { ack: { masterPlacements: { accepted: false, reason } } };
};

async function tellAtTheBound(row: MasterFailureRow): Promise<void> {
  if (row.toldAt) return;
  try {
    await tellMasterFailure(row);
  } catch (err) {
    logger.error(
      { err, failureId: row.id },
      'heartbeat: telling the owner of a stopped master failed; the health sweep retries it',
    );
  }
}

export async function heartbeatMasterPlacements(
  sent: unknown,
  deviceId: string,
  now: Date = new Date(),
): Promise<{ ack: Record<string, unknown> }> {
  if (sent === undefined) return { ack: {} };
  const read = parsePlacementReport(sent);
  if ('refusal' in read) return refused(deviceId, read.refusal);

  const bound = new Set(
    (
      await db
        .select({ projectId: runners.projectId })
        .from(runners)
        .where(and(eq(runners.deviceId, deviceId), eq(runners.type, 'claude-code')))
    ).map((r) => r.projectId),
  );
  for (const list of ['stopped', 'failing'] as const) {
    const unbound = read.report[list].findIndex((s) => !bound.has(s.projectId));
    if (unbound >= 0) {
      return refused(
        deviceId,
        `masterPlacements.${list}.${unbound}.projectId: this box is not bound to that project`,
      );
    }
  }

  const named = new Set(read.report.stopped.map((s) => s.projectId));
  for (const s of read.report.stopped) {
    const [live] = [
      ...((await db.execute(sql`
        SELECT id FROM agent_sessions
         WHERE device_id = ${deviceId} AND project_id = ${s.projectId} AND kind = ${MASTER_SESSION_KIND}
           AND status NOT IN (${TERMINAL_SESSION_STATUSES})
         ORDER BY created_at DESC LIMIT 1`)) as Iterable<{ id: string }>),
    ];
    const row = await openMasterFailure({
      projectId: s.projectId,
      deviceId,
      sessionId: live?.id ?? null,
      kind: 'placement_stopped',
      detail: placementDetail(s),
      now,
    });
    // told by the beat that names the bound, not by a later sweep the box can lift it before (ISS-2422)
    await tellAtTheBound(row);
  }
  for (const f of read.report.failing) {
    const firstAt = new Date((f.firstAt ?? f.at) * 1000);
    await openMasterFailure({
      projectId: f.projectId,
      deviceId,
      sessionId: null,
      kind: 'placement_failing',
      detail: placementDetail(f),
      // born told: the outage alert below is the one telling
      told: true,
      now: firstAt,
    });
    await judgeFailingPlacement({
      projectId: f.projectId,
      attempts: f.attempts,
      firstAt,
      detail: placementDetail(f),
      now,
    });
  }
  const namedFailing = new Set(read.report.failing.map((f) => f.projectId));
  for (const [kind, names] of [
    ['placement_stopped', named],
    ['placement_failing', namedFailing],
  ] as const) {
    const standing = [
      ...((await db.execute(sql`
        SELECT id, project_id, detail, detected_at, told_at FROM master_failures
         WHERE device_id = ${deviceId} AND kind = ${kind} AND cleared_at IS NULL`)) as Iterable<{
        id: string;
        project_id: string;
        detail: string;
        detected_at: string | Date;
        told_at: string | Date | null;
      }>),
    ];
    for (const f of standing) {
      if (names.has(f.project_id)) continue;
      if (kind === 'placement_stopped' && !f.told_at) {
        // a bound the box lifts is never dropped untold
        await tellAtTheBound({
          id: f.id,
          projectId: f.project_id,
          deviceId,
          kind,
          detail: f.detail,
          detectedAt: new Date(f.detected_at),
          toldAt: null,
        });
      }
      await clearMasterFailures({ projectId: f.project_id, deviceId, kind });
    }
  }
  return { ack: { masterPlacements: { accepted: true } } };
}
