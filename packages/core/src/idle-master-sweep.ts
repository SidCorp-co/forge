// A master idle beside work it may take (REQ-130 BC-6, ISS-2042): a project whose master has
// admissible work (open, reopen or approved issues nothing blocks, read by the one list a master is
// dispatched from, `devices/admissible.ts`) and no run in flight for 60 minutes is nudged with the top
// issue named; at 2 hours the binding owner is told. The nudge itself is a line of the master's owed
// work (`masters/owed-idle.ts`), so it moves the digest a verdict weighs and is typed on a board that
// did not change; the wake below only brings that verdict sooner. A run in flight is an open master
// pass or a live run session: a chat is none, for a room's bot holds one open for days.

import { MASTER_SESSION_KIND, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from './db/client.js';
import { terminalAgentSessionStatuses } from './db/schema.js';
import { kindTuple, PIPELINE_SESSION_KINDS } from './db/session-vocabulary.js';
import { logger } from './lib/logger.js';
import { idleTopsOf } from './masters/index.js';
import { emitNotification } from './notifications/index.js';
import { handOwnerNotice, ownerBellOf } from './support/index.js';
import { wakeMastersForProject } from './ws/index.js';

/** Minutes a master may sit idle beside admissible work before it is nudged (BC-6). */
export const IDLE_NUDGE_MINUTES = 60;
/** Minutes after which the binding owner is told (BC-6). */
export const IDLE_OWNER_MINUTES = 120;

export type IdleStage = 'none' | 'nudge' | 'owner';

/** What an idle stretch of `minutes` owes: nothing, a nudge to the master, or the owner told too. */
export const idleStageOf = (minutes: number): IdleStage =>
  minutes >= IDLE_OWNER_MINUTES ? 'owner' : minutes >= IDLE_NUDGE_MINUTES ? 'nudge' : 'none';

const RUN_KINDS = kindTuple([RUN_SESSION_KIND, ...PIPELINE_SESSION_KINDS]);

const TERMINAL = sql.join(
  terminalAgentSessionStatuses.map((v) => sql`${v}`),
  sql`, `,
);

export interface IdleMaster {
  projectId: string;
  /** ISO 8601: when the project last had a run in flight, or its first master began where it never did. A master replaced or a pass that dispatched nothing does not restart it. */
  idleSince: string;
  minutes: number;
}

/** Projects with a live master and no run in flight, with when each last had one; `projectId` reads that one alone. */
export async function idleMasters(
  now: Date = new Date(),
  projectId?: string,
): Promise<IdleMaster[]> {
  const rows = (await db.execute(sql`
    SELECT m.project_id::text AS project_id,
           GREATEST(
             (SELECT min(COALESCE(f.started_at, f.created_at)) FROM agent_sessions f
               WHERE f.project_id = m.project_id AND f.kind = ${MASTER_SESSION_KIND}),
             COALESCE((SELECT max(r.updated_at) FROM agent_sessions r
                        WHERE r.project_id = m.project_id AND r.kind IN ${RUN_KINDS}), 'epoch'::timestamptz)
           ) AS last_at
      FROM (SELECT DISTINCT ON (s.project_id) s.project_id
              FROM agent_sessions s
              JOIN projects pr ON pr.id = s.project_id AND pr.archived_at IS NULL
             WHERE s.kind = ${MASTER_SESSION_KIND} AND s.status NOT IN (${TERMINAL})
               AND ${projectId ? sql`s.project_id = ${projectId}::uuid` : sql`true`}
             ORDER BY s.project_id, s.created_at DESC) m
     WHERE NOT EXISTS (SELECT 1 FROM master_passes p WHERE p.project_id = m.project_id AND p.ended_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM agent_sessions r
                        WHERE r.project_id = m.project_id AND r.kind IN ${RUN_KINDS}
                          AND r.status NOT IN (${TERMINAL}))
  `)) as unknown as Array<{ project_id: string; last_at: Date | string }>;
  return rows.map((r) => {
    const at = new Date(r.last_at);
    return {
      projectId: r.project_id,
      idleSince: at.toISOString(),
      minutes: Math.floor((now.getTime() - at.getTime()) / 60_000),
    };
  });
}

export async function idleStretchOf(
  projectId: string,
  now: Date = new Date(),
): Promise<Pick<IdleMaster, 'idleSince' | 'minutes'> | null> {
  const [idle] = await idleMasters(now, projectId);
  return idle && idleStageOf(idle.minutes) !== 'none'
    ? { idleSince: idle.idleSince, minutes: idle.minutes }
    : null;
}

const wokenAndHeard = new Set<string>();

export function forgetWokenStretches(): void {
  wokenAndHeard.clear();
}

export interface IdleSweepOutcome {
  woken: number;
  ownersTold: number;
}

export async function sweepIdleMasters(now: Date = new Date()): Promise<IdleSweepOutcome> {
  const idle = (await idleMasters(now)).filter((m) => idleStageOf(m.minutes) !== 'none');
  const out: IdleSweepOutcome = { woken: 0, ownersTold: 0 };
  if (idle.length === 0) return out;
  const top = await idleTopsOf(idle.map((m) => m.projectId));
  for (const m of idle) {
    const issue = top.get(m.projectId);
    const stretch = `${m.projectId}:${m.idleSince}`;
    // Nothing takeable forgets the stretch's wake, so a hold that lapses in it wakes once more (FB-1548 c1).
    if (!issue) {
      wokenAndHeard.delete(stretch);
      continue;
    }
    const key = issue.issueKey ?? issue.issueId;
    try {
      if (!wokenAndHeard.has(stretch)) {
        const wake = await wakeMastersForProject({
          projectId: m.projectId,
          issueId: issue.issueId,
          status: issue.status as never,
        });
        if (wake.delivered > 0) {
          wokenAndHeard.add(stretch);
          out.woken += 1;
        }
      }
      if (idleStageOf(m.minutes) !== 'owner') continue;
      const owner = await ownerBellOf(m.projectId);
      if (!owner) continue;
      const line = `${key} ${issue.title ?? ''}: the master has had no run for ${m.minutes} min beside admissible work`;
      await emitNotification({
        userId: owner,
        projectId: m.projectId,
        issueId: issue.issueId,
        type: 'ops_alert',
        severity: 'warning',
        title: `${key} waits on an idle master`,
        body: line,
        dedupeKey: `idle-master:${stretch}`,
      });
      await handOwnerNotice({
        projectId: m.projectId,
        kind: 'idle-master',
        key: `idle-master:${stretch}`,
        lines: [line],
        ask: 'The project master has sat 2 hours with work it may take and no run. Tell the owner in one line, in his language and your own words, which issue waits; do not promise a time.',
      });
      out.ownersTold += 1;
    } catch (err) {
      logger.error({ err, projectId: m.projectId }, 'idle-master-sweep: a project failed');
    }
  }
  return out;
}
