/**
 * What each issue a run carries is given when the run opens (REQ-1 BC-3, REQ-4 BC-12): the
 * requirement revision it was planned on and the one current now, the design revisions and contract
 * versions its requirement's latest baseline pins (`criteria-anchors.ts:pinnedAnchorsOf`), the
 * workflow it builds, and its live criteria with the BC each traces. The run open stores it on the
 * run (`RUN_GIVEN_METADATA_KEY`), and the run read serves it.
 */

import { PERSON_GATE_STEPS } from '@forge/contracts/person-gates';
import type { RunGiven, RunGivenIssue } from '@forge/contracts/run-standing';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { pinnedAnchorsOf } from '../issues/index.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';
import { RefusalError } from '../lib/refusal.js';
import { baselineBehindHead, headNotCurrent } from '../lib/requirement-refusal.js';
import { devicesPorts } from './ports.js';
import { restartsSteps } from './run-take.js';

type Reader = Pick<Tx, 'execute'>;
type Rows = Array<Record<string, unknown>>;

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

export async function givenAtDispatch(
  exec: Reader,
  projectId: string,
  seqs: readonly number[],
): Promise<RunGiven> {
  if (seqs.length === 0) return {};
  const list = sql.join(
    seqs.map((n) => sql`${n}`),
    sql`, `,
  );
  const issues = (await exec.execute(sql`
    SELECT i.id, i.iss_seq, i.planned_revision, r.req_seq, r.current_revision,
           r.project_id AS req_project_id, rp.slug AS req_slug, rp.name AS req_name,
           w.flow AS builds_flow, w.approved_revision AS builds_revision
      FROM issues i
      LEFT JOIN requirements r ON r.id = i.requirement_id
      LEFT JOIN projects rp ON rp.id = r.project_id
      LEFT JOIN workflow_builds wb ON wb.issue_id = i.id
      LEFT JOIN project_workflows w ON w.id = wb.workflow_id
     WHERE i.project_id = ${projectId} AND i.iss_seq IN (${list})
  `)) as unknown as Rows;
  const ids = issues.map((r) => String(r.id));
  if (ids.length === 0) return {};
  const criteria = (await exec.execute(sql`
    SELECT ic.issue_id, ic.n, rc.code
      FROM issue_criteria ic
      LEFT JOIN requirement_criteria rc ON rc.id = ic.requirement_criterion_id
     WHERE ic.retired_at IS NULL AND ic.issue_id IN (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )})
     ORDER BY ic.n
  `)) as unknown as Rows;
  const anchors = await pinnedAnchorsOf(ids);
  const out: RunGiven = {};
  for (const r of issues) {
    const id = String(r.id);
    const pinned = anchors.get(id);
    const given: RunGivenIssue = {
      requirement:
        r.req_seq == null
          ? null
          : {
              key: `REQ-${Number(r.req_seq)}`,
              // a sibling project's requirement is named with its project, so REQ-n is not read as this one's
              project:
                String(r.req_project_id) === projectId
                  ? null
                  : {
                      id: String(r.req_project_id),
                      slug: String(r.req_slug),
                      name: String(r.req_name),
                    },
              plannedRevision: r.planned_revision == null ? null : Number(r.planned_revision),
              currentRevision: r.current_revision == null ? null : Number(r.current_revision),
            },
      // the anchors hold each design under its flow and its id; the flow is what a person reads
      designs: [...(pinned?.designs ?? new Map<string, number>())]
        .filter(([flow]) => !isUuid(flow))
        .map(([flow, revision]) => ({ flow, revision })),
      contracts: [...(pinned?.contracts ?? new Map<string, string>())].map(
        ([contract, version]) => ({
          contract,
          version,
        }),
      ),
      builds:
        r.builds_flow == null
          ? null
          : {
              flow: String(r.builds_flow),
              approvedRevision: r.builds_revision == null ? null : Number(r.builds_revision),
            },
      criteria: criteria
        .filter((c) => String(c.issue_id) === id)
        .map((c) => ({ n: Number(c.n), traces: c.code == null ? null : String(c.code) })),
    };
    out[canonicalIssueKey(Number(r.iss_seq))] = given;
  }
  return out;
}

/**
 * Who may lift a drift refusal, said after it (FB-1931): the permission accepting a revision asks
 * under the project's `approval_revisions` gate, and the door, naming the revision open to accept
 * where there is one.
 */
async function withAccepter(
  refusal: RefusalError,
  projectId: string,
  key: string,
  proposed: number | null,
): Promise<RefusalError> {
  const gates = await devicesPorts().readGateModes(projectId);
  const step = PERSON_GATE_STEPS.revisions;
  const permission = gates.approval_revisions?.mode === 'enforce' ? step.on : step.off;
  const door =
    proposed === null
      ? `no revision of ${key} is proposed, so one is proposed first (POST /api/projects/${projectId}/requirements/${key}/revisions) and then accepted`
      : `revision ${proposed} is accepted at POST /api/projects/${projectId}/requirements/${key}/revisions/${proposed}/accept`;
  const who = `Only a member holding ${permission} lifts this, by ${step.label}: ${door}, and the requirement agreed at it where a baseline pins another; a builder run is declared again after`;
  return new RefusalError(
    refusal.refusals.map((r) => ({ ...r, detail: `${r.detail}. ${who}` })),
    refusal.fallbackCode,
  );
}

/**
 * A box-declared run that takes an issue is refused as a claimed job is (REQ-4 BC-12): when the
 * issue's requirement head is not current, or its latest baseline pins another revision, the run
 * would be given criteria nobody agreed. Refused REQUIREMENT_REVISION_NOT_CURRENT, naming the
 * requirement and who may accept its revision; an issue with no requirement, or one with no
 * baseline yet, is not this guard's. The preflight asks it too, so no row is written (FB-1931).
 */
export async function refuseRequirementDrift(
  exec: Reader,
  projectId: string,
  seqs: readonly number[],
): Promise<void> {
  if (seqs.length === 0) return;
  const rows = (await exec.execute(sql`
    SELECT r.req_seq, r.current_revision, rv.state AS head_state,
           (SELECT b.revision FROM requirement_baselines b WHERE b.requirement_id = r.id
             ORDER BY b.revision DESC, b.seq DESC LIMIT 1) AS baseline_revision,
           (SELECT p.revision FROM requirement_revisions p WHERE p.requirement_id = r.id
               AND p.state = 'proposed' ORDER BY p.revision DESC LIMIT 1) AS proposed_revision
      FROM issues i
      JOIN requirements r ON r.id = i.requirement_id
      LEFT JOIN requirement_revisions rv
        ON rv.requirement_id = r.id AND rv.revision = r.current_revision
     WHERE i.project_id = ${projectId}
       AND i.iss_seq IN (${sql.join(
         seqs.map((n) => sql`${n}`),
         sql`, `,
       )})
     ORDER BY i.iss_seq
  `)) as unknown as Rows;
  for (const r of rows) {
    const row = {
      key: `REQ-${Number(r.req_seq)}`,
      currentRevision: r.current_revision == null ? null : Number(r.current_revision),
      headState: r.head_state == null ? null : String(r.head_state),
    };
    const refusal =
      row.currentRevision === null || row.headState !== 'current'
        ? headNotCurrent(row)
        : r.baseline_revision == null
          ? null
          : baselineBehindHead(row, Number(r.baseline_revision));
    const proposed = r.proposed_revision == null ? null : Number(r.proposed_revision);
    if (refusal) throw await withAccepter(refusal, projectId, row.key, proposed);
  }
}

/**
 * What a run is given as it opens, after refusing a run that builds (not a judge) where the
 * requirement of an issue it takes drifted (REQ-4 BC-12).
 */
export async function givenForRun(
  exec: Reader,
  projectId: string,
  seqs: readonly number[],
  taken: readonly number[],
  role: string | undefined,
): Promise<RunGiven> {
  if (restartsSteps(role)) await refuseRequirementDrift(exec, projectId, taken);
  return givenAtDispatch(exec, projectId, seqs);
}
