/**
 * The records the workflow health read model reads for the designs it derives (workflow-step-health
 * `in-*`), each turned into the facts `health-rules.ts:deriveHealth` decides on. Every input is read
 * once for all the designs asked about and handed back by workflow id, so a project's health costs
 * the same number of queries at thirty designs as at one. Stored rows that no longer parse are
 * refused by name, never guessed at.
 */

import { requirementKey } from '@forge/contracts/requirements';
import { VERDICT_VALUES } from '@forge/contracts/verdict-identity';
import {
  designChangePayloadSchema,
  nodeDecisionSchema,
  type ObservationSource,
} from '@forge/contracts/workflow-health';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId } from '../db/read-memo.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';
import { peopleOf } from '../lib/people.js';
import { type HealthViewer, latestRunsOf } from './health-ports.js';
import type { HealthFacts, PlannedTarget } from './health-rules.js';
import { observationDocumentSchema } from './observation-schema.js';

export const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];
export const date = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));
const ids = (list: readonly string[]) =>
  sql.join(
    list.map((v) => sql`${v}`),
    sql`, `,
  );

function traceOf(r: {
  step_id: string | null;
  edge_from: string | null;
  edge_to: string | null;
  edge_label: string | null;
}): PlannedTarget | null {
  if (r.step_id) return { kind: 'step', step: r.step_id };
  if (r.edge_from && r.edge_to) {
    return { kind: 'edge', from: r.edge_from, to: r.edge_to, label: r.edge_label };
  }
  return null;
}

const present = <T>(x: T | null): x is T => x !== null;

/** Each row under its workflow, in the order read; every workflow asked about holds a list. */
function byWorkflow<R extends { workflow_id: string }, T>(
  workflowIds: readonly string[],
  rows: readonly R[],
  toFact: (row: R) => T,
): Map<string, T[]> {
  const out = new Map<string, T[]>(workflowIds.map((id) => [id, []]));
  for (const r of rows) out.get(r.workflow_id)?.push(toFact(r));
  return out;
}

export async function criteriaOf(
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['criteria']>> {
  if (workflowIds.length === 0) return new Map();
  const rows = rowsOf<{
    workflow_id: string;
    req_seq: number;
    code: string;
    since_revision: number;
    accepted_at: string | null;
    step_id: string | null;
    edge_from: string | null;
    edge_to: string | null;
    edge_label: string | null;
    proof: string | null;
  }>(
    // each traced criterion's proof is its newest verdict, read once a criterion however many steps
    // trace it, through `issue_criteria_requirement_criterion_idx` (ISS-2304 r11)
    await db.execute(sql`
      WITH traced AS MATERIALIZED (
        SELECT s.workflow_id, r.req_seq, s.code, c.id AS criterion_id, c.since_revision,
               rr.decided_at AS accepted_at, s.step_id, s.edge_from, s.edge_to, s.edge_label
          FROM requirement_criterion_steps s
          JOIN requirement_workflows l ON l.requirement_id = s.requirement_id AND l.workflow_id = s.workflow_id
          JOIN requirements r ON r.id = s.requirement_id
          JOIN requirement_criteria c ON c.requirement_id = s.requirement_id AND c.code = s.code
               AND c.retired_revision IS NULL
          LEFT JOIN requirement_revisions rr ON rr.requirement_id = c.requirement_id
               AND rr.revision = c.since_revision
         WHERE s.workflow_id IN (${ids(workflowIds)})),
      proofs AS (
        SELECT t.criterion_id, p.verdict
          FROM (SELECT DISTINCT criterion_id FROM traced) t
          CROSS JOIN LATERAL (
            SELECT v.verdict FROM issue_criteria ic
              JOIN criterion_verdicts v ON v.criterion_id = ic.id
             WHERE ic.requirement_criterion_id = t.criterion_id AND ic.retired_at IS NULL
             ORDER BY v.created_at DESC LIMIT 1) p)
      SELECT t.workflow_id, t.req_seq, t.code, t.since_revision, t.accepted_at,
             t.step_id, t.edge_from, t.edge_to, t.edge_label, proofs.verdict AS proof
        FROM traced t LEFT JOIN proofs ON proofs.criterion_id = t.criterion_id
       ORDER BY t.workflow_id, t.req_seq, t.code`),
  );
  const byCode = new Map<string, Map<string, HealthFacts['criteria'][number]>>(
    workflowIds.map((id) => [id, new Map()]),
  );
  for (const r of rows) {
    const own = byCode.get(r.workflow_id);
    if (!own) continue;
    const key = `${r.req_seq}:${r.code}`;
    const entry = own.get(key) ?? {
      requirementKey: requirementKey(Number(r.req_seq)),
      code: r.code,
      sinceRevision: Number(r.since_revision),
      sinceAcceptedAt: date(r.accepted_at),
      targets: [],
      proof: VERDICT_VALUES.find((v) => v === r.proof) ?? null,
    };
    const t = traceOf(r);
    if (t) entry.targets.push(t);
    own.set(key, entry);
  }
  return new Map([...byCode].map(([id, own]) => [id, [...own.values()]]));
}

export async function contractPinsOf(
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['contractPins']>> {
  if (workflowIds.length === 0) return new Map();
  const rows = rowsOf<{
    workflow_id: string;
    provider: string;
    contract_slug: string;
    contract_version: string;
    breaking_version: string | null;
    breaking_at: string | null;
  }>(
    await db.execute(sql`
      WITH latest AS (
        SELECT DISTINCT ON (l.workflow_id, b.requirement_id) l.workflow_id, b.requirement_id,
               b.revision, b.seq
          FROM requirement_baselines b
          JOIN requirement_workflows l ON l.requirement_id = b.requirement_id
               AND l.workflow_id IN (${ids(workflowIds)})
         ORDER BY l.workflow_id, b.requirement_id, b.revision DESC, b.seq DESC)
      SELECT latest.workflow_id, pr.slug AS provider, p.contract_slug, p.contract_version,
             nb.version AS breaking_version, nb.recorded_at AS breaking_at
        FROM requirement_baseline_pins p
        JOIN latest ON latest.requirement_id = p.requirement_id AND latest.revision = p.revision
             AND latest.seq = p.baseline_seq
        JOIN projects pr ON pr.id = p.provider_project_id
        JOIN contract_versions pv ON pv.provider_project_id = p.provider_project_id
             AND pv.contract_slug = p.contract_slug AND pv.version = p.contract_version
        LEFT JOIN LATERAL (
          SELECT v.version, v.recorded_at FROM contract_versions v
           WHERE v.provider_project_id = p.provider_project_id AND v.contract_slug = p.contract_slug
             AND v.classification = 'breaking' AND v.recorded_at > pv.recorded_at
           ORDER BY v.recorded_at DESC LIMIT 1) nb ON true
       WHERE p.contract_slug IS NOT NULL`),
  );
  return byWorkflow(workflowIds, rows, (r) => ({
    provider: r.provider,
    slug: r.contract_slug,
    pinnedVersion: r.contract_version,
    newestBreaking:
      r.breaking_version && r.breaking_at
        ? { version: r.breaking_version, recordedAt: new Date(r.breaking_at) }
        : null,
  }));
}

export async function suggestionsOf(
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['suggestions']>> {
  if (workflowIds.length === 0) return new Map();
  const rows = rowsOf<{
    workflow_id: string;
    id: string;
    status: string;
    payload: unknown;
    created_at: string;
    decided_at: string | null;
  }>(
    await db.execute(sql`
      SELECT workflow_id, id, status, payload, created_at, decided_at FROM suggestions
       WHERE workflow_id IN (${ids(workflowIds)}) AND kind = 'design_change'
         AND status IN ('proposed', 'accepted')
       ORDER BY created_at`),
  );
  const out = byWorkflow(workflowIds, rows, suggestionOf);
  return new Map([...out].map(([id, list]) => [id, list.filter(present)]));
}

function suggestionOf(r: {
  id: string;
  status: string;
  payload: unknown;
  created_at: string;
  decided_at: string | null;
}): HealthFacts['suggestions'][number] | null {
  if (r.payload === null) return null;
  const parsed = designChangePayloadSchema.safeParse(r.payload);
  if (!parsed.success) {
    throw new Error(
      `suggestion ${r.id} holds a design_change payload that no longer parses (${parsed.error.issues[0]?.message ?? 'unknown'}); the stored row is repaired, never guessed at.`,
    );
  }
  const p = parsed.data;
  const targets: PlannedTarget[] = [
    ...(p.steps ?? []).map((step) => ({ kind: 'step' as const, step })),
    ...(p.edges ?? []).map((e) => ({
      kind: 'edge' as const,
      from: e.from,
      to: e.to,
      label: e.label ?? null,
    })),
  ];
  return {
    id: r.id,
    status: r.status,
    change: p.change,
    targets,
    reason: p.reason,
    createdAt: new Date(r.created_at),
    decidedAt: date(r.decided_at),
  };
}

/** One workflow's builds with the traces and latest verdicts of their issues, as read. */
interface BuildRows {
  builds: BuildRow[];
  traces: TraceRow[];
  verdicts: VerdictRow[];
}
type BuildRow = {
  workflow_id: string;
  issue_id: string;
  iss_seq: number;
  status: string;
  reopen_count: number;
  updated_at: string;
  merged_at: string | null;
  linked_at: string;
  step_ids: string[] | null;
  observed_step_ids: string[] | null;
  release_version: string | null;
  release_released_at: string | null;
};
type TraceRow = {
  issue_id: string;
  workflow_id: string;
  step_id: string | null;
  edge_from: string | null;
  edge_to: string | null;
  edge_label: string | null;
};
type VerdictRow = {
  issue_id: string;
  n: number;
  verdict: string;
  reason: string | null;
  design_workflow_id: string | null;
  design_revision: number | null;
  created_at: string;
};

/**
 * The builds of `workflowIds` with their issues' traces and verdicts, by workflow: three statements
 * for every design asked before a read's quiet point, of every project (`db/read-memo.ts:
 * memoizedPerId`), where each project's health read its own (ISS-1070 r8).
 */
function buildRowsOf(workflowIds: readonly string[]): Promise<Map<string, BuildRows>> {
  return memoizedPerId('workflowHealth:builds', workflowIds, async (some) => {
    const builds = rowsOf<BuildRow>(
      await db.execute(sql`
        SELECT b.workflow_id, i.id AS issue_id, i.iss_seq, i.status, i.reopen_count, i.updated_at,
               i.merged_at, b.linked_at, b.step_ids, b.observed_step_ids, r.release_version,
               r.release_released_at
          FROM workflow_builds b JOIN issues i ON i.id = b.issue_id
          LEFT JOIN pipeline_runs r ON r.id = i.release_batch_run_id AND r.release_version IS NOT NULL
         WHERE b.workflow_id IN (${ids(some)}) AND i.archived_at IS NULL`),
    );
    const issueIds = [...new Set(builds.map((b) => b.issue_id))];
    const [traces, verdicts] =
      issueIds.length === 0
        ? [[], []]
        : await Promise.all([
            db
              .execute(sql`
                SELECT ic.issue_id, s.workflow_id, s.step_id, s.edge_from, s.edge_to, s.edge_label
                  FROM issue_criteria ic
                  JOIN requirement_criteria c ON c.id = ic.requirement_criterion_id
                  JOIN requirement_criterion_steps s ON s.requirement_id = c.requirement_id AND s.code = c.code
                       AND s.workflow_id IN (${ids(some)})
                 WHERE ic.issue_id::text IN (${ids(issueIds)}) AND ic.retired_at IS NULL`)
              .then((r) => rowsOf<TraceRow>(r)),
            db
              .execute(sql`
                SELECT DISTINCT ON (v.criterion_id) ic.issue_id, ic.n, v.verdict, v.reason,
                       v.design_workflow_id, v.design_revision, v.created_at
                  FROM issue_criteria ic JOIN criterion_verdicts v ON v.criterion_id = ic.id
                 WHERE ic.issue_id::text IN (${ids(issueIds)}) AND ic.retired_at IS NULL
                 ORDER BY v.criterion_id, v.created_at DESC`)
              .then((r) => rowsOf<VerdictRow>(r)),
          ]);
    return new Map(
      some.map((id) => {
        const own = builds.filter((b) => b.workflow_id === id);
        const issues = new Set(own.map((b) => b.issue_id));
        return [
          id,
          {
            builds: own,
            traces: traces.filter((t) => t.workflow_id === id && issues.has(t.issue_id)),
            verdicts: verdicts.filter((v) => issues.has(v.issue_id)),
          },
        ];
      }),
    );
  });
}

export async function buildsOf(
  viewer: HealthViewer,
  projectId: string,
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['builds']>> {
  if (workflowIds.length === 0) return new Map();
  const held = await buildRowsOf(workflowIds);
  const all = workflowIds.map((id) => held.get(id) ?? { builds: [], traces: [], verdicts: [] });
  const builds = all.flatMap((w) => w.builds);
  if (builds.length === 0) return new Map(workflowIds.map((id) => [id, []]));
  const issueIds = [...new Set(builds.map((b) => b.issue_id))];
  const runs = await latestRunsOf(viewer, projectId, issueIds);
  const traceRows = all.flatMap((w) => w.traces);
  const verdictRows = [
    ...new Map(
      all.flatMap((w) => w.verdicts).map((v) => [`${v.issue_id}:${v.n}:${v.created_at}`, v]),
    ).values(),
  ];
  const runOf = new Map(runs.map((r) => [r.issueId, r.run]));
  return byWorkflow(workflowIds, builds, (b) => {
    const traced = traceRows
      .filter((t) => t.issue_id === b.issue_id && t.workflow_id === b.workflow_id)
      .map(traceOf)
      .filter(present);
    const named = (b.step_ids ?? []).map((step): PlannedTarget => ({ kind: 'step', step }));
    const seen = new Set<string>();
    const targets = [...traced, ...named].filter((t) => {
      const k = t.kind === 'step' ? t.step : `${t.from}>${t.to}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const mine = verdictRows.filter((v) => v.issue_id === b.issue_id);
    const run = runOf.get(b.issue_id);
    const closed = b.status === 'closed';
    return {
      issueKey: canonicalIssueKey(Number(b.iss_seq)),
      status: b.status,
      reopenCount: Number(b.reopen_count),
      updatedAt: new Date(b.updated_at),
      linkedAt: new Date(b.linked_at),
      closedAt: closed ? new Date(b.merged_at ?? b.updated_at) : null,
      targets,
      observedSteps: b.observed_step_ids ?? [],
      release: b.release_version
        ? { version: b.release_version, releasedAt: date(b.release_released_at) }
        : null,
      failing: mine
        .filter((v) => v.verdict === 'fail')
        .map((v) => ({ n: Number(v.n), reason: v.reason, at: new Date(v.created_at) })),
      judgedAgainst: mine
        .filter((v) => v.design_workflow_id === b.workflow_id && v.design_revision !== null)
        .map((v) => ({ revision: Number(v.design_revision), at: new Date(v.created_at) })),
      run: run
        ? {
            id: run.id,
            state: run.state,
            since: run.since,
            rule: run.rule,
            says: { rule: run.says.rule },
          }
        : null,
    };
  });
}

export async function observationOf(
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['observation']>> {
  const out = new Map<string, HealthFacts['observation']>(workflowIds.map((id) => [id, null]));
  if (workflowIds.length === 0) return out;
  const rows = rowsOf<{
    workflow_id: string;
    id: string;
    at_sha: string;
    revision: number;
    created_at: string;
    written_by: string;
    written_by_agency: 'human' | 'agent';
    source: ObservationSource;
    document: unknown;
  }>(
    // an observer's reading of the code is preferred over any migrated copy of the design's text
    await db.execute(sql`
      SELECT DISTINCT ON (workflow_id) workflow_id, id, at_sha, revision, created_at, written_by,
             written_by_agency, source, document
        FROM project_workflow_observations WHERE workflow_id IN (${ids(workflowIds)})
       ORDER BY workflow_id, (source = 'observer') DESC, created_at DESC`),
  );
  for (const row of rows) {
    const parsed = observationDocumentSchema.safeParse(row.document);
    if (!parsed.success) {
      throw new Error(
        `observation ${row.id} no longer parses as an observation document (${parsed.error.issues[0]?.message ?? 'unknown'}); the stored row is repaired, never guessed at.`,
      );
    }
    out.set(row.workflow_id, {
      id: row.id,
      atSha: row.at_sha,
      revision: Number(row.revision),
      createdAt: new Date(row.created_at),
      writtenBy: row.written_by,
      writtenByAgency: row.written_by_agency,
      source: row.source,
      document: parsed.data,
    });
  }
  return out;
}

export async function decisionsOf(
  workflowIds: readonly string[],
): Promise<Map<string, HealthFacts['decisions']>> {
  if (workflowIds.length === 0) return new Map();
  const rows = rowsOf<{
    workflow_id: string;
    id: string;
    decision: { reason?: string; node?: unknown };
    author_id: string | null;
    created_at: string;
  }>(
    await db.execute(sql`
      SELECT workflow_id, id, decision, author_id, created_at FROM comments
       WHERE workflow_id IN (${ids(workflowIds)}) AND intent = 'decision' AND decision ? 'node'
       ORDER BY created_at DESC, id DESC`),
  );
  const names = await peopleOf(rows.map((r) => r.author_id));
  return byWorkflow(workflowIds, rows, (r) => {
    const node = nodeDecisionSchema.safeParse(r.decision.node);
    if (!node.success) {
      throw new Error(
        `decision comment ${r.id} holds a node that no longer parses (${node.error.issues[0]?.message ?? 'unknown'}); the stored row is repaired, never guessed at.`,
      );
    }
    return {
      commentId: r.id,
      node: node.data,
      reason: r.decision.reason ?? '',
      by: r.author_id,
      byName: r.author_id ? (names.get(r.author_id)?.name ?? null) : null,
      at: new Date(r.created_at),
    };
  });
}

export interface DesignRow {
  revision: number;
  document: unknown;
  decision: string | null;
  decided_at: string | null;
  proposed_at: string;
}

export async function designRowsOf(
  workflowIds: readonly string[],
): Promise<Map<string, DesignRow[]>> {
  if (workflowIds.length === 0) return new Map();
  const rows = rowsOf<DesignRow & { workflow_id: string }>(
    await db.execute(sql`
      SELECT workflow_id, revision, document, decision, decided_at, proposed_at
        FROM project_workflow_designs
       WHERE workflow_id IN (${ids(workflowIds)}) ORDER BY workflow_id, revision`),
  );
  return byWorkflow(workflowIds, rows, (r) => ({
    revision: r.revision,
    document: r.document,
    decision: r.decision,
    decided_at: r.decided_at,
    proposed_at: r.proposed_at,
  }));
}
