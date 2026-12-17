/**
 * Why an open issue is on no master's line (ISS-1888). `admissible.ts` answers with the rows that pass
 * every gate; a project whose rows all fail read `admissible=0` with nothing said, so its master was
 * retired idle. This read asks the same gates of the takeable rows the list left out and names the
 * first that holds each, and names a project that admits nothing to the box (a policy gap, or the box
 * not bound to it) beside them.
 */

import { TAKEABLE_STATUSES } from '@forge/contracts/issue-machine';
import type {
  MasterAdmissionRefusal,
  MasterWithheldCode,
  MasterWithheldIssue,
} from '@forge/contracts/master-standing';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import {
  dispatchOrderSql,
  holdingBlockerSeqsSql,
  issueWorkInFlightSql,
  withheldAmong,
} from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { AUTONOMOUS_ENTRY_STATUS } from '../pipeline/index.js';
import { type Admission, readAdmissions } from './admissible.js';

/** How many left-out issues are named: the first in the order a master takes them. */
const WITHHELD_READ_LIMIT = 50;

interface LeftOut {
  id: string;
  iss_seq: number;
  issue_prefix: string | null;
  priority: string | null;
  status: (typeof TAKEABLE_STATUSES)[number];
  entry_unreleased: boolean;
  blockers: number[] | null;
  in_flight: boolean;
}

const code = (c: MasterWithheldCode, detail: string) => ({ code: c, detail });

/** The first gate that holds `row`, in the order `admissible.ts:admissibleRows` asks them. */
function reasonOf(
  row: LeftOut,
  admission: Pick<Admission, 'entryOnRelease' | 'limit'> & { takeBlocked: boolean },
  gated: { code: string; detail: string } | undefined,
): { code: MasterWithheldCode; detail: string } {
  if (gated && (gated.code === 'POLICY_UNDECLARED' || gated.code === 'POLICY_STATE_UNDECLARED')) {
    return code(gated.code, gated.detail);
  }
  if (admission.entryOnRelease && row.entry_unreleased) {
    return code(
      'ISSUE_ENTRY_NOT_RELEASED',
      `the project's intake gate is enforced and nobody has released this \`${AUTONOMOUS_ENTRY_STATUS}\` issue (no runRelease on it)`,
    );
  }
  if (admission.takeBlocked && row.blockers && row.blockers.length > 0) {
    const keys = row.blockers.map((n) => formatIssueRef(row.issue_prefix, n)).join(', ');
    return code('ISSUE_BLOCKED', `a live \`blocks\` edge from ${keys} is not settled`);
  }
  if (gated) return code(gated.code as MasterWithheldCode, gated.detail);
  if (row.in_flight) {
    return code(
      'ISSUE_WORK_IN_FLIGHT',
      'a live job, a running pipeline run or a held issue lease names it, so nothing is handed out over it',
    );
  }
  return code(
    'ISSUE_NOT_LISTED',
    `no gate withholds it; the list holds at most ${admission.limit} issues per project and this one is past them`,
  );
}

/**
 * The takeable issues of `projectId` that `listed` leaves out, each with the gate that withholds it,
 * and the refusals of a project that admits nothing on `deviceId`.
 */
export async function readWithheldIssues(args: {
  deviceId: string;
  projectId: string;
  listed: ReadonlySet<string>;
}): Promise<{ withheld: MasterWithheldIssue[]; refused: MasterAdmissionRefusal[] }> {
  const { admissions, refused } = await readAdmissions({
    deviceId: args.deviceId,
    projectId: args.projectId,
  });
  const out: MasterAdmissionRefusal[] = refused.map((r) => ({ code: r.code, message: r.message }));
  const [held] = admissions;
  if (!held && refused.length === 0) {
    out.push({
      code: 'PROJECT_NOT_BOUND_TO_DEVICE',
      message: `project ${args.projectId} has no runner row on device ${args.deviceId} (or is archived), so no issue is read for it there; bind the box with \`forge-runner bind\``,
    });
    return { withheld: [], refused: out };
  }
  // a project whose every takeable status is a policy gap has no admission: each row below is named
  // by that gap first, so the gates this stands in for are never asked of it
  const admission = {
    entryOnRelease: held?.entryOnRelease ?? false,
    limit: held?.limit ?? 0,
    takeBlocked: held?.gates.take_blocked.mode === 'enforce',
  };
  const takeable = sql.join(
    TAKEABLE_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const rows = rowsOf<LeftOut>(
    await db.execute(sql`
      SELECT i.id, i.iss_seq, ip.issue_prefix, i.priority, i.status,
             (i.status = ${AUTONOMOUS_ENTRY_STATUS} AND NOT COALESCE(i.session_context ? 'runRelease', false)) AS entry_unreleased,
             ${holdingBlockerSeqsSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })} AS blockers,
             ${issueWorkInFlightSql({
               issueId: sql`i.id`,
               projectId: sql`i.project_id`,
               issueKey: sql`'ISS-' || i.iss_seq`, // ISS-992:canonical
             })} AS in_flight
        FROM issues i JOIN projects ip ON ip.id = i.project_id
       WHERE i.project_id = ${args.projectId} AND i.status IN (${takeable})
       ORDER BY ${dispatchOrderSql('i')}
    `),
  ).filter((r) => !args.listed.has(r.id));
  const left = rows.slice(0, WITHHELD_READ_LIMIT);
  const gated = await withheldAmong(
    args.projectId,
    left.map((r) => ({ id: r.id, status: r.status })),
  );
  return {
    withheld: left.map((r) => ({
      issueKey: formatIssueRef(r.issue_prefix, Number(r.iss_seq)),
      priority: r.priority,
      status: r.status,
      ...reasonOf(r, admission, gated.get(r.id)),
    })),
    refused: out,
  };
}
