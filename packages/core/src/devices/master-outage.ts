// One alert per outage of a project's master (ISS-2259); `raiseMasterOutage` holds the dedupe, one open row per project.

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { masterFailurePorts } from './ports.js';

/** The agent-session statuses that end a session, as an SQL list. */
export const TERMINAL_SESSION_STATUSES = sql.raw(
  terminalAgentSessionStatuses.map((s) => `'${s}'`).join(', '),
);
const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

export const OUTAGE_FAILING_MINUTES = 16;
export const OUTAGE_NO_MASTER_WITH_WORK_MINUTES = 15;
export const OUTAGE_FAILURES_WITH_WORK = 3;
export const OUTAGE_GONE_MINUTES = 60;
/** How long a live master stands at one dialog before nobody is taken to be answering it (ISS-2284). */
export const OUTAGE_PARKED_MINUTES = 5;

export type OutageTrigger =
  | 'placement_failing'
  | 'failures_with_work'
  | 'no_master_with_work'
  | 'master_gone'
  | 'placement_stopped'
  | 'parked_at_dialog';

export function placementTriggerOf(a: {
  attempts: number;
  failingMinutes: number;
  claimable: boolean;
}): OutageTrigger | null {
  if (a.failingMinutes >= OUTAGE_FAILING_MINUTES) return 'placement_failing';
  if (a.claimable && a.attempts >= OUTAGE_FAILURES_WITH_WORK) return 'failures_with_work';
  return null;
}

/** The reason a box closes a master core retired as idle with (runner `master/obey.rs:retire`). */
export const RETIRED_IDLE_DETAIL = 'idle, children done';

export function absenceTriggerOf(a: {
  goneMinutes: number;
  claimable: boolean;
  lastStatus: string;
  lastDetail?: string | null;
  quietlyHeld?: boolean;
}): OutageTrigger | null {
  if (a.claimable && a.goneMinutes >= OUTAGE_NO_MASTER_WITH_WORK_MINUTES)
    return 'no_master_with_work';
  const idle =
    a.lastStatus === 'completed' &&
    !a.claimable &&
    (a.lastDetail === RETIRED_IDLE_DETAIL || a.quietlyHeld === true);
  if (!idle && a.goneMinutes >= OUTAGE_GONE_MINUTES) return 'master_gone';
  return null;
}

export const outageEntityId = (id: string) => `master-outage:${id}`;

const REASON: Record<OutageTrigger, string> = {
  placement_failing: 'its placement has been failing past the minutes a start may take',
  failures_with_work: 'its placement failed three times in a row while work waits',
  no_master_with_work: 'work waits and no master has been live for 15 minutes',
  master_gone: 'it has been off for over an hour',
  placement_stopped: 'the box stopped trying to place it after repeated failed starts',
  parked_at_dialog: 'its pane has stood at a dialog only a person answers, and it does no work',
};

const detailLabel = (trigger: OutageTrigger) =>
  trigger === 'parked_at_dialog' ? 'The dialog' : 'Last placement error';

export interface OutageWords {
  title: string;
  summary: string;
  nextStep: string;
}

function outageWords(project: string, trigger: OutageTrigger, detail: string): OutageWords {
  return {
    title: `The master of ${project} is off`,
    summary: `The master of ${project} is not serving: ${REASON[trigger]}. ${detailLabel(trigger)}: ${detail}`,
    nextStep:
      trigger === 'parked_at_dialog'
        ? `Open the pane on the project's box and answer the dialog named above.`
        : trigger === 'placement_stopped'
          ? `Read the error named above, fix it on the project's box, then restart the runner daemon there: it tries no further start until it is restarted.`
          : `Read the error named above and fix it on the project's box; the master is placed again on the next sweep, and one line follows when it is.`,
  };
}

async function rewordStopped(
  row: { id: string; trigger: string; entity_id: string },
  args: { projectId: string; detail: string; words?: OutageWords },
): Promise<void> {
  const [claimed] = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE master_outages SET trigger = 'placement_stopped'
       WHERE id = ${row.id} AND trigger <> 'placement_stopped' RETURNING id`),
  );
  if (!claimed) return;
  try {
    const words =
      args.words ??
      outageWords(await projectNameOf(args.projectId), 'placement_stopped', args.detail);
    const changed = await masterFailurePorts().rewordOwner({ entityId: row.entity_id, ...words });
    if (changed === 0) {
      logger.warn(
        { projectId: args.projectId, outageId: row.id, entityId: row.entity_id },
        'master-outage: the box stopped retrying, but no open notice of the outage stands to reword',
      );
    }
  } catch (err) {
    await db.execute(sql`UPDATE master_outages SET trigger = ${row.trigger} WHERE id = ${row.id}`);
    throw err;
  }
}

async function projectNameOf(projectId: string): Promise<string> {
  const [p] = rowsOf<{ name: string }>(
    await db.execute(sql`SELECT name FROM projects WHERE id = ${projectId}`),
  );
  return p?.name ?? 'a project';
}

/**
 * A live master session not parked at a dialog: what `recoverMasterOutages` reads as serving. A box
 * that stopped placing the master (`stoppedOn`) says its own session is stale, so only another
 * box's counts (ISS-2422).
 */
export async function servingMaster(
  projectId: string,
  now: Date,
  stoppedOn?: string,
): Promise<boolean> {
  const elsewhere = stoppedOn ? sql`AND s.device_id IS DISTINCT FROM ${stoppedOn}` : sql``;
  const [live] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT s.id FROM agent_sessions s
       WHERE s.project_id = ${projectId} AND s.kind = ${MASTER_SESSION_KIND}
         AND s.status NOT IN (${TERMINAL_SESSION_STATUSES}) ${elsewhere}
         AND (${PARKED(now.toISOString())}) IS NOT TRUE LIMIT 1`),
  );
  return live !== undefined;
}

export async function raiseMasterOutage(args: {
  projectId: string;
  trigger: OutageTrigger;
  detail: string;
  entityId?: string;
  words?: OutageWords;
  now?: Date;
  stoppedOn?: string;
}): Promise<boolean> {
  if (
    args.trigger !== 'parked_at_dialog' &&
    (await servingMaster(args.projectId, args.now ?? new Date(), args.stoppedOn))
  )
    return false;
  const now = (args.now ?? new Date()).toISOString();
  const [row] = rowsOf<{
    id: string;
    trigger: string;
    alerted_at: string | null;
    entity_id: string;
  }>(
    await db.execute(sql`
      INSERT INTO master_outages (project_id, trigger, detail, entity_id, opened_at)
      VALUES (${args.projectId}, ${args.trigger}, ${args.detail}, ${args.entityId ?? ''}, ${now}::timestamptz)
      ON CONFLICT (project_id) WHERE recovered_at IS NULL
      DO UPDATE SET detail = EXCLUDED.detail
      RETURNING id, trigger, alerted_at, entity_id`),
  );
  if (!row) throw new Error('raiseMasterOutage: the upsert returned no row');
  if (row.alerted_at) {
    if (args.trigger === 'placement_stopped' && row.trigger !== 'placement_stopped') {
      await rewordStopped(row, args);
    }
    return false;
  }
  // claim the telling first, so two heartbeats racing tell once; a telling that fails gives it back
  const [claimed] = rowsOf<{ id: string; entity_id: string }>(
    await db.execute(sql`
      UPDATE master_outages
         SET alerted_at = ${now}::timestamptz, trigger = ${args.trigger},
             entity_id = CASE WHEN entity_id = '' THEN ${args.entityId || outageEntityId(row.id)} ELSE entity_id END
       WHERE id = ${row.id} AND alerted_at IS NULL RETURNING id, entity_id`),
  );
  if (!claimed) return false;
  try {
    const project = await projectNameOf(args.projectId);
    const entityId = claimed.entity_id;
    const words = args.words ?? outageWords(project, args.trigger, args.detail);
    const ports = masterFailurePorts();
    await ports.tellOwner({
      projectId: args.projectId,
      entityId,
      reason: `${args.trigger}:${args.detail}`,
      ...words,
    });
    await ports.tellChannel({
      projectId: args.projectId,
      key: `master-outage:${row.id}`,
      lines: [
        `The master of ${project} is off: ${REASON[args.trigger]}.`,
        `${detailLabel(args.trigger)}: ${args.detail}`,
        `Off since ${now}.`,
      ],
      ask: "The project's master is not serving, so its work waits. Tell the person in one line, in their language and your own words, that work is paused and the team is on it; name no error, id, box or tool, and promise no time.",
    });
    return true;
  } catch (err) {
    await db.execute(sql`UPDATE master_outages SET alerted_at = NULL WHERE id = ${row.id}`);
    throw err;
  }
}

async function claimableOf(projectId: string): Promise<boolean> {
  return (await masterFailurePorts().boardOf(projectId)).waiting;
}

export async function judgeFailingPlacement(args: {
  projectId: string;
  attempts: number;
  firstAt: Date;
  detail: string;
  entityId?: string;
  words?: OutageWords;
  now: Date;
}): Promise<boolean> {
  const failingMinutes = (args.now.getTime() - args.firstAt.getTime()) / 60_000;
  const early = placementTriggerOf({ attempts: args.attempts, failingMinutes, claimable: false });
  const trigger =
    early ??
    placementTriggerOf({
      attempts: args.attempts,
      failingMinutes,
      claimable: await claimableOf(args.projectId),
    });
  if (!trigger) return false;
  return raiseMasterOutage({
    projectId: args.projectId,
    trigger,
    detail: args.detail,
    ...(args.entityId ? { entityId: args.entityId } : {}),
    ...(args.words ? { words: args.words } : {}),
    now: args.now,
  });
}

export async function sweepMasterOutages(
  now: Date = new Date(),
): Promise<{ raised: number; recovered: number }> {
  const out = { raised: 0, recovered: 0 };
  const gone = rowsOf<{
    project_id: string;
    last_at: string | Date;
    last_status: string;
    last_detail: string | null;
  }>(
    await db.execute(sql`
      SELECT pr.id::text AS project_id, max(s.updated_at) AS last_at,
             (array_agg(s.status ORDER BY s.updated_at DESC))[1] AS last_status,
             (array_agg(COALESCE(s.failure_detail, s.failure_reason) ORDER BY s.updated_at DESC))[1] AS last_detail
        FROM projects pr
        JOIN agent_sessions s ON s.project_id = pr.id AND s.kind = ${MASTER_SESSION_KIND}
       WHERE pr.archived_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM agent_sessions l WHERE l.project_id = pr.id
                          AND l.kind = ${MASTER_SESSION_KIND} AND l.status NOT IN (${TERMINAL_SESSION_STATUSES}))
         AND NOT EXISTS (SELECT 1 FROM master_stand_downs d WHERE d.project_id = pr.id)
         AND EXISTS (SELECT 1 FROM runners r WHERE r.project_id = pr.id AND r.type = 'claude-code')
       GROUP BY pr.id
      HAVING max(s.updated_at) <= ${new Date(now.getTime() - OUTAGE_NO_MASTER_WITH_WORK_MINUTES * 60_000).toISOString()}::timestamptz`),
  );
  for (const g of gone) {
    try {
      const goneMinutes = (now.getTime() - new Date(g.last_at).getTime()) / 60_000;
      const board = await masterFailurePorts().boardOf(g.project_id);
      const trigger = absenceTriggerOf({
        goneMinutes,
        claimable: board.waiting,
        lastStatus: g.last_status,
        lastDetail: g.last_detail,
        quietlyHeld: board.quietlyHeld,
      });
      if (!trigger) continue;
      const told = await raiseMasterOutage({
        projectId: g.project_id,
        trigger,
        detail: `no placement attempt reached core; the last master ended ${g.last_status}${g.last_detail ? ` (${g.last_detail})` : ''}`,
        now,
      });
      if (told) out.raised += 1;
    } catch (err) {
      logger.error({ err, projectId: g.project_id }, 'master-outage: judging a project failed');
    }
  }
  out.raised += await raiseParkedMasters(now);
  out.recovered = await recoverMasterOutages(now);
  return out;
}

/** A live master session whose pane has stood at one dialog past {@link OUTAGE_PARKED_MINUTES}. */
const PARKED = (before: string) => sql`s.kind = ${MASTER_SESSION_KIND}
  AND s.status NOT IN (${TERMINAL_SESSION_STATUSES})
  AND jsonb_typeof(s.metadata -> 'paneDialog') = 'object'
  AND (s.metadata -> 'paneDialog' ->> 'seenAt')::timestamptz <= ${before}::timestamptz`;

const parkedBefore = (now: Date) =>
  new Date(now.getTime() - OUTAGE_PARKED_MINUTES * 60_000).toISOString();

async function raiseParkedMasters(now: Date): Promise<number> {
  const parked = rowsOf<{ project_id: string; dialog: string; since: string }>(
    await db.execute(sql`
      SELECT DISTINCT ON (s.project_id) s.project_id::text AS project_id,
             s.metadata -> 'paneDialog' ->> 'text' AS dialog,
             s.metadata -> 'paneDialog' ->> 'seenAt' AS since
        FROM agent_sessions s JOIN projects pr ON pr.id = s.project_id
       WHERE pr.archived_at IS NULL AND ${PARKED(parkedBefore(now))}
       ORDER BY s.project_id, s.updated_at DESC`),
  );
  let raised = 0;
  for (const p of parked) {
    try {
      const told = await raiseMasterOutage({
        projectId: p.project_id,
        trigger: 'parked_at_dialog',
        detail: `${p.dialog} (standing since ${p.since})`,
        now,
      });
      if (told) raised += 1;
    } catch (err) {
      logger.error({ err, projectId: p.project_id }, 'master-outage: judging a project failed');
    }
  }
  return raised;
}

export async function recoverMasterOutages(now: Date = new Date()): Promise<number> {
  const healthy = rowsOf<{ id: string; project_id: string; entity_id: string }>(
    await db.execute(sql`
      SELECT o.id, o.project_id::text AS project_id, o.entity_id FROM master_outages o
       WHERE o.recovered_at IS NULL AND o.alerted_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM agent_sessions l WHERE l.project_id = o.project_id
                      AND l.kind = ${MASTER_SESSION_KIND} AND l.status NOT IN (${TERMINAL_SESSION_STATUSES}))
         AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.project_id = o.project_id
                          AND ${PARKED(now.toISOString())})
         AND NOT EXISTS (SELECT 1 FROM master_failures f WHERE f.project_id = o.project_id
                          AND f.cleared_at IS NULL
                          AND f.kind IN ('placement_failing', 'placement_stopped', 'pane_dead'))`),
  );
  let recovered = 0;
  for (const o of healthy) {
    const [claimed] = rowsOf<{ id: string }>(
      await db.execute(sql`
        UPDATE master_outages SET recovered_at = ${now.toISOString()}::timestamptz
         WHERE id = ${o.id} AND recovered_at IS NULL RETURNING id`),
    );
    if (!claimed) continue;
    try {
      const ports = masterFailurePorts();
      await ports.untellOwner(o.entity_id);
      await ports.lapseChannel({ projectId: o.project_id, key: `master-outage:${o.id}` });
      const project = await projectNameOf(o.project_id);
      await ports.tellChannel({
        projectId: o.project_id,
        key: `master-outage-recovered:${o.id}`,
        lines: [`The master of ${project} is placed again and serving.`],
        ask: "The project's master is serving again. Tell the person in one line, in their language and your own words, that work has resumed; name no error, id, box or tool.",
      });
      await db.execute(
        sql`UPDATE master_outages SET recovery_told_at = ${now.toISOString()}::timestamptz WHERE id = ${o.id}`,
      );
      recovered += 1;
    } catch (err) {
      logger.error({ err, outageId: o.id }, 'master-outage: the recovery line failed');
    }
  }
  return recovered;
}
