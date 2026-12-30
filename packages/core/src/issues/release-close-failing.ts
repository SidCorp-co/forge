// A release closes what it claimed (`close-in-scope.ts:inScopeGuard`), answering its own criteria
// hold, and that answer is false where a live criterion's newest verdict is a fail (ISS-1397, FB-806:
// adminhub-api 0.31.0 closed ISS-256 over criterion 3's fail). Such an issue is not closed by the
// release: it stays at `awaiting_release`, the release names it among those it could not close, and
// the refusal says the way on. An open criterion, with no verdict yet, is the normal state at a
// release (judged after it ships, REQ-45 BC-2) and closes as before where a landing claims it; one no
// landing claims was never built, and holds the issue the same way (`release-close-unbuilt.ts`,
// ISS-2383). A fail recorded at or before the
// issue's latest reopen judged the build that reopen rejected (`release-evidence.ts:voidedUpTo`), so it
// holds nothing back from the release that ships the fix.

import type { Tx } from '../db/client.js';
import { type CriterionWithVerdict, listCriteria } from './criteria/store.js';
import { unjudgedAtRelease } from './release-close-unbuilt.js';
import { reopenedAtOf } from './release-evidence.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/** The live criteria whose newest verdict is a fail this round: not voided by a later reopen. */
export async function failingThisRound(
  executor: Pick<Tx, 'execute'>,
  issueId: string,
): Promise<CriterionWithVerdict[]> {
  const live = await listCriteria(executor, issueId);
  const failing = live.filter((c) => c.latest?.verdict === 'fail' || c.latest?.verdict === 'short');
  if (failing.length === 0) return [];
  const reopenedAt = (await reopenedAtOf(executor, [issueId])).get(issueId)?.getTime();
  return failing.filter(
    (c) => reopenedAt === undefined || new Date(c.latest?.createdAt ?? 0).getTime() > reopenedAt,
  );
}

/** Where a failing verdict was judged, as the refusal names it; null where it names nothing. */
function judgedOn(c: CriterionWithVerdict): string | null {
  const v = c.latest;
  if (!v) return null;
  if (v.releaseVersion) return `release ${v.releaseVersion}`;
  if (v.commitSha) return `\`${v.commitSha.slice(0, 12)}\``;
  if (v.runtimeRef) return `runtime \`${v.runtimeRef}\``;
  return null;
}

/**
 * The refusal of a release's close over a live criterion failing this round, or an unjudged one no
 * landing on `runId` claims: each one named, the issue left at `awaiting_release`, and the ways on,
 * `destinations` naming where `unmet` may send one (`close-in-scope.ts:UNMET_DESTINATIONS`).
 */
export async function releaseCloseFailing(
  ctx: GuardContext,
  destinations: string,
  runId: string | null,
): Promise<GuardFault | null> {
  const failing = await failingThisRound(ctx.executor, ctx.issue.id);
  const { unbuilt } = await unjudgedAtRelease(ctx.executor, ctx.issue.id, runId);
  if (failing.length === 0 && unbuilt.length === 0) return null;
  const named = [
    ...failing.map((c) => {
      const on = judgedOn(c);
      return `criterion ${c.n}'s newest verdict is ${c.latest?.verdict === 'short' ? 'short' : 'a fail'}${on ? ` (judged on ${on})` : ''}`;
    }),
    ...(unbuilt.length > 0
      ? [
          `${unbuilt.map((n) => `criterion ${n}`).join(', ')} ${unbuilt.length === 1 ? 'has' : 'have'} no verdict and no landing claims ${unbuilt.length === 1 ? 'it' : 'them'}: unbuilt, added after the issue last landed and named by no commit on the release's range`,
        ]
      : []),
  ];
  const each = failing.length + unbuilt.length === 1 ? 'it' : 'each';
  const fix =
    failing.length > 0
      ? `fix it and judge ${failing.length === 1 ? 'it' : 'each'} again to a pass`
      : '';
  const land =
    unbuilt.length > 0
      ? `land the unbuilt work and mark that landing (\`POST /api/issues/${ctx.issue.id}/merge\`), which claims every criterion live when it is made`
      : '';
  return {
    code: failing.length > 0 ? 'CLOSE_CRITERION_UNPLACED' : 'CLOSE_CRITERION_UNBUILT',
    detail: `a release closes an issue it claimed only where no live criterion fails and every unjudged one landed, and ${named.join('; ')}: this release does not close it, and it waits at \`awaiting_release\`. The way on: move ${each} out on the record, closing it from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where ${each} goes: ${destinations}; or ${[fix, land].filter(Boolean).join(', and ')}, then record it against this release's version (\`POST /api/projects/${ctx.issue.projectId}/release-records\`) to close it there.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      unplaced: [
        ...failing.map((c) => ({
          criterion: c.n,
          why: 'its newest verdict is a fail, and a release moves no criterion out',
        })),
        ...unbuilt.map((n) => ({
          criterion: n,
          why: 'unbuilt: it has no verdict and no landing claims it',
        })),
      ].sort((a, b) => a.criterion - b.criterion),
      unbuilt,
      destinations: ['next_batch_issue', 'new_issue', 'requirement'],
      byRelease: true,
    },
  };
}
