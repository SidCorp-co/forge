/**
 * A fail a landing shipped with stays named after a later verdict supersedes it (REQ-45 BC-14).
 * `landing-coverage.ts:place` reads each criterion's newest verdict alone, so a fail at the recorded
 * commit followed by a pass at a later commit the record does not hold read "no pass" and named no
 * failure. The fails below are the criterion's older ones at a whole commit, newest first, that the
 * recorded commit is or holds: such a fail still stands against what shipped.
 */

import { landedCommitOf } from '@forge/contracts/verdict-identity';

export type KeptVerdict = {
  verdict: string;
  identityKind: string | null;
  commitSha: string | null;
  createdAt: string;
};

/** The whole commits of a criterion's fails that are not its newest verdict, newest first, none recorded at or before the issue's last reopen. */
export function olderFailShas(
  history: readonly KeptVerdict[],
  reopenedAt: Date | null,
  judgedOn: string | null,
): string[] {
  const out: string[] = [];
  for (const v of history.slice(1)) {
    if (v.verdict !== 'fail' || v.identityKind !== 'commit' || !v.commitSha) continue;
    if (reopenedAt && new Date(v.createdAt).getTime() <= reopenedAt.getTime()) continue;
    const named = landedCommitOf('commit', v.commitSha, judgedOn);
    if ('sha' in named && !out.includes(named.sha)) out.push(named.sha);
  }
  return out;
}

/** The newest of `shas` the recorded `commit` is or holds (`holds`: the ancestry answer, `true` only where read), or null. */
export function failStandingAt(
  shas: readonly string[],
  commit: string,
  holds: (sha: string) => boolean | undefined,
): string | null {
  return shas.find((sha) => sha === commit || holds(sha) === true) ?? null;
}
