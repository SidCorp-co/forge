/**
 * Which issues a master may open a run session over (ISS-917, ISS-933).
 *
 * A second surface beside `readPool`, answering a different question. The pool
 * says "what job may I claim"; this says "what is sitting here that no run and
 * no job has been opened for". A master reads both and decides.
 *
 * A project admits every takeable status (`@forge/contracts/issue-machine:TAKEABLE_STATUSES`, the set
 * `forge next` ranks), so a reopened issue is admissible exactly where `forge next` lists it. Its
 * entry status is admitted when the policy's intake is `auto`, and only the issues a human released
 * there when it is `manual`; a `reopen` is already a person's word and waits on no release. A project
 * with no policy admits nothing and is named in `refused`, never left out in silence.
 */

import type { GateId, ResolvedGate } from '@forge/contracts/gate-profiles';
import { TAKEABLE_STATUSES } from '@forge/contracts/issue-machine';
import type { PolicyRefusalCode } from '@forge/contracts/project-config';
import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { readAcross } from '../db/read-memo.js';
import { scopeHeldSql } from '../db/schema-issue-designs.js';
import {
  blockedByUnsettledSql,
  contractWaitUnsettledSql,
  dispatchOrderSql,
  issueWorkInFlightSql,
  patternReviewPendingSql,
  reopenHeldOnOthersSql,
} from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { AUTONOMOUS_ENTRY_STATUS } from '../pipeline/index.js';
import { type PoolRelation, relationsFor } from './pool.js';
import { devicesPorts } from './ports.js';

const DEFAULT_ADMISSIBLE_LIMIT = 20;

export type AdmissibleIssue = {
  issueId: string;
  issueKey: string | null;
  projectId: string;
  title: string | null;
  description: string | null;
  priority: string | null;
  category: string | null;
  status: string;
  ageMinutes: number;
  relations: PoolRelation[];
  /** Raw evidence fields (`pipeline/status-assertions.ts`). Facts, not a verdict. */
  mergedAt: string | null;
  branch: string | null;
  /**
   * What the repository says about this issue, as events reported it: every pull request linked to
   * it, open first. Empty where none is held, and empty on a project whose repository Forge is not
   * bound to — the same shape, because a master that has to tell those two apart reads the project's
   * integrations rather than guessing from a null here.
   */
  pullRequests: unknown[];
};

/**
 * Issues a decision of the master holds, as ids. The read lists them apart from its limit: the line is the
 * first `limit` unheld rows, and every held row comes beside it, uncapped, so a hold never takes an open
 * issue off the master's line and never crowds an unheld one out of it (ISS-1893, ISS-1890). The caller
 * attaches the hold to each (`masters/owed-held.ts`).
 */
export type HoldOff = readonly string[];

/** The SQL that is true of an issue `holdOff` names. */
function heldOffSql(holdOff: HoldOff): SQL {
  if (holdOff.length === 0) return sql`false`;
  const ids = sql.join(
    holdOff.map((id) => sql`${id}`),
    sql`, `,
  );
  return sql`i.id::text IN (${ids})`;
}

export type Admission = {
  projectId: string;
  limit: number;
  entryOnRelease: boolean;
  /** The takeable statuses the policy declares a state for; a row at any other is withheld. */
  statuses: readonly string[];
  /** Every gate's mode on the project (REQ-76): a withholding asks only where its gate is enforced. */
  gates: Readonly<Record<GateId, ResolvedGate>>;
};

/** A project this device serves that admits nothing, and the refusal that says why. */
export type AdmissionRefusal = { projectId: string; code: PolicyRefusalCode; message: string };

/**
 * A project's admission under its policy, and a refusal for each takeable status the policy declares
 * no state for: a row there would be refused POLICY_STATE_UNDECLARED at the claim, so it is withheld
 * here and named, never handed out to fail.
 */
export function admissionOf(
  projectId: string,
  held: { document: unknown },
  gates: Readonly<Record<GateId, ResolvedGate>>,
): { admission: Admission; refused: AdmissionRefusal[] } {
  const refused: AdmissionRefusal[] = [];
  const statuses = TAKEABLE_STATUSES.filter((status) => {
    const gap = devicesPorts().policyGapOf(projectId, held, status);
    if (gap) refused.push({ projectId, code: gap.code, message: gap.detail });
    return gap === null;
  });
  return {
    admission: {
      projectId,
      limit: DEFAULT_ADMISSIBLE_LIMIT,
      entryOnRelease: gates.intake.mode === 'enforce',
      statuses,
      gates,
    },
    refused,
  };
}

/**
 * Each project's admission under its policy, and the refusals of the projects that admit nothing, in
 * the order named. Their documents and policies are read once for all of them (`readAcross`), never
 * a statement a project.
 */
async function admissionsOf(
  projectIds: readonly string[],
): Promise<{ admissions: Admission[]; refused: AdmissionRefusal[] }> {
  const read = await readAcross(
    projectIds,
    (id) => id,
    async (projectId) => {
      const held = await devicesPorts().readEffectivePolicy(projectId);
      if (held) {
        const { admission, refused } = admissionOf(
          projectId,
          held,
          await devicesPorts().readGateModes(projectId),
        );
        return { admission: admission.statuses.length > 0 ? admission : null, refused };
      }
      const [refusal] = devicesPorts().policyRefusal('POLICY_UNDECLARED', projectId, null).refusals;
      const undeclared: AdmissionRefusal = {
        projectId,
        code: 'POLICY_UNDECLARED',
        message: refusal?.detail ?? '',
      };
      return { admission: null, refused: [undeclared] };
    },
    'admissions',
  );
  return {
    admissions: read.flatMap((r) => (r.admission ? [r.admission] : [])),
    refused: read.flatMap((r) => r.refused),
  };
}

/**
 * Every project this device is bound to, scoped through `runners` exactly as `readPool` is: the
 * device principal sees
 * its own bindings and nothing its owner's account could otherwise reach.
 */
export async function readAdmissions(args: {
  deviceId: string;
  projectId?: string | undefined;
}): Promise<{ admissions: Admission[]; refused: AdmissionRefusal[] }> {
  const projectFilter = args.projectId ? sql`AND p.id = ${args.projectId}` : sql``;
  const rows = (await db.execute(sql`
    SELECT DISTINCT p.id
    FROM runners r
    JOIN projects p ON p.id = r.project_id
    WHERE r.device_id = ${args.deviceId}
      AND p.archived_at IS NULL
      ${projectFilter}
  `)) as unknown as Array<Record<string, unknown>>;
  return admissionsOf(rows.map((row) => String(row.id)));
}

/**
 * The admissible issues for one device, across every project it serves.
 *
 * `limit` is per project: projects whose admission withholds alike are one statement, each project
 * taking its own `limit` rows in a lateral.
 */
/** The gates {@link admissibleRows} withholds by. */
const ADMISSIBLE_GATES = ['take_blocked', 'contract_wait', 'patterns', 'scope_hold'] as const;

/** `filter` where the project's profile enforces `gate`, nothing where it turns it off. */
const enforced = (a: Admission, gate: GateId, filter: SQL): SQL =>
  a.gates[gate].mode === 'enforce' ? filter : sql``;

export async function readAdmissibleIssues(args: {
  deviceId: string;
  projectId?: string | undefined;
  /** The issues a decision of the master holds: read apart from the limit, every one returned in `held`, uncapped, so none is cut or crowds an unheld row out (ISS-1893, ISS-1890). */
  holdOff?: HoldOff | Promise<HoldOff> | undefined;
}): Promise<{ items: AdmissibleIssue[]; held: AdmissibleIssue[]; refused: AdmissionRefusal[] }> {
  const [{ admissions, refused }, holdOff] = await Promise.all([
    readAdmissions(args),
    args.holdOff,
  ]);
  const [{ items }, held] = await Promise.all([
    admissibleIn(admissions, holdOff),
    holdOff ? admissibleIn(admissions, holdOff, 'held').then((h) => h.items) : [],
  ]);
  return { items, held, refused };
}

/**
 * The same admissible list, in the same order, for projects named rather than reached through a
 * device's bindings (ISS-951: a workspace's Activity reads each project's next work as its master
 * would take it). `limit` caps each project's rows; `totals` counts every admissible issue of each.
 * The caller decides which projects its reader may see: this read asks no permission.
 */
export async function readAdmissibleForProjects(
  projectIds: readonly string[],
  limit: number,
): Promise<{ items: AdmissibleIssue[]; totals: Map<string, number>; refused: AdmissionRefusal[] }> {
  const { admissions, refused } = await admissionsOf(projectIds);
  const { items, totals } = await admissibleIn(admissions.map((a) => ({ ...a, limit })));
  return { items, totals, refused };
}

async function admissibleIn(
  admissions: readonly Admission[],
  holdOff?: HoldOff,
  side: 'line' | 'held' = 'line',
): Promise<{ items: AdmissibleIssue[]; totals: Map<string, number> }> {
  // one statement for each way of withholding, then one read of the change requests for every issue listed
  const alike = new Map<string, Admission[]>();
  for (const a of admissions) {
    const { projectId: _, gates, ...rest } = a;
    const key = JSON.stringify([rest, ADMISSIBLE_GATES.map((g) => gates[g].mode)]);
    alike.set(key, [...(alike.get(key) ?? []), a]);
  }
  const read = (
    await Promise.all([...alike.values()].map((group) => admissibleRows(group, holdOff, side)))
  ).flat();
  const byProject = new Map<string, Array<Record<string, unknown>>>();
  for (const row of read) {
    const id = String(row.project_id);
    byProject.set(id, [...(byProject.get(id) ?? []), row]);
  }
  const totals = new Map<string, number>();
  for (const a of admissions)
    totals.set(a.projectId, Number(byProject.get(a.projectId)?.[0]?.admissible_total ?? 0));
  const rows = admissions.flatMap((a) => byProject.get(a.projectId) ?? []);
  const byIssue =
    rows.length === 0
      ? new Map()
      : await devicesPorts().readPullRequestsForIssues(rows.map((r) => String(r.id)));
  const out: AdmissibleIssue[] = rows.map((row) => ({
    issueId: String(row.id),
    issueKey:
      row.iss_seq == null
        ? null
        : formatIssueRef(row.issue_prefix as string | null, Number(row.iss_seq)),
    projectId: String(row.project_id),
    title: (row.title as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    priority: (row.priority as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    status: String(row.status),
    ageMinutes: Number(row.age_minutes ?? 0),
    relations: (row.relations as PoolRelation[] | null) ?? [],
    mergedAt: row.merged_at == null ? null : new Date(row.merged_at as string).toISOString(),
    branch: (row.branch as string | null) || null,
    pullRequests: byIssue.get(String(row.id)) ?? [],
  }));
  return { items: out, totals };
}

/**
 * The admissible issues of projects that withhold alike, each project's in the order its master takes
 * them, up to the limit, read off the first one's admission.
 */
async function admissibleRows(
  group: readonly Admission[],
  holdOff: HoldOff | undefined,
  side: 'line' | 'held',
): Promise<Array<Record<string, unknown>>> {
  const [a] = group as [Admission, ...Admission[]];
  const project = sql`asked.project_id`;
  // `held`: the admissible rows a decision of the master holds, read beside the limited line (ISS-1893)
  const holdFilter = holdOff
    ? side === 'held'
      ? sql`AND ${heldOffSql(holdOff)}`
      : sql`AND NOT ${heldOffSql(holdOff)}`
    : sql``;
  const takeableList = sql.join(
    a.statuses.map((s) => sql`${s}`),
    sql`, `,
  );
  return (await db.execute(sql`
    SELECT listed.* FROM unnest(${uuidArray(group.map((g) => g.projectId))}) AS asked(project_id)
    CROSS JOIN LATERAL (
    SELECT i.id, i.iss_seq, i.project_id, i.title, i.description, i.priority,
           i.category, i.status, i.merged_at,
           (SELECT w.branch FROM issue_work_state w WHERE w.issue_id = i.id) AS branch,
           EXTRACT(EPOCH FROM (now() - i.created_at)) / 60 AS age_minutes,
           count(*) OVER () AS admissible_total,
           ip.issue_prefix,
           row_number() OVER (ORDER BY ${dispatchOrderSql('i')}) AS rank,
           ${relationsFor(sql.raw('i.id'))}
    FROM issues i
    JOIN projects ip ON ip.id = i.project_id
    WHERE i.project_id = ${project}
      AND i.status IN (${takeableList})
      ${a.entryOnRelease ? sql`AND (i.status <> ${AUTONOMOUS_ENTRY_STATUS} OR i.session_context ? 'runRelease')` : sql``}
      -- each withholding below is a gate the project's profile may turn off (REQ-76): an issue a
      -- door would take is never withheld from the list a master reads
      ${enforced(a, 'take_blocked', sql`AND NOT ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: project })}`)}
      -- an issue that waits on a contract version no approved version settles, or names a new
      -- pattern no reviewer has decided, is withheld; Issues > Stuck names the refusal
      -- (issues/standing.ts:withheldTurn). A design's approval is no part of it (ISS-1546).
      ${enforced(a, 'contract_wait', sql`AND NOT ${contractWaitUnsettledSql(sql`i.id`)}`)}
      ${enforced(a, 'patterns', sql`AND NOT ${patternReviewPendingSql(sql`i.id`)}`)}
      -- a live run holds a module or contract its design names (issues/issue-scope.ts): the
      -- run-session open would refuse it ISSUE_SCOPE_HELD, so no master is handed it
      ${enforced(a, 'scope_hold', sql`AND NOT ${scopeHeldSql(sql`i.id`)}`)}
      -- a reopen a person owes an answer, or whose landed fix round waits on its release alone, is
      -- another's to move: it is no work to take, and no idle stretch names it (ISS-2093 c13)
      AND NOT ${reopenHeldOnOthersSql(sql`i`)}
      -- one predicate for "is this issue being worked", shared with the orphan sweep that
      -- used to carry a verbatim copy of it (ISS-1109). The key is canonicalised and never
      -- the project's own prefix, or a run's issues silently stop being seen (ISS-992).
      AND NOT ${issueWorkInFlightSql({
        issueId: sql`i.id`,
        projectId: sql`i.project_id`,
        issueKey: sql`'ISS-' || i.iss_seq`, // ISS-992:canonical
      })}
    ${holdFilter}
    -- priority first, then oldest (issues/dispatch-order.ts), the order a master takes it top-down
    ORDER BY ${dispatchOrderSql('i')}
    ${side === 'held' ? sql`` : sql`LIMIT ${a.limit}`}
    ) listed
    ORDER BY listed.project_id, listed.rank
  `)) as unknown as Array<Record<string, unknown>>;
}
