import { requirementKey } from '@forge/contracts/requirements';
import type { RunWrites } from '@forge/contracts/run-standing';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ID_TOKEN = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/gi;
const MAX_NAMED = 32;

// ISS-2351: an id counts as a verdict id only in a clause that speaks of a verdict, never a sha elsewhere
export function verdictIdsNamed(report: string): string[] {
  const named = new Set<string>();
  for (const clause of report.split(/[.;\n]+/)) {
    if (!/verdict/i.test(clause)) continue;
    for (const id of clause.match(ID_TOKEN) ?? []) named.add(id.toLowerCase());
  }
  return [...named].slice(0, MAX_NAMED);
}

export async function verdictIdsNotHeld(
  projectId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = (await db.execute(sql`
    SELECT n.id FROM unnest(ARRAY[${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )}]::text[]) AS n(id)
     WHERE NOT EXISTS (
       SELECT 1 FROM criterion_verdicts v JOIN issues i ON i.id = v.issue_id
        WHERE i.project_id = ${projectId} AND v.id::text LIKE n.id || '%')
       AND NOT EXISTS (
       SELECT 1 FROM requirement_criterion_verdicts v JOIN requirements r ON r.id = v.requirement_id
        WHERE r.project_id = ${projectId} AND v.id::text LIKE n.id || '%')
  `)) as unknown as Array<{ id: string }>;
  const unheld = new Set(rows.map((r) => r.id));
  return ids.filter((id) => unheld.has(id));
}

interface VerdictRow {
  id: string;
  iss_seq: number;
  n: number;
  verdict: string;
  created_at: Date | string;
  cites: string[] | null;
}

interface RequirementVerdictRow {
  id: string;
  req_seq: number;
  code: string;
  verdict: string;
  created_at: Date | string;
  cites: string[] | null;
}

interface AttachmentRow {
  id: string;
  iss_seq: number;
  name: string;
  created_at: Date | string;
}

const iso = (at: Date | string) => new Date(at).toISOString();

/** Each issue verdict's citations that name no id, as `[issue seq, file name]` keys. */
function namedCitations(rows: readonly VerdictRow[]): Set<string> {
  const named = new Set<string>();
  for (const r of rows) {
    for (const cite of r.cites ?? []) {
      const name = cite.trim();
      if (name.length === 0 || name.match(UUID)) continue;
      named.add(JSON.stringify([Number(r.iss_seq), name]));
    }
  }
  return named;
}

// an attachment carries no run, so one uploaded on the run's issues inside its window counts as its own
export async function readRunWrites(args: {
  projectId: string;
  runId: string;
  issueSeqs: readonly number[];
  from: Date;
  to: Date;
}): Promise<RunWrites> {
  const verdictRows = (await db.execute(sql`
    SELECT v.id, i.iss_seq, c.n, v.verdict, v.created_at,
           array_remove(v.evidence || ARRAY[v.visual_desktop_id::text, v.visual_phone_id::text, v.visual_still_id::text], NULL) AS cites
      FROM criterion_verdicts v
      JOIN issue_criteria c ON c.id = v.criterion_id
      JOIN issues i ON i.id = v.issue_id
      JOIN agent_sessions s ON s.id = v.run_session_id
     WHERE i.project_id = ${args.projectId} AND s.pipeline_run_id = ${args.runId}
     ORDER BY v.created_at, v.id
  `)) as unknown as VerdictRow[];
  const requirementRows = (await db.execute(sql`
    SELECT v.id, r.req_seq, c.code, v.verdict, v.created_at, v.evidence AS cites
      FROM requirement_criterion_verdicts v
      JOIN requirement_criteria c ON c.id = v.requirement_criterion_id
      JOIN requirements r ON r.id = v.requirement_id
      JOIN agent_sessions s ON s.id = v.run_session_id
     WHERE r.project_id = ${args.projectId} AND s.pipeline_run_id = ${args.runId}
  `)) as unknown as RequirementVerdictRow[];
  const citedIds = [
    ...new Set(
      [...verdictRows, ...requirementRows].flatMap((r) =>
        (r.cites ?? []).flatMap((c) => (c.match(UUID) ?? []).map((id) => id.toLowerCase())),
      ),
    ),
  ];
  // a name counts only for a file on the issue its verdict judges (ISS-2284 c96)
  const citedNames = namedCitations(verdictRows);
  const seqs = [...args.issueSeqs];
  const byId =
    citedIds.length > 0
      ? sql`a.id::text IN (${sql.join(
          citedIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql`false`;
  const byName =
    citedNames.size > 0
      ? sql`(i.iss_seq, a.name) IN (${sql.join(
          [...citedNames].map((k) => {
            const [seq, name] = JSON.parse(k) as [number, string];
            return sql`(${seq}::int, ${name}::text)`;
          }),
          sql`, `,
        )})`
      : sql`false`;
  const byCite = sql`(${byId} OR ${byName})`;
  const byWindow =
    seqs.length > 0
      ? sql`(i.iss_seq IN (${sql.join(
          seqs.map((s) => sql`${s}`),
          sql`, `,
        )}) AND a.created_at BETWEEN ${args.from.toISOString()}::timestamptz AND ${args.to.toISOString()}::timestamptz)`
      : sql`false`;
  const attachmentRows = (await db.execute(sql`
    SELECT a.id, i.iss_seq, a.name, a.created_at
      FROM issue_attachments a JOIN issues i ON i.id = a.issue_id
     WHERE i.project_id = ${args.projectId} AND (${byCite} OR ${byWindow})
     ORDER BY a.created_at, a.id
  `)) as unknown as AttachmentRow[];
  const verdicts: RunWrites['verdicts'] = [
    ...verdictRows.map((r) => ({
      id: r.id,
      issue: canonicalIssueKey(Number(r.iss_seq)),
      criterion: Number(r.n),
      verdict: r.verdict,
      at: iso(r.created_at),
    })),
    ...requirementRows.map((r) => ({
      id: r.id,
      requirement: requirementKey(Number(r.req_seq)),
      criterion: r.code,
      verdict: r.verdict,
      at: iso(r.created_at),
    })),
  ];
  return {
    verdicts: verdicts.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
    attachments: attachmentRows.map((r) => ({
      id: r.id,
      issue: canonicalIssueKey(Number(r.iss_seq)),
      name: r.name,
      url: `/api/attachments/${r.id}/download`,
      at: iso(r.created_at),
      cited:
        citedIds.includes(r.id) || citedNames.has(JSON.stringify([Number(r.iss_seq), r.name])),
    })),
  };
}
