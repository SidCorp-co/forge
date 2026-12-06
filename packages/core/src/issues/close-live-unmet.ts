// A close holds only on what is failing or pending (ISS-1638, owner 2026-12-06, REQ-122 BC-13): a
// live criterion with no verdict never holds a close, from every actor and every route (a release's
// close, a direct `transition`, the agent identity, the holder): one guard, in the same `in_scope`
// reading, never a second path. A criterion that cannot be judged before the ship becomes a WATCH
// stored on the issue (`watches/watch-store.ts`), settled later by what Forge already logs; a
// criterion nobody watches is still not a hold. A close is permitted unless
//
//   (a) a LIVE criterion's newest verdict is a `fail` recorded after the issue's latest reopen (one
//       at or before it is void, whatever its kind), and the holder's own close did not move it out in
//       `unmet` (`movedOut`, never by a release); a criterion is live unless its design class is
//       explicitly `code_property`; or
//   (b) something is pending on the issue as a whole: its own `tests` check newest red, a `decision` record with an `until` still to
//       come (a date ahead, or a condition until `record-events/settle.ts` records it met or
//       withdrawn: `decision-read.ts:reasonedDecisionsOn` leaves a settled one out), an open question
//       (`agent_questions`, `issue-coupling.ts:holdsOpenHumanQuestion`'s rows, any blocker kind) or a
//       waiting reason (`issues.waiting_kind`, `apply-transition.ts`).
//
// Everything else is refused by name; an unjudged criterion is no fault.

import { sql } from 'drizzle-orm';
import { listCriteria } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import { reopenedAtOf } from './release-evidence.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/** The one verdict that holds a live criterion's close: a criterion not judged yet is a watch, not a hold. */
const FAILED = 'fail';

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
    if (latest === null) continue;
    // a verdict at or before the reopen judged the build the reopen rejected: it holds nothing
    if (reopenedAt !== undefined && new Date(latest.createdAt ?? 0).getTime() <= reopenedAt)
      continue;
    if (String(latest.verdict) === FAILED) {
      unmet.set(c.n, 'its newest verdict is `fail` on a build this issue shipped');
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
  // (b) the issue's own test: its newest recorded `tests` check is red, so the change it ships is not
  // green at the build it lands in (ISS-1638, REQ-122 BC-12); none recorded holds nothing back
  const [own] = (await ctx.executor.execute(sql`
    SELECT result, head_sha FROM issue_check_runs
     WHERE issue_id = ${ctx.issue.id}::uuid AND kind = 'tests'
     ORDER BY started_at DESC, created_at DESC LIMIT 1`)) as unknown as Array<{
    result?: string;
    head_sha?: string;
  }>;
  if (own?.result === 'fail') {
    pending.push(
      `its own test is red at \`${String(own.head_sha ?? '').slice(0, 12)}\`: record it green at the build that ships (\`POST /api/issues/${ctx.issue.id}/checks\`) and the close goes through`,
    );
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
    detail: `an issue closes unless a live criterion fails on a build it shipped or something is pending on it, and ${list.length + pending.length} still ${list.length + pending.length === 1 ? 'stands' : 'stand'} in the way (${each}): ${who}, from every actor. The way on: fix a failing criterion and judge it again to a pass (\`POST /api/issues/${ctx.issue.id}/verdicts\`), settle what is pending (answer the question; let a decision's date \`until\` pass; or end a decision holding on a condition by its settle door, \`POST /api/issues/${ctx.issue.id}/events/<decision id>/settle\` with \`{"why":...,"metBy":{"verdict"|"event"|"commit":...}}\`, or \`"outcome":"withdrawn"\` where it no longer stands: its author, a project admin or the judge may), or move a criterion out on the record by closing from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where it goes: an issue the next batch works (\`{"criterion":<n>,"to":{"issue":"<its key>"}}\`), a new issue filed for it first, or the requirement it serves (\`{"criterion":<n>,"to":"requirement"}\`). A criterion that cannot be judged before the ship is not a hold: store it as a watch (\`POST /api/issues/${ctx.issue.id}/watches\`).`,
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
