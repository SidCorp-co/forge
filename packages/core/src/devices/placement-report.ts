/**
 * The masters a box stopped placing after its bound (ISS-2234 criterion 5). A box's `claude --bg`
 * start that keeps failing is retried with growing waits and then stopped; the runner
 * (`master/spawn_failed.rs`) names each stopped project on every heartbeat as `masterPlacements`,
 * and core opens a `placement_stopped` master failure for it, which is told to the owner and
 * cleared as a dead pane's is. The list is the box's whole picture: a project it no longer names
 * has been placed, and its failure ends; a beat with no `masterPlacements` changes nothing.
 */

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { runners, terminalAgentSessionStatuses } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { utf16String } from '../lib/utf16-string.js';
import { clearMasterFailures, openMasterFailure } from './master-failures.js';

/** The box's own bounds: `runner-proto/src/master_placement.rs` `WIRE_MAX` and `DETAIL_UNITS`. */
export const PLACEMENT_WIRE_MAX = 50;
export const PLACEMENT_DETAIL_UNITS = 600;

const stoppedSchema = z
  .object({
    projectId: z.uuid(),
    slug: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    attempts: z.number().int().min(1).max(1_000_000),
    errorKind: z.string().trim().min(1).max(80),
    at: z.number().int().min(0),
    detail: utf16String(PLACEMENT_DETAIL_UNITS),
  })
  .strict();

const placementReportSchema = z
  .object({
    stopped: z
      .array(stoppedSchema)
      .max(PLACEMENT_WIRE_MAX)
      .refine((list) => new Set(list.map((s) => s.projectId)).size === list.length, {
        error: 'names a project twice',
      }),
  })
  .strict();

export type PlacementReport = z.infer<typeof placementReportSchema>;

/** Read the report, or say by name where it is wrong. */
export function parsePlacementReport(
  sent: unknown,
): { report: PlacementReport } | { refusal: string } {
  const parsed = placementReportSchema.safeParse(sent);
  if (parsed.success) return { report: parsed.data };
  const first = parsed.error.issues[0];
  const at = first?.path.length ? `masterPlacements.${first.path.join('.')}` : 'masterPlacements';
  return { refusal: `${at}: ${first?.message ?? 'not a placement report core can read'}` };
}

/** What the failure row and the owner's notice say of one stopped placement. */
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

/**
 * Liveness is the heartbeat's kernel job and this report rides along, so a report core cannot read
 * is refused by name in the response and acted on not at all, never a bad request that would take
 * the box offline with it — the rule `heartbeatGate` holds for the gate. A project the box is not
 * bound to is refused the same way: one box cannot open a failure on another's project.
 */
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
  const unbound = read.report.stopped.findIndex((s) => !bound.has(s.projectId));
  if (unbound >= 0) {
    return refused(
      deviceId,
      `masterPlacements.stopped.${unbound}.projectId: this box is not bound to that project`,
    );
  }

  const named = new Set(read.report.stopped.map((s) => s.projectId));
  for (const s of read.report.stopped) {
    const [live] = [
      ...((await db.execute(sql`
        SELECT id FROM agent_sessions
         WHERE device_id = ${deviceId} AND project_id = ${s.projectId} AND kind = ${MASTER_SESSION_KIND}
           AND status NOT IN (${sql.raw(terminalAgentSessionStatuses.map((t) => `'${t}'`).join(', '))})
         ORDER BY created_at DESC LIMIT 1`)) as Iterable<{ id: string }>),
    ];
    await openMasterFailure({
      projectId: s.projectId,
      deviceId,
      sessionId: live?.id ?? null,
      kind: 'placement_stopped',
      detail: placementDetail(s),
      now,
    });
  }
  const standing = [
    ...((await db.execute(sql`
      SELECT project_id FROM master_failures
       WHERE device_id = ${deviceId} AND kind = 'placement_stopped' AND cleared_at IS NULL`)) as Iterable<{
      project_id: string;
    }>),
  ];
  for (const f of standing) {
    if (!named.has(f.project_id)) {
      await clearMasterFailures({
        projectId: f.project_id,
        deviceId,
        kind: 'placement_stopped',
      });
    }
  }
  return { ack: { masterPlacements: { accepted: true } } };
}
