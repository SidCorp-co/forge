// ISS-2088: landed work past `APPROVAL_ASK_AFTER_MS` with no approval request open has Forge raise it
// through the path every ask takes, once: the sweep cuts what waits and asks in one act, and a release
// already cut is asked for once its run had `RELEASE_UNSTARTED_DEADLINE_MS` to ask with its own reading.
// What cannot be raised is refused by name, on each waiting issue or in the release's own turn.

import { judgedOnOf } from '@forge/contracts/delivery-policy';
import { RELEASE_ROSTER_LIMIT } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import { markedCommitsOf, waitingIssueIds } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import {
  environmentsOf,
  type ReleasePath,
  readProjectDocument,
  readReleasePath,
  releaseModeOf,
} from '../project-config/index.js';
import { loadCreatedBy } from '../schedules/index.js';
import { evidenceEnvironmentOf } from './approval-evidence.js';
import { requestApproval } from './approvals.js';
import { mergeStepsOf } from './change-request-roster.js';
import { resolveReleaseDeclaration } from './gate.js';
import type { ReleaseHold } from './hold.js';
import { releaseDecidersOf } from './release-deciders.js';
import { holdingAt, readReleaseStanding } from './release-standing.js';
import { servedOnEnvironment } from './serving-reading.js';
import { RELEASE_UNSTARTED_DEADLINE_MS } from './unstarted-recovery.js';
import { atUtcMinute } from './utc-minute.js';

const APPROVAL_ASK_AFTER_MS = 2 * 60 * 60_000;

const WHOLE = /^[0-9a-f]{40}$/;
const READING_MAX = 500;

async function releasesAwaitApproval(projectId: string): Promise<boolean> {
  return releaseModeOf((await readProjectDocument(projectId))?.document) === 'approval';
}

interface StandingReturn {
  version: string | null;
  reason: string;
}

interface ApprovalDue {
  overdue: boolean;
  returned: StandingReturn | null;
}

interface LandedRow {
  waited_since: Date | string;
  returned: StandingReturn | null;
}

export async function approvalDue(projectId: string, now: Date): Promise<ApprovalDue | null> {
  if (!(await releasesAwaitApproval(projectId))) return null;
  const issueIds = await waitingIssueIds(projectId);
  if (issueIds.length === 0) return { overdue: false, returned: null };
  const ids = sql.join(
    issueIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = rowsOf<LandedRow>(
    await db.execute(sql`
      SELECT greatest(i.merged_at, (
               SELECT max(r.finished_at) FROM pipeline_runs r
                WHERE r.project_id = i.project_id AND r.metadata ->> 'source' = 'release-batch'
                  AND r.release_released_at IS NULL AND r.metadata -> 'issueIds' ? i.id::text
             )) AS waited_since,
             (SELECT CASE WHEN a.decision = 'returned' AND a.decided_at >= i.merged_at
                          THEN jsonb_build_object('version', r.release_version, 'reason', a.reason) END
                FROM release_approvals a JOIN pipeline_runs r ON r.id = a.run_id
               WHERE a.project_id = i.project_id AND a.decision IS NOT NULL
                 AND r.metadata -> 'issueIds' ? i.id::text
               ORDER BY a.decided_at DESC, a.id DESC LIMIT 1) AS returned
        FROM issues i
       WHERE i.project_id = ${projectId}::uuid AND i.id IN (${ids}) AND i.merged_at IS NOT NULL`),
  );
  const fresh = rows.filter((r) => r.returned === null);
  if (fresh.length === 0) return { overdue: false, returned: rows[0]?.returned ?? null };
  const cut = now.getTime() - APPROVAL_ASK_AFTER_MS;
  return {
    overdue: fresh.some((r) => new Date(r.waited_since).getTime() <= cut),
    returned: null,
  };
}

const DECIDER_UNNAMED_HOLD: ReleaseHold = {
  code: 'RELEASE_DECIDER_UNNAMED',
  reason:
    'This project requires a person to approve each release, and names nobody who may: no person ' +
    'holds `releases.approve` on it and no room member is declared to decide its releases. Forge ' +
    'raised no approval request, since nobody could answer it. Give a person that permission, or ' +
    'declare who decides, and the next sweep asks them.',
  owes: 'human',
  waitingFor: "a person who may approve this project's releases",
};

export const returnedHold = (r: StandingReturn): ReleaseHold => ({
  code: 'RELEASE_APPROVAL_RETURNED',
  reason:
    `Its approver returned ${r.version ? `release ${r.version}` : 'the release'} that carried it: "${r.reason}". ` +
    'Nothing has landed since, so Forge does not ask the same thing again. Land what answers the ' +
    'reason and Forge asks once more, or cut the release by hand and ask with the answer.',
  owes: 'agent',
  waitingFor: "the answer to the approver's return",
});

const promotionUnnamedHold = (projectId: string): ReleaseHold => ({
  code: 'RELEASE_PROMOTION_REQUEST_UNNAMED',
  reason:
    "This project releases by merging its promotion's change request, and only the project's master " +
    'states which request carries this work, so Forge cannot raise its approval request for it. Cut ' +
    `the release naming that request (POST /api/projects/${projectId}/release-batches with ` +
    '`promotion: { request: <number> }`): the cut asks the approver at once.',
  owes: 'agent',
  waitingFor: 'the master to cut the release naming its promotion request',
});

const unaskable = (why: string): ReleaseHold => ({
  code: 'RELEASE_APPROVAL_UNASKABLE',
  reason:
    `Forge could not raise this work's approval request: ${why}. Nothing was cut. Correct that, or ` +
    'cut the release and ask with the evidence you read.',
  owes: 'agent',
  waitingFor: 'what the approval request rests on to be named',
});

// FB-1444: the hold names the act that clears it and its call, never only "correct that"
const noWholeCommitHold = (projectId: string): ReleaseHold => ({
  code: 'RELEASE_APPROVAL_UNASKABLE',
  reason:
    "Forge could not raise this work's approval request: no landing of it names a whole commit, " +
    'and an approval names the commit it is given for. Nothing was cut. Where the work changed no ' +
    `code, record that no release ships it: \`POST /api/projects/${projectId}/shipped-in-records\` ` +
    'with `issueId`, `version: null` and `evidence` (what you read to say no file changed); a ' +
    'closed issue then leaves every draft. Where it landed code, name its commit: clear the mark ' +
    '(`DELETE /api/issues/:id/merge`) and mark again with `commit`, or on a closed issue ' +
    '`POST /api/issues/:id/merge/correction`.',
  owes: 'agent',
  waitingFor: 'its landing commit, or its record of shipping in no release',
});

interface Evidence {
  environment?: string;
  commit: string;
  reading: string;
}

type EvidenceRead = { ok: true; evidence: Evidence } | { ok: false; hold: ReleaseHold };

function environmentToRead(path: ReleasePath): string | undefined {
  try {
    evidenceEnvironmentOf(path, undefined);
    return undefined;
  } catch (err) {
    if (!isRefusal(err, 'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT')) throw err;
  }
  const before = environmentsOf(path.document)
    .filter((e) => e.declaration.tier !== 'production')
    .map((e) => e.name);
  const judged = judgedOnOf(path.document.delivery);
  return judged !== null && before.includes(judged) ? judged : before[0];
}

async function evidenceToRaise(
  projectId: string,
  issueIds: readonly string[],
  now: Date,
  requestHead: string | null = null,
): Promise<EvidenceRead> {
  const read = await readReleasePath(projectId);
  if (!read.ok) return { ok: false, hold: unaskable(read.reason) };
  const marked = await markedCommitsOf(issueIds);
  const landing =
    [...issueIds]
      .reverse()
      .map((id) => marked.get(id)?.sha)
      .find((sha) => sha !== undefined && WHOLE.test(sha)) ?? null;
  const raised = 'Forge raised this: landed work waited over 2 hours and nobody had asked.';
  const newest = landing ? ` Its newest landing is ${landing.slice(0, 12)}.` : '';
  const environment = environmentToRead(read.path);
  const served =
    environment === undefined
      ? null
      : await servedOnEnvironment(projectId, environment, read.path.document);
  const commit = requestHead ?? (served?.ok ? served.value.toLowerCase() : landing);
  if (commit === null || !WHOLE.test(commit))
    return { ok: false, hold: noWholeCommitHold(projectId) };
  const at = atUtcMinute(now.toISOString());
  const where =
    served === null
      ? ''
      : served.ok
        ? ` \`${environment}\` served ${served.value.slice(0, 12)} at ${at}.`
        : ` What \`${environment}\` serves could not be read at ${at}: ${served.why}.`;
  return {
    ok: true,
    evidence: {
      ...(environment === undefined ? {} : { environment }),
      commit,
      reading: `${raised}${newest}${where}`.slice(0, READING_MAX),
    },
  };
}

export async function readyToAsk(
  projectId: string,
  eligible: readonly string[],
  now: Date,
): Promise<EvidenceRead> {
  if ((await releaseDecidersOf(projectId)).length === 0)
    return { ok: false, hold: DECIDER_UNNAMED_HOLD };
  if ((await resolveReleaseDeclaration(projectId))?.kind === 'promotion')
    return { ok: false, hold: promotionUnnamedHold(projectId) };
  return evidenceToRaise(projectId, eligible.slice(0, RELEASE_ROSTER_LIMIT), now);
}

export async function raiseReleaseApproval(input: {
  projectId: string;
  runId: string;
  userId: string;
  evidence: Evidence;
}): Promise<boolean> {
  const { projectId, runId, userId, evidence } = input;
  try {
    await requestApproval({ projectId, runId, userId, body: { evidence }, askedAs: 'automatic' });
  } catch (err) {
    if (isRefusal(err, 'RELEASE_APPROVAL_PENDING')) return false;
    throw err;
  }
  logger.info(
    { projectId, runId, commit: evidence.commit },
    'release-approval: landed work waited past two hours unasked, so Forge asked for its approval',
  );
  return true;
}

interface UnaskedRun {
  id: string;
  project_id: string;
  metadata: unknown;
  issue_ids: string[];
}

async function unaskedRuns(now: Date): Promise<UnaskedRun[]> {
  const landedBy = sqlTimestamp(new Date(now.getTime() - APPROVAL_ASK_AFTER_MS));
  const startedBy = sqlTimestamp(new Date(now.getTime() - RELEASE_UNSTARTED_DEADLINE_MS));
  return rowsOf<UnaskedRun>(
    await db.execute(sql`
      SELECT r.id, r.project_id, r.metadata,
             (SELECT coalesce(jsonb_agg(i.id ORDER BY i.merged_at, i.id), '[]'::jsonb)
                FROM issues i WHERE i.release_batch_run_id = r.id) AS issue_ids
        FROM pipeline_runs r
       WHERE r.kind = 'system' AND r.status = 'running'
         AND r.metadata ->> 'source' = 'release-batch'
         AND r.release_version IS NOT NULL AND r.release_released_at IS NULL
         AND r.started_at <= ${startedBy}
         AND r.metadata -> 'abort' IS NULL
         AND r.metadata -> 'approvalsWithdrawn' IS NULL
         AND r.metadata -> 'promotion' IS NULL
         AND NOT EXISTS (SELECT 1 FROM release_approvals a WHERE a.run_id = r.id)
         AND EXISTS (SELECT 1 FROM issues i
                      WHERE i.release_batch_run_id = r.id AND i.merged_at <= ${landedBy})
       ORDER BY r.started_at, r.id`),
  );
}

export async function raiseUnaskedApprovals(now: Date): Promise<number> {
  let raised = 0;
  for (const run of await unaskedRuns(now)) {
    const projectId = run.project_id;
    try {
      if (!(await releasesAwaitApproval(projectId))) continue;
      if (holdingAt(readReleaseStanding(run.metadata).hold, now)) continue;
      const [deciders, userId, evidence] = await Promise.all([
        releaseDecidersOf(projectId),
        loadCreatedBy(projectId),
        evidenceToRaise(
          projectId,
          run.issue_ids,
          now,
          mergeStepsOf(run.metadata)?.at(-1)?.headSha ?? null,
        ),
      ]);
      const refused =
        deciders.length === 0 ? DECIDER_UNNAMED_HOLD : evidence.ok ? null : evidence.hold;
      if (refused || !userId || !evidence.ok) {
        logger.warn(
          { projectId, runId: run.id, code: refused?.code ?? 'RELEASE_NO_ACTOR' },
          `release-approval: not raised. ${refused?.reason ?? 'The project has no owner to act for.'}`,
        );
        continue;
      }
      const { evidence: rests } = evidence;
      if (await raiseReleaseApproval({ projectId, runId: run.id, userId, evidence: rests })) {
        raised += 1;
      }
    } catch (err) {
      logger.error({ err, projectId, runId: run.id }, 'release-approval: the ask was not raised');
    }
  }
  return raised;
}
