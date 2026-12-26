// The token meter (ISS-1639, REQ-122 criteria 3 and 7): what each master pass used, per pass, per
// project and per day, and which costly pass did nothing. The box counts a pass's tokens from its
// conversation's own assistant records and sends them with every settle; the pass that closes writes
// its cost beside it (a closed pass is final, `master_pass_guard`). A pass did nothing where it
// dispatched no run, moved no issue and wrote no decision between its start and its end. The owner
// is told one line a day for each project a master spent tokens on.

import {
  MASTER_COSTLY_PASS_TOKENS,
  MASTER_FIXED_LOAD_TOKENS,
  weighTokens,
} from '@forge/contracts/master-failure';
import type { MasterPassTokens } from '@forge/contracts/master-standing';
import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

/** Whether the pass moved an issue or wrote a decision in the project between its start and its end. */
const DID_NOTHING_SQL = (passId: string) => sql`
  SELECT (cardinality(p.dispatched) = 0
          AND cardinality(p.parked) = 0
          AND NOT EXISTS (
            SELECT 1 FROM kernel_transitions kt JOIN issues i ON i.id = kt.entity_id
             WHERE kt.entity = 'issue' AND i.project_id = p.project_id
               AND kt.created_at BETWEEN p.started_at AND p.ended_at)
          AND NOT EXISTS (
            SELECT 1 FROM comments c
             WHERE c.intent = 'decision' AND c.created_at BETWEEN p.started_at AND p.ended_at
               AND (EXISTS (SELECT 1 FROM issues x WHERE x.id = c.issue_id AND x.project_id = p.project_id)
                 OR EXISTS (SELECT 1 FROM requirements x WHERE x.id = c.requirement_id AND x.project_id = p.project_id)
                 OR EXISTS (SELECT 1 FROM project_workflows x WHERE x.id = c.workflow_id AND x.project_id = p.project_id)
                 OR EXISTS (SELECT 1 FROM feedback x WHERE x.id = c.feedback_id AND x.project_id = p.project_id)))
         ) AS did_nothing,
         p.project_id, (p.ended_at AT TIME ZONE 'UTC')::date::text AS day
    FROM master_passes p WHERE p.id = ${passId} AND p.ended_at IS NOT NULL`;

/**
 * Write the cost of a pass that has just closed, in the transaction that closed it. A box that sends
 * no tokens (one older than this meter) leaves no row: a pass is never given a cost nobody counted.
 */
export async function recordPassCost(
  tx: Tx,
  passId: string,
  tokens: MasterPassTokens | undefined,
): Promise<{ costly: boolean; didNothing: boolean } | null> {
  if (!tokens) return null;
  const [read] = rowsOf<{ did_nothing: boolean; project_id: string; day: string }>(
    await tx.execute(DID_NOTHING_SQL(passId)),
  );
  if (!read) return null;
  const weighed = weighTokens(tokens);
  const costly = weighed >= MASTER_COSTLY_PASS_TOKENS && read.did_nothing;
  await tx.execute(sql`
    INSERT INTO master_pass_costs (pass_id, project_id, day, tokens_input, tokens_output,
                                   tokens_cache_read, tokens_cache_creation, weighed, first_call, did_nothing, costly)
    VALUES (${passId}, ${read.project_id}, ${read.day}::date, ${tokens.input}, ${tokens.output},
            ${tokens.cacheRead}, ${tokens.cacheCreation}, ${weighed}, ${tokens.firstCall ?? null}, ${read.did_nothing}, ${costly})
    ON CONFLICT (pass_id) DO NOTHING`);
  return { costly, didNothing: read.did_nothing };
}

/** One project's day: what its master passes used, and how many of them were costly and did nothing. */
export interface TokenDay {
  projectId: string;
  projectName: string;
  day: string;
  passes: number;
  tokens: number;
  wasted: number;
  /** Passes whose first call read in more than the fixed load a master is held to. */
  heavy: number;
}

export async function readTokenDay(projectId: string, day: string) {
  const [r] = rowsOf<{
    passes: number;
    tokens: string | number | null;
    wasted: number;
    heavy: number;
    first_known: number;
    first_total: string | number | null;
    first_max: string | number | null;
  }>(
    await db.execute(sql`
      SELECT count(*)::int AS passes, sum(c.weighed) AS tokens,
             (count(*) FILTER (WHERE c.costly))::int AS wasted,
             (count(*) FILTER (WHERE c.first_call > ${MASTER_FIXED_LOAD_TOKENS}))::int AS heavy,
             count(c.first_call)::int AS first_known, sum(c.first_call) AS first_total,
             max(c.first_call) AS first_max
        FROM master_pass_costs c
       WHERE c.project_id = ${projectId} AND c.day = ${day}::date`),
  );
  const passes = r?.passes ?? 0;
  const num = (v: string | number | null | undefined) => (v == null ? null : Number(v));
  return {
    projectId,
    day,
    passes,
    says: passes === 0 ? `no passes on ${day}` : null,
    tokens: num(r?.tokens) ?? 0,
    wasted: r?.wasted ?? 0,
    firstCall: {
      counted: r?.first_known ?? 0,
      total: num(r?.first_total) ?? 0,
      max: num(r?.first_max),
      heavy: r?.heavy ?? 0,
      overTokens: MASTER_FIXED_LOAD_TOKENS,
    },
  };
}

/** Every project day before `now`'s UTC day that holds a cost and has not been told, oldest first. */
export async function untoldTokenDays(now: Date = new Date()): Promise<TokenDay[]> {
  const today = now.toISOString().slice(0, 10);
  const rows = rowsOf<{
    project_id: string;
    name: string;
    day: string;
    passes: number;
    tokens: string | number;
    wasted: number;
    heavy: number;
  }>(
    await db.execute(sql`
      SELECT c.project_id, pr.name, c.day::text AS day, count(*)::int AS passes,
             sum(c.weighed) AS tokens, (count(*) FILTER (WHERE c.costly))::int AS wasted,
             (count(*) FILTER (WHERE c.first_call > ${MASTER_FIXED_LOAD_TOKENS}))::int AS heavy
        FROM master_pass_costs c
        JOIN projects pr ON pr.id = c.project_id
       WHERE c.day < ${today}::date
         AND NOT EXISTS (SELECT 1 FROM master_token_days d WHERE d.project_id = c.project_id AND d.day = c.day)
       GROUP BY c.project_id, pr.name, c.day
       ORDER BY c.day, pr.name
       LIMIT 200`),
  );
  return rows.map((r) => ({
    projectId: r.project_id,
    projectName: r.name,
    day: r.day,
    passes: r.passes,
    tokens: Number(r.tokens),
    wasted: r.wasted,
    heavy: r.heavy,
  }));
}

export async function projectsPassedBetween(from: Date, until: Date): Promise<string[]> {
  const rows = rowsOf<{ project_id: string }>(
    await db.execute(sql`
      SELECT DISTINCT project_id FROM master_passes
       WHERE started_at >= ${from.toISOString()}::timestamptz AND started_at < ${until.toISOString()}::timestamptz`),
  );
  return rows.map((r) => r.project_id);
}

/** The day is told: never again. */
export async function markTokenDayTold(projectId: string, day: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO master_token_days (project_id, day) VALUES (${projectId}, ${day}::date)
    ON CONFLICT (project_id, day) DO NOTHING`);
}

const compact = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1_000
      ? `${Math.round(n / 1_000)}k`
      : `${n}`;

/** The one line a day: what the master spent, what of it bought nothing, and any pass that opened heavy. */
export function tokenDayLine(d: TokenDay): { title: string; body: string } {
  const spent = `${d.passes} ${d.passes === 1 ? 'pass' : 'passes'}, ${compact(d.tokens)} tokens`;
  const idle =
    d.wasted > 0
      ? `${d.wasted} costly ${d.wasted === 1 ? 'pass' : 'passes'} moved no issue and wrote no decision`
      : 'none was costly and idle';
  const heavy =
    d.heavy > 0
      ? `; ${d.heavy} opened over ${compact(MASTER_FIXED_LOAD_TOKENS)} tokens before any work`
      : '';
  return {
    title: `${d.projectName}: master spent ${compact(d.tokens)} tokens on ${d.day}`,
    body: `${spent}; ${idle}${heavy}.`,
  };
}
