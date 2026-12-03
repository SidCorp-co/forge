// A close of an issue whose live criterion is unmet, refused from every actor (ISS-1538, REQ-117
// BC-2): release 0.4.0-dev.905 closed ISS-1534 with criteria 1 to 4 unmet, as it did ISS-1529,
// because a release's close read only a FAIL (`release-close-failing.ts`) and an owner's pending
// decision not at all. This is one more reading inside the same `in_scope` guard, never a second path.
//
// A criterion is LIVE unless its design class is explicitly `code_property` (the review's against
// the diff, `issue-design.ts:JUDGE_OF_CLASS`): `observable`, `server_side` and no class recorded at
// all are read as live, so an unclassed criterion cannot close without a verdict. It is UNMET where no verdict stands on it at all, or its newest is `short` (not voided by a reopen),
// whoever judges the project: the close's own recorded pass (`close-verdicts.ts`) is the builder's
// word and never a running build's. A fail is the existing reading's (`failingThisRound`). A criterion
// a holder's close moves out in `unmet` is not left unmet. Any `decision` record on the issue with an
// `until` still pending (a date to come, or a condition) is the owner holding the run, and holds the
// close for every criterion with no verdict, whatever its text names.

import { listCriteria } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import { reopenedAtOf } from './release-evidence.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/**
 * The refusal of a close over a live criterion left unmet, or a pending decision naming one: each
 * named, with the two ways on. `movedOut` is the criteria this close moves out in `unmet`.
 */
export async function liveUnmetFault(
  ctx: GuardContext,
  movedOut: ReadonlySet<number>,
  byRelease: boolean,
): Promise<GuardFault | null> {
  const live = await listCriteria(ctx.executor, ctx.issue.id);
  const routes = await criterionRoutesOf(
    live.map((c) => c.id),
    ctx.executor,
  );
  // A `short` newest verdict is no judgement that the criterion is met, so it holds like none; one
  // recorded at or before the issue's latest reopen judged the build that reopen rejected
  // (`release-evidence.ts:voidedUpTo`, as `failingThisRound` reads a fail) and holds nothing.
  const reopenedAt = (await reopenedAtOf(ctx.executor, [ctx.issue.id]))
    .get(ctx.issue.id)
    ?.getTime();
  const shortOf = (c: (typeof live)[number]): boolean =>
    c.latest?.verdict === 'short' &&
    (reopenedAt === undefined || new Date(c.latest.createdAt ?? 0).getTime() > reopenedAt);
  const unjudged = live.filter(
    (c) =>
      !movedOut.has(c.n) &&
      (c.latest === null || shortOf(c)) &&
      routes.get(c.id)?.class !== 'code_property',
  );
  const now = Date.now();
  const decisions = (await reasonedDecisionsOn([ctx.issue.id])).filter(
    (d) => d.condition !== null || (d.until !== null && d.until.getTime() > now),
  );
  const unmet = new Map<number, string>();
  for (const c of unjudged)
    unmet.set(
      c.n,
      c.latest === null
        ? 'no verdict stands on it, and it can only be judged on the running build'
        : 'its newest verdict is `short`, which is not a judgement that it is met',
    );
  const holding = decisions[0];
  if (holding)
    for (const c of unjudged)
      unmet.set(
        c.n,
        `a decision with a pending \`until\` holds it unrun (${holding.why.slice(0, 120)})`,
      );
  if (unmet.size === 0) return null;
  const list = [...unmet].sort((a, b) => a[0] - b[0]);
  const each = list.map(([n, why]) => `criterion ${n}: ${why}`).join('; ');
  const who = byRelease
    ? 'this release does not close it, and it waits at `awaiting_release`'
    : 'this close is refused';
  return {
    code: 'CLOSE_LIVE_CRITERION_UNMET',
    detail: `an issue closes when its live criteria are met in scope, and ${list.length === 1 ? 'one' : `${list.length}`} still stand${list.length === 1 ? 's' : ''} unmet (${each}): ${who}, from every actor. The way on: record each one's verdict on the live build (\`POST /api/issues/${ctx.issue.id}/verdicts\` with \`{"criterion":<n>,"verdict":"pass","reason":...,"identity":...}\`, judged on the running build, and the release record against its version closes it there), or move it out on the record by closing from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where it goes: an issue the next batch works (\`{"criterion":<n>,"to":{"issue":"<its key>"}}\`), a new issue filed for it first, or the requirement it serves (\`{"criterion":<n>,"to":"requirement"}\`).`,
    details: {
      from: ctx.from,
      to: ctx.to,
      unmet: list.map(([criterion, why]) => ({ criterion, why })),
      byRelease,
    },
  };
}
