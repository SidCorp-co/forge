// A criterion whose content is met and whose only gap is a timing already past ("write the list on
// the issue before the deploys", sidpeak ISS-208 c10) can never be met after that moment, and filing
// it elsewhere makes work nobody can do (REQ-151). The close names it accepted-missed with a reason
// and the moment its timing passed; it retires on the closing issue holding both, who accepted it and
// when, and every read shows it accepted-missed, never met. A criterion that can still be met is no
// such case: its timing not past, or a content gap (its newest verdict this round is not a `short`),
// is refused with the ways to place it.

import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import type { CriterionWithVerdict } from './criteria/store.js';

/** The `to` that closes a criterion as accepted-missed in `unmet`. */
export const ACCEPTED_MISSED = 'accepted_missed';

/** The fourth way a close places a criterion, as every refusal names it. */
export const ACCEPTED_MISSED_WAY =
  'or, where its content is met and its only gap is a timing already past, accepted-missed (`{"criterion":<n>,"to":"accepted_missed","reason":"<why the miss is accepted>","timingPassedAt":"<ISO time the timing passed>"}`), which reads accepted-missed, never met';

export interface AcceptedMissedInput {
  criterion: number;
  reason?: string | undefined;
  timingPassedAt?: string | undefined;
}

/** Why a criterion cannot close accepted-missed, or null where it can; `thisRound` is `failingThisRound`'s. */
export function acceptedMissedFault(
  c: CriterionWithVerdict,
  entry: AcceptedMissedInput,
  thisRound: readonly CriterionWithVerdict[],
  now: Date,
): string | null {
  const passed = entry.timingPassedAt ? new Date(entry.timingPassedAt) : null;
  if (!passed || Number.isNaN(passed.getTime()))
    return 'accepted-missed names the moment its timing passed in `timingPassedAt` (an ISO time), and none was sent';
  if (passed.getTime() > now.getTime())
    return `its timing passes at ${passed.toISOString()}, still ahead, so it can still be met: accepted-missed takes only a timing already past`;
  const verdict = thisRound.find((f) => f.id === c.id)?.latest?.verdict;
  if (verdict === 'short') return null;
  if (verdict === 'fail')
    return 'its newest verdict is a fail, a gap in its content, which can still be met: accepted-missed takes only a criterion judged `short` whose one gap is the timing';
  return c.latest?.verdict === 'pass'
    ? 'it passes, so nothing is missed: close without naming it'
    : 'no verdict this round judges its content met: judge it `short`, naming the past timing as its one gap, or place it';
}

/** Retires the criterion accepted-missed, holding its reason, who accepted it, when and its passed timing. */
export async function writeAcceptedMissed(
  tx: Pick<Tx, 'execute'>,
  move: { criterionId: string; n: number; reason: string; timingPassedAt: string },
  by: string,
): Promise<string> {
  await tx.execute(sql`
    UPDATE issue_criteria
       SET retired_at = now(), accepted_missed_reason = ${move.reason},
           accepted_missed_by = ${by}::uuid, accepted_missed_at = now(),
           timing_passed_at = ${move.timingPassedAt}::timestamptz
     WHERE id = ${move.criterionId}::uuid`);
  return `criterion ${move.n} accepted-missed, its timing past since ${new Date(move.timingPassedAt).toISOString()}: ${move.reason}`;
}

export interface AcceptedMissedRead {
  n: number;
  reason: string;
  by: string | null;
  byName: string | null;
  at: string;
  timingPassedAt: string;
}

/** Each criterion of the issue a close accepted as missed, by row id. */
export async function acceptedMissedOf(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
): Promise<Map<string, AcceptedMissedRead>> {
  const rows = (await executor.execute(sql`
    SELECT c.id, c.n, c.accepted_missed_reason, c.accepted_missed_by, c.accepted_missed_at,
           c.timing_passed_at, u.display_name AS by_name
      FROM issue_criteria c LEFT JOIN users u ON u.id = c.accepted_missed_by
     WHERE c.issue_id = ${issueId}::uuid AND c.accepted_missed_reason IS NOT NULL`)) as unknown as Array<{
    id: string;
    n: number;
    accepted_missed_reason: string;
    accepted_missed_by: string | null;
    accepted_missed_at: Date | string;
    timing_passed_at: Date | string;
    by_name: string | null;
  }>;
  return new Map(
    rows.map((r) => [
      r.id,
      {
        n: r.n,
        reason: r.accepted_missed_reason,
        by: r.accepted_missed_by,
        byName: r.by_name,
        at: new Date(r.accepted_missed_at).toISOString(),
        timingPassedAt: new Date(r.timing_passed_at).toISOString(),
      },
    ]),
  );
}

/** What a verdict naming an accepted-missed criterion's number is told. */
export function acceptedMissedSaid(a: AcceptedMissedRead): string {
  return `criterion ${a.n} was closed accepted-missed (${a.reason}): it reads accepted-missed, never met or passed`;
}
