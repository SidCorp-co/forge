// A master that failed without saying so (ISS-1639, REQ-122 criteria 1, 2, 5, 6): its pane is gone
// while core holds it live, its `forge` server dropped, its login ran out. Each is one row while it
// stands, opened once per (project, box, kind), told to the owner once, cleared when the master
// serves again. After a re-login only the masters whose login failed are woken: a row says which.

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import {
  MASTER_PANE_DEAD_AFTER_SECONDS,
  type MasterFailureKind,
} from '@forge/contracts/master-failure';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { raiseMasterOutage, servingMaster, TERMINAL_SESSION_STATUSES } from './master-outage.js';
import { masterFailurePorts } from './ports.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

export interface MasterFailureRow {
  id: string;
  projectId: string;
  deviceId: string;
  kind: MasterFailureKind;
  detail: string;
  detectedAt: Date;
  toldAt: Date | null;
}

interface RawFailure {
  id: string;
  project_id: string;
  device_id: string;
  kind: MasterFailureKind;
  detail: string;
  detected_at: string | Date;
  told_at: string | Date | null;
}

const failureOf = (r: RawFailure): MasterFailureRow => ({
  id: r.id,
  projectId: r.project_id,
  deviceId: r.device_id,
  kind: r.kind,
  detail: r.detail,
  detectedAt: new Date(r.detected_at),
  toldAt: r.told_at ? new Date(r.told_at) : null,
});

/** The notice's entity: one per failure row, so a second failure of the same kind is a new notice. */
export const failureEntityId = (id: string) => `master-failure:${id}`;

/**
 * Open the failure, or keep the one standing: a second sweep that reads the same failure finds the
 * row and changes only its detail, so there is one row, and one telling, per failure.
 */
export async function openMasterFailure(args: {
  projectId: string;
  deviceId: string;
  sessionId: string | null;
  kind: MasterFailureKind;
  detail: string;
  /** Already told through another door (the runner's auth alarm). */
  told?: boolean;
  now?: Date;
}): Promise<MasterFailureRow> {
  const now = (args.now ?? new Date()).toISOString();
  const [row] = rowsOf<RawFailure>(
    await db.execute(sql`
      INSERT INTO master_failures (project_id, device_id, session_id, kind, detail, detected_at, told_at)
      VALUES (${args.projectId}, ${args.deviceId}, ${args.sessionId}, ${args.kind}, ${args.detail},
              ${now}::timestamptz, ${args.told ? now : null}::timestamptz)
      ON CONFLICT (project_id, device_id, kind) WHERE cleared_at IS NULL
      DO UPDATE SET detail = EXCLUDED.detail, session_id = COALESCE(master_failures.session_id, EXCLUDED.session_id)
      RETURNING id, project_id, device_id, kind, detail, detected_at, told_at`),
  );
  if (!row) throw new Error('openMasterFailure: the upsert returned no row');
  return failureOf(row);
}

/** End the failures of this kind standing for (project, box): the master serves again. */
export async function clearMasterFailures(args: {
  projectId: string;
  deviceId: string;
  kind: MasterFailureKind;
}): Promise<number> {
  const cleared = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE master_failures SET cleared_at = now()
       WHERE project_id = ${args.projectId} AND device_id = ${args.deviceId}
         AND kind = ${args.kind} AND cleared_at IS NULL
      RETURNING id`),
  );
  for (const c of cleared) await masterFailurePorts().untellOwner(failureEntityId(c.id));
  return cleared.length;
}

/** Whether a failure of `kind` stands for (project, box). */
export async function masterFailureStands(args: {
  projectId: string;
  deviceId: string;
  kind: MasterFailureKind;
}): Promise<boolean> {
  const found = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM master_failures
       WHERE project_id = ${args.projectId} AND device_id = ${args.deviceId}
         AND kind = ${args.kind} AND cleared_at IS NULL
       LIMIT 1`),
  );
  return found.length > 0;
}

/** The session a standing failure of `kind` was first read on, or null where none stands (or it names none). */
export async function standingFailureSession(args: {
  projectId: string;
  deviceId: string;
  kind: MasterFailureKind;
}): Promise<{ stands: boolean; sessionId: string | null }> {
  const [found] = rowsOf<{ session_id: string | null }>(
    await db.execute(sql`
      SELECT session_id FROM master_failures
       WHERE project_id = ${args.projectId} AND device_id = ${args.deviceId}
         AND kind = ${args.kind} AND cleared_at IS NULL
       LIMIT 1`),
  );
  return { stands: found !== undefined, sessionId: found?.session_id ?? null };
}

const WORDS: Record<
  MasterFailureKind,
  (who: { project: string; box: string; detail: string }) => {
    title: string;
    summary: string;
    nextStep: string;
  }
> = {
  pane_dead: ({ project, box }) => ({
    title: `The master of ${project} is gone`,
    summary: `${box} holds a master for ${project} that has no running pane, so its work waits and nothing is driving it.`,
    nextStep: `The box places a new one on its next sweep while work waits; if none appears, check that the runner on ${box} is up.`,
  }),
  mcp_disconnected: ({ project, box }) => ({
    title: `The master of ${project} lost its Forge connection`,
    summary: `The master on ${box} can no longer reach Forge from its pane, so its calls fail and it cannot act. A dropped connection does not come back inside the same pane.`,
    nextStep: `Core ended that pane once and its replacement lost the connection too: check Forge's reach from ${box}, then end the pane with \`forge-runner master kill\`.`,
  }),
  login_expired: ({ project, box }) => ({
    title: `The master of ${project} is signed out`,
    summary: `The Claude login on ${box} has run out, so the master of ${project} cannot take a turn.`,
    nextStep: `Sign in to Claude Code on ${box}; only the masters that failed are woken after.`,
  }),
  placement_stopped: ({ project, box, detail }) => ({
    title: `The master of ${project} could not be started`,
    summary: `${box} stopped trying to start the master of ${project} after repeated failed starts, so nothing is driving its work. ${detail}`,
    nextStep: `Read the error named above, fix it on ${box}, then restart the runner daemon there: it tries no further start until it is restarted. \`forge-runner master status\` shows the same record.`,
  }),
  placement_failing: ({ project, box, detail }) => ({
    title: `The master of ${project} cannot be started`,
    summary: `${box} is failing to start the master of ${project}. ${detail}`,
    nextStep: `Read the error named above and fix it on ${box}; the box keeps trying with growing waits.`,
  }),
};

/**
 * Tell the owner of a failure that stands, once: the row's `told_at` is claimed first, so two sweeps
 * racing tell once, and a telling that fails gives the claim back for the next sweep.
 */
export async function tellMasterFailure(failure: MasterFailureRow): Promise<boolean> {
  if (failure.toldAt) return false;
  const stoppedOn = failure.kind === 'placement_stopped' ? failure.deviceId : undefined;
  if (stoppedOn && (await servingMaster(failure.projectId, new Date(), stoppedOn))) return false;
  const [claimed] = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE master_failures SET told_at = GREATEST(now(), detected_at)
       WHERE id = ${failure.id} AND told_at IS NULL AND cleared_at IS NULL
      RETURNING id`),
  );
  if (!claimed) return false;
  try {
    const [who] = rowsOf<{ project: string; box: string | null }>(
      await db.execute(sql`
        SELECT p.name AS project, d.name AS box FROM projects p, devices d
         WHERE p.id = ${failure.projectId} AND d.id = ${failure.deviceId}`),
    );
    const words = WORDS[failure.kind]({
      project: who?.project ?? 'a project',
      box: who?.box ?? 'its box',
      detail: failure.detail,
    });
    if (failure.kind === 'placement_stopped') {
      await raiseMasterOutage({
        projectId: failure.projectId,
        trigger: 'placement_stopped',
        detail: failure.detail,
        entityId: failureEntityId(failure.id),
        words,
        stoppedOn: failure.deviceId,
      });
      return true;
    }
    await masterFailurePorts().tellOwner({
      projectId: failure.projectId,
      entityId: failureEntityId(failure.id),
      reason: `${failure.kind}:${failure.detail}`,
      ...words,
    });
    return true;
  } catch (err) {
    await db.execute(sql`UPDATE master_failures SET told_at = NULL WHERE id = ${failure.id}`);
    throw err;
  }
}

/**
 * Tell the owner of every pane-gone failure that has stood past its grace, and of every server-lost
 * one, once. The grace is the verdict sweep's: a pane absent for the minutes a placement takes is not
 * a failure until it has stood `MASTER_PANE_DEAD_AFTER_SECONDS`.
 */
export async function tellStandingMasterFailures(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - MASTER_PANE_DEAD_AFTER_SECONDS * 1000).toISOString();
  const due = rowsOf<RawFailure>(
    await db.execute(sql`
      SELECT id, project_id, device_id, kind, detail, detected_at, told_at FROM master_failures
       WHERE cleared_at IS NULL AND told_at IS NULL
         AND (kind <> 'pane_dead' OR detected_at <= ${cutoff}::timestamptz)
       ORDER BY detected_at
       LIMIT 200`),
  );
  let told = 0;
  for (const row of due) {
    try {
      if (await tellMasterFailure(failureOf(row))) told += 1;
    } catch (err) {
      logger.error({ err, failureId: row.id }, 'master-failures: telling the owner failed');
    }
  }
  return told;
}

/**
 * A login failure for every master this box holds live, recorded when the box's account refused with
 * `auth`: the rows say which sessions failed, so the wake after a re-login names them and no others.
 * The owner is told by the runner's own auth alarm, so the row is born told.
 */
export async function openLoginFailures(deviceId: string, detail: string): Promise<number> {
  const masters = rowsOf<{ id: string; project_id: string }>(
    await db.execute(sql`
      SELECT id, project_id FROM agent_sessions
       WHERE device_id = ${deviceId} AND kind = ${MASTER_SESSION_KIND}
         AND project_id IS NOT NULL AND status NOT IN (${TERMINAL_SESSION_STATUSES})`),
  );
  for (const m of masters) {
    await openMasterFailure({
      projectId: m.project_id,
      deviceId,
      sessionId: m.id,
      kind: 'login_expired',
      detail,
      told: true,
    });
  }
  return masters.length;
}

/**
 * The login is back on this box: wake the masters whose login failed, and only those. Each failed
 * row is cleared and marked woken; a master that never failed on the login is not touched.
 */
export async function wakeFailedLogins(deviceId: string): Promise<string[]> {
  const failed = rowsOf<{ id: string; project_id: string }>(
    await db.execute(sql`
      UPDATE master_failures SET cleared_at = now(), woken_at = now()
       WHERE device_id = ${deviceId} AND kind = 'login_expired' AND cleared_at IS NULL
      RETURNING id, project_id`),
  );
  const woken: string[] = [];
  for (const f of failed) {
    await masterFailurePorts().untellOwner(failureEntityId(f.id));
    if (woken.includes(f.project_id)) continue;
    try {
      await masterFailurePorts().wakeMasters(f.project_id);
      woken.push(f.project_id);
    } catch (err) {
      logger.error({ err, projectId: f.project_id }, 'master-failures: the re-login wake failed');
    }
  }
  return woken;
}
