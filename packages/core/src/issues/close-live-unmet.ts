// A close is an ALLOW-LIST (ISS-1538, REQ-117 BC-2), from every actor and every route (a release's
// close, a direct `transition`, the agent identity, the holder): one guard, in the same `in_scope`
// reading, never a second path. Five holes were patched one verdict kind at a time (a decision's
// criterion number, `short`, a verdict a reopen voided, a fail-only reading, `skipped`), so this reads
// no kind at all: a close is permitted ONLY when
//
//   (a) every LIVE criterion stands on a `pass` recorded after the issue's latest reopen (one at or
//       before it is void, whatever its kind), or the holder's own close moved it out in `unmet`
//       (`movedOut`, never by a release); a criterion is live unless its design class is explicitly
//       `code_property` (the review's against the diff, `issue-design.ts:JUDGE_OF_CLASS`), so an
//       unclassed one is live; the close's own recorded pass (`close-verdicts.ts`) is the builder's
//       word and never a running build's; and
//   (b) nothing is pending on the issue as a whole: a `decision` record with an `until` still to come
//       (a date ahead, or a condition until `record-events/settle.ts` records it met or withdrawn:
//       `decision-read.ts:reasonedDecisionsOn` leaves a settled one out), an open question
//       (`agent_questions`, `issue-coupling.ts:holdsOpenHumanQuestion`'s rows, any blocker kind) or a
//       waiting reason (`issues.waiting_kind`, `apply-transition.ts`).
//
// Everything else is refused by name, and "not a pass" is the whole test: the verdict is read as an
// unknown string, so a kind added later holds by default. A `skipped` is no pass; a criterion that
// cannot be judged live leaves by the holder's `unmet` placement, never by a skip.

import { sql } from 'drizzle-orm';
import { listCriteria } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import { reopenedAtOf } from './release-evidence.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/** The one verdict that lets a live criterion close: anything else, known or not, is not met. */
const MET = 'pass';

/**
 * The refusal of a close over a live criterion with no standing pass, or over something pending on
 * the issue: each named, with the two ways on. `refuseNone` (a release's close) also refuses an issue
 * with no live criterion; the holder's close of one is the deliberate ISS-1062 bare claim. `movedOut` is the criteria this close moves out in
 * `unmet`; `byRelease` is a release's close, which moves nothing out.
 */
export async function liveUnmetFault(
  ctx: GuardContext,
  movedOut: ReadonlySet<number>,
  byRelease: boolean,
  refuseNone = false,
): Promise<GuardFault | null> {
  const live = await listCriteria(ctx.executor, ctx.issue.id);
  if (live.length === 0 && refuseNone) return noCriteriaFault(ctx, byRelease);
  const routes = await criterionRoutesOf(
    live.map((c) => c.id),
    ctx.executor,
  );
  // A verdict at or before the issue's latest reopen judged the build that reopen rejected
  // (`release-evidence.ts:reopenedAtOf`): it is no verdict, whatever its kind.
  const reopenedAt = (await reopenedAtOf(ctx.executor, [ctx.issue.id]))
    .get(ctx.issue.id)
    ?.getTime();
  const unmet = new Map<number, string>();
  for (const c of live) {
    if (movedOut.has(c.n) || routes.get(c.id)?.class === 'code_property') continue;
    const latest = c.latest;
    if (latest === null) {
      unmet.set(c.n, 'no verdict stands on it, and it can only be judged on the running build');
    } else if (
      reopenedAt !== undefined &&
      new Date(latest.createdAt ?? 0).getTime() <= reopenedAt
    ) {
      unmet.set(
        c.n,
        `its newest verdict (\`${latest.verdict}\`) predates the issue's last reopen, so it was never judged on the build that shipped`,
      );
    } else if (String(latest.verdict) !== MET) {
      unmet.set(
        c.n,
        `its newest verdict is \`${String(latest.verdict)}\`, and only a \`${MET}\` on the running build lets a close through`,
      );
    }
  }
  const now = Date.now();
  const decisions = (await reasonedDecisionsOn([ctx.issue.id])).filter(
    (d) => d.condition !== null || (d.until !== null && d.until.getTime() > now),
  );
  const pending: string[] = [];
  const holding = decisions[0];
  if (holding) {
    pending.push(
      `a decision with a pending \`until\` holds the issue (${holding.why.slice(0, 120)})`,
    );
  }
  const [wait] = (await ctx.executor.execute(sql`
    SELECT i.waiting_kind AS kind,
           (SELECT count(*)::int FROM agent_questions q
             WHERE q.issue_id = i.id AND q.status = 'open') AS open_questions
      FROM issues i WHERE i.id = ${ctx.issue.id}::uuid`)) as unknown as Array<{
    kind: string | null;
    open_questions: number;
  }>;
  if (Number(wait?.open_questions ?? 0) > 0) {
    pending.push('an open question stands on the issue and is not yet answered');
  }
  if (wait?.kind) pending.push(`it waits on a reason still recorded (\`${wait.kind}\`)`);
  if (unmet.size === 0 && pending.length === 0) return null;
  const list = [...unmet].sort((a, b) => a[0] - b[0]);
  const each = [
    ...list.map(([n, why]) => `criterion ${n}: ${why}`),
    ...pending.map((why) => `pending on the whole issue: ${why}`),
  ].join('; ');
  const who = byRelease
    ? 'this release does not close it, and it waits at `awaiting_release`'
    : 'this close is refused';
  return {
    code: 'CLOSE_LIVE_CRITERION_UNMET',
    detail: `an issue closes only when every live criterion has a \`pass\` on the running build recorded after its last reopen and nothing is pending on it, and ${list.length + pending.length} still ${list.length + pending.length === 1 ? 'stands' : 'stand'} in the way (${each}): ${who}, from every actor. The way on: record each criterion's verdict on the live build (\`POST /api/issues/${ctx.issue.id}/verdicts\` with \`{"criterion":<n>,"verdict":"pass","reason":...,"identity":...}\`, judged on the running build, and the release record against its version closes it there), settle what is pending (answer the question; let a decision's date \`until\` pass; or end a decision holding on a condition by its settle door, \`POST /api/issues/${ctx.issue.id}/events/<decision id>/settle\` with \`{"why":...,"metBy":{"verdict"|"event"|"commit":...}}\`, or \`"outcome":"withdrawn"\` where it no longer stands: its author, a project admin or the judge may), or move a criterion out on the record by closing from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where it goes: an issue the next batch works (\`{"criterion":<n>,"to":{"issue":"<its key>"}}\`), a new issue filed for it first, or the requirement it serves (\`{"criterion":<n>,"to":"requirement"}\`). A \`skipped\` verdict is not a pass: a criterion that cannot be judged live leaves by that \`unmet\` placement.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      unmet: list.map(([criterion, why]) => ({ criterion, why })),
      pending,
      byRelease,
    },
  };
}

/**
 * "Every live criterion passed" is vacuously true of none (ISS-1583: a release closed two issues
 * that had no criteria), so a close of an issue with no live criterion is refused by name, from
 * every route this guard serves, and the issue stays where it is.
 */
function noCriteriaFault(ctx: GuardContext, byRelease: boolean): GuardFault {
  const id = ctx.issue.id;
  const who = byRelease
    ? 'this release does not close it, and it waits at `awaiting_release`'
    : 'this close is refused';
  return {
    code: 'CLOSE_NO_CRITERIA',
    detail: `an issue closes only when its criteria are met, and issue ${id} has no live acceptance criterion, so nothing could be met: ${who}. The way on: give it criteria from the run holding it (\`PUT /api/issues/${id}/criteria\` { "criteria": [{ "statement": "<what a person can check>" }, …] }), judge each on the running build (\`POST /api/issues/${id}/verdicts\`), and close again.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      liveCriteria: 0,
      route: `PUT /api/issues/${id}/criteria`,
      byRelease,
    },
  };
}
