/**
 * The landing gate's log, as Forge's own evidence of a landing (REQ-137 BC-5, ISS-1993). A landing is
 * proven by the gate run at the landed commit, and the run's word for how it ended is the last line of
 * its log, `GATE_EXIT=<code>`, written by the shell wrapper that ran it (`gate; echo GATE_EXIT=$?`),
 * not by a tail someone read. `POST /api/issues/:id/gate-log` records the log against the commit it
 * ran at: a log whose last line is no `GATE_EXIT=<code>` is refused `GATE_LOG_NO_EXIT_LINE` and writes
 * nothing. Every merge mark then records what it found (`landingEvidenceOf`, ISS-2415): the exit of
 * the newest log at the landed commit, or at the head of the passing merge check that covers it, and
 * the claimed criteria holding no verdict. The issue shows both to a person and nothing is refused
 * for them; gate `landing_evidence` at `advise` also names what is lacking in the mark's answer.
 */

import { gateSays } from '@forge/contracts/gate-profiles';
import { scrubLogText } from '@forge/observability';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Tx } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { issueGateLogs } from '../db/schema-issue-gate-logs.js';
import { refuser } from '../lib/refusal.js';
import { checkRunSessionOf } from './check-runs.js';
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
async function newestLogAt(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
  head: string,
): Promise<{ exitCode: number } | null> {
  const [row] = rowsOf<{ exit_code: number }>(
    await executor.execute(sql`
      SELECT exit_code FROM issue_gate_logs
       WHERE issue_id = ${issueId} AND head_sha = ${head.toLowerCase()}
       ORDER BY created_at DESC LIMIT 1`),
  );
  return row ? { exitCode: Number(row.exit_code) } : null;
}

/**
 * Of the claimed criteria, the numbers holding no verdict of any kind. A landing claims the live
 * criteria its mark names, or every live criterion where it names none.
 */
async function claimedWithoutVerdict(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
  claimed: readonly number[],
): Promise<number[]> {
  const named = claimed.length > 0 ? sql`AND c.n = ANY(${`{${claimed.join(',')}}`}::int[])` : sql``;
  const rows = rowsOf<{ n: number }>(
    await executor.execute(sql`
      SELECT c.n FROM issue_criteria c
       WHERE c.issue_id = ${issueId} AND c.retired_at IS NULL ${named}
         AND NOT EXISTS (SELECT 1 FROM criterion_verdicts v WHERE v.criterion_id = c.id)
       ORDER BY c.n`),
  );
  return rows.map((r) => Number(r.n));
}

/** What a landing recorded of its evidence (ISS-2415): kept on its mark's trail record, never a refusal. */
export interface LandingEvidence {
  /** The newest gate log found at the landed commit or the covering check's head, a pass first; null where none. */
  gate: { head: string; exitCode: number } | null;
  /** The commits a log was looked for at; empty where the mark names no commit. */
  heads: string[];
  /** The claimed criteria holding no verdict. */
  unjudged: number[];
}

/** What a landing at `commit` holds of the evidence Forge reads: the gate log's exit and the unjudged claims. */
export async function landingEvidenceOf(
  executor: Pick<Tx, 'execute'>,
  args: { issueId: string; commit: string | null; criteria: readonly number[] },
): Promise<LandingEvidence> {
  const unjudged = await claimedWithoutVerdict(executor, args.issueId, args.criteria);
  if (!args.commit) return { gate: null, heads: [], unjudged };
  const heads = [args.commit.toLowerCase()];
  const covering = await checkedLandingOf(args.issueId, args.commit);
  if (covering && covering.head.toLowerCase() !== heads[0]) heads.push(covering.head.toLowerCase());
  const found = await Promise.all(
    heads.map(async (head) => ({ head, log: await newestLogAt(executor, args.issueId, head) })),
  );
  const pick = found.find((f) => f.log?.exitCode === 0) ?? found.find((f) => f.log !== null);
  return {
    gate: pick?.log ? { head: pick.head, exitCode: pick.log.exitCode } : null,
    heads,
    unjudged,
  };
}

/** The sentence naming what `evidence` lacks, or null where it lacks nothing. */
export function landingLacks(evidence: LandingEvidence): string | null {
  const parts = [
    evidence.heads.length === 0
      ? 'the mark names no commit, so no gate log is held to it'
      : evidence.gate === null
        ? `no gate log is recorded at ${evidence.heads.map((h) => h.slice(0, 12)).join(' or ')} (\`POST /api/issues/:id/gate-log\`, ${GATE_LOG_SHAPE})`
        : evidence.gate.exitCode !== 0
          ? `the gate log at ${evidence.gate.head.slice(0, 12)} ends GATE_EXIT=${evidence.gate.exitCode}`
          : null,
    evidence.unjudged.length > 0
      ? `${evidence.unjudged.map((n) => `c${n}`).join(', ')} claimed with no verdict`
      : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join('; ') : null;
}

/**
 * The warning a mark answers with where gate `landing_evidence` advises and the landing lacks
 * something; null otherwise. It refuses nothing: the mark is written either way.
 */
export async function landingWarningOf(
  projectId: string,
  evidence: LandingEvidence,
): Promise<string | null> {
  const lacks = landingLacks(evidence);
  if (!lacks) return null;
  const gate = await issueGateOf(projectId, 'landing_evidence');
  if (gate.mode === 'off') return null;
  return `Recorded on the mark and shown on the issue: ${lacks}. ${gateSays(gate)}`;
}
