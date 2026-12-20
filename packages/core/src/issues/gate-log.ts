/**
 * The landing gate's log, as Forge's own evidence of a landing (REQ-137 BC-5, ISS-1993). A landing is
 * proven by the gate run at the landed commit, and the run's word for how it ended is the last line of
 * its log, `GATE_EXIT=<code>`, written by the shell wrapper that ran it (`gate; echo GATE_EXIT=$?`),
 * not by a tail someone read. `POST /api/issues/:id/gate-log` records the log against the commit it
 * ran at: a log whose last line is no `GATE_EXIT=<code>` is refused `GATE_LOG_NO_EXIT_LINE` and writes
 * nothing. The merge mark then asks (gate `landing_evidence`, enforced where the project declares its
 * merge check) for a log ending `GATE_EXIT=0` at the landed commit, or at the head of the passing
 * merge check that covers it, and for a verdict on every live criterion, each refused by name with
 * what is missing: `MERGE_GATE_LOG_MISSING`, `MERGE_VERDICT_MISSING`.
 */

import { gateSays } from '@forge/contracts/gate-profiles';
import { scrubLogText } from '@forge/observability';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { issueGateLogs } from '../db/schema-issue-gate-logs.js';
import type { RefusalError } from '../lib/refusal.js';
import { refuser } from '../lib/refusal.js';
import { checkRunSessionOf } from './check-runs.js';
import { issueDisplayIds } from './display-ids.js';
import { issueGateOf } from './gates.js';
import { checkedLandingOf } from './merge-check.js';

/** The log is read whole, kept as its last `GATE_LOG_TAIL_MAX` characters. */
export const GATE_LOG_MAX = 4_000_000;
export const GATE_LOG_TAIL_MAX = 4000;

const EXIT_LINE = /^GATE_EXIT=(\d{1,3})$/;

export const gateLogBodySchema = z.strictObject({
  head: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{40}$/i, 'head is the whole git sha the gate ran at: 40 hex characters'),
  log: z.string().min(1).max(GATE_LOG_MAX),
  /** The run making the call, where the box sending it holds no lease on the issue. */
  run: z.string().trim().min(1).max(200).optional(),
});
export const GATE_LOG_SHAPE =
  "{ head: <40-hex sha the gate ran at>, log: <the gate's whole log, last line GATE_EXIT=<code>>, run?: <run id> }";

const refuseLog = refuser<'GATE_LOG_NO_EXIT_LINE' | 'GATE_LOG_RUN_UNKNOWN' | 'GATE_LOG_REFUSED'>(
  'GATE_LOG_REFUSED',
);

/**
 * The exit code a log's last non-empty line names, or null where that line is no `GATE_EXIT=<code>`.
 * Only the last line counts: a `GATE_EXIT=0` earlier in the log, followed by more output, is a gate
 * that was not read to its end.
 */
export function gateExitOf(log: string): number | null {
  const lines = log.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? '').trim();
    if (line === '') continue;
    const m = EXIT_LINE.exec(line);
    return m ? Number(m[1]) : null;
  }
  return null;
}

/** Records a gate log on the issue, or refuses it by name, writing nothing. */
export async function recordGateLog(args: {
  issue: { id: string; projectId: string };
  body: z.infer<typeof gateLogBodySchema>;
  box: string | null;
  actor: { id: string; agency: 'human' | 'agent' | null };
}): Promise<{ id: string; head: string; exitCode: number; runSessionId: string | null }> {
  const { body } = args;
  const exitCode = gateExitOf(body.log);
  if (exitCode === null) {
    throw refuseLog(
      'GATE_LOG_NO_EXIT_LINE',
      "the log's last non-empty line is not `GATE_EXIT=<code>`, so how the gate ended is not in it. Run the gate as `<gate command> > <log> 2>&1; echo GATE_EXIT=$? >> <log>` and send the whole log; a pass read off a tail is not recorded. Nothing was written.",
      '/log',
    );
  }
  const session = await checkRunSessionOf({
    issue: args.issue,
    box: args.box,
    run: body.run,
  });
  if (!session.ok) {
    throw refuseLog(
      'GATE_LOG_RUN_UNKNOWN',
      session.refusals[0]?.detail ?? 'the `run` named is no live run of this box',
      '/run',
    );
  }
  const [row] = await db
    .insert(issueGateLogs)
    .values({
      issueId: args.issue.id,
      headSha: body.head.toLowerCase(),
      exitCode,
      logTail: scrubLogText(body.log.slice(-GATE_LOG_TAIL_MAX)),
      runSessionId: session.session,
      recordedBy: args.actor.id,
      recordedAgency: args.actor.agency,
    })
    .returning({ id: issueGateLogs.id });
  if (!row) throw new Error('issue_gate_logs insert returned no row');
  return { id: row.id, head: body.head.toLowerCase(), exitCode, runSessionId: session.session };
}

/** The newest gate log of the issue at `head`, as `{ exitCode }`, or null where none was recorded. */
async function newestLogAt(issueId: string, head: string): Promise<{ exitCode: number } | null> {
  const [row] = await db
    .select({ exitCode: issueGateLogs.exitCode })
    .from(issueGateLogs)
    .where(and(eq(issueGateLogs.issueId, issueId), eq(issueGateLogs.headSha, head.toLowerCase())))
    .orderBy(desc(issueGateLogs.createdAt))
    .limit(1);
  return row ?? null;
}

/** The numbers of the issue's live criteria that hold no verdict of any kind. */
async function criteriaWithoutVerdict(issueId: string): Promise<number[]> {
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT c.n FROM issue_criteria c
       WHERE c.issue_id = ${issueId} AND c.retired_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM criterion_verdicts v WHERE v.criterion_id = c.id)
       ORDER BY c.n`),
  );
  return rows.map((r) => r.n);
}

/**
 * What a landing at `commit` lacks of the evidence Forge checks, as the refusal naming it, or null
 * where the project's gate `landing_evidence` is not enforced or nothing is lacking. The gate log is
 * asked first: it names the commit, the log found there and its exit code, and the heads it was
 * looked for at.
 */
export async function landingEvidenceRefusal(args: {
  issueId: string;
  projectId: string;
  commit: string | null;
}): Promise<RefusalError | null> {
  const gate = await issueGateOf(args.projectId, 'landing_evidence');
  if (gate.mode !== 'enforce') return null;
  const says = gateSays(gate);
  const refuseMark = refuser<
    'MERGE_GATE_LOG_MISSING' | 'MERGE_VERDICT_MISSING' | 'MERGE_MARK_REFUSED'
  >('MERGE_MARK_REFUSED');
  const ref = (await issueDisplayIds([args.issueId])).get(args.issueId) ?? args.issueId;
  if (!args.commit) {
    return refuseMark(
      'MERGE_GATE_LOG_MISSING',
      `${ref}'s mark names no commit and the issue records none, so no gate log can be held to the landed commit: name \`commit\`, the whole sha it landed at. ${says}`,
      '/commit',
    );
  }
  const heads = [args.commit];
  const covering = await checkedLandingOf(args.issueId, args.commit);
  if (covering && covering.head.toLowerCase() !== args.commit.toLowerCase()) {
    heads.push(covering.head);
  }
  const found = await Promise.all(
    heads.map(async (head) => ({ head, log: await newestLogAt(args.issueId, head) })),
  );
  if (!found.some((f) => f.log?.exitCode === 0)) {
    const failed = found.find((f) => f.log !== null);
    const said = failed?.log
      ? `the newest gate log recorded at ${failed.head.slice(0, 12)} ends GATE_EXIT=${failed.log.exitCode}, not GATE_EXIT=0`
      : `no gate log is recorded at ${heads.map((h) => h.slice(0, 12)).join(' or ')}`;
    return refuseMark(
      'MERGE_GATE_LOG_MISSING',
      `${ref} lands at ${args.commit}, and ${said}: the landing is proven by the gate's own log, last line GATE_EXIT=0, at the landed commit (or at the head of the passing merge check that covers it). Record it with \`POST /api/issues/:id/gate-log\` (${GATE_LOG_SHAPE}). ${says}`,
      '/commit',
    );
  }
  const missing = await criteriaWithoutVerdict(args.issueId);
  if (missing.length > 0) {
    return refuseMark(
      'MERGE_VERDICT_MISSING',
      `${ref} lands with ${missing.length === 1 ? 'a criterion' : 'criteria'} holding no verdict: ${missing.map((n) => `criterion ${n}`).join(', ')}. Each live criterion holds a verdict, by a checker other than the builder, before the landing is marked (\`POST /api/issues/:id/verdicts\`, or a reviewer's \`POST /api/issues/:id/review\`). ${says}`,
      '/criteria',
    );
  }
  return null;
}
