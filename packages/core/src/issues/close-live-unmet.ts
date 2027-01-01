// A close holds only on what is failing or pending (ISS-1638, owner 2026-12-06, REQ-122 BC-13): a
// live criterion with no verdict never holds a close, from every actor and every route (a release's
// close, a direct `transition`, the agent identity, the holder): one guard, in the same `in_scope`
// reading, never a second path. A criterion that cannot be judged before the ship becomes a WATCH
// stored on the issue (`watches/watch-store.ts`), settled later by what Forge already logs; a
// criterion nobody watches is still not a hold. A close is permitted unless
//
//   (a) a LIVE criterion's newest verdict is a `fail` or a `short` recorded after the issue's latest reopen (one
//       at or before it is void, but with nothing landed since), and the holder's own close did not move it out in
//       `unmet` (`movedOut`, never by a release); a criterion is live unless its design class is
//       explicitly `code_property`; or
//   (b) something is pending on the issue as a whole: its own newest `tests` write red (`own-test-red.ts`), an open question
//       (`agent_questions`, `issue-coupling.ts:holdsOpenHumanQuestion`'s rows, any blocker kind) or a
//       waiting reason (`issues.waiting_kind`, `apply-transition.ts`).
//
// A `decision` record with an `until` is an agent's note on when it will look again, never a hold
// (ISS-1682, REQ-122 BC-12: an issue closes on health and its own green test): four issues of
// 0.4.0-dev.972 stayed `awaiting_release` on such notes, each of them a live criterion that is a
// watch.
//
// An unjudged criterion is no fault, but after a reopen with nothing landed, read under any skip (c36).

import { sql } from 'drizzle-orm';
import { uuidArray } from '../db/raw-sql.js';
import { readAdoptionDelivery } from './adoption-delivery.js';
import { listCriteria } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { ownTestHold } from './own-test-red.js';
import { reopenedAtOf } from './release-evidence.js';
import { standingReopenOf, standsAcrossReopen } from './reopen-standing.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/** The verdicts that hold a live criterion's close: a fail, or a short (judged and not met, ISS-1742); a criterion not judged yet is a watch, not a hold. */
const HOLDING: ReadonlySet<string> = new Set(['fail', 'short']);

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
  const standing = await standingReopenOf(ctx.executor, ctx.issue.id);
  const rejected = standing.landedSince ? null : standing.reopenedAt;
  const underSkip = rejected ? await verdictsUnderSkipOf(ctx, live) : new Map<string, string>();
  const unmet = new Map<number, string>();
  let unproven = false;
  for (const c of live) {
    if (movedOut.has(c.n) || routes.get(c.id)?.class === 'code_property') continue;
    const latest = c.latest;
    if (latest !== null && !standsAcrossReopen(standing, latest.createdAt)) {
      if (latest.verdict === 'pass') {
        unmet.set(
          c.n,
          `its newest verdict (\`pass\`) was recorded before the reopen and a change landed since, so it waits on a verdict at the landed build`,
        );
      }
      continue;
    }
    if (rejected) {
      const why = unprovenOf(latest, underSkip.get(c.id));
      if (why) {
        unmet.set(c.n, why);
        unproven = true;
      }
      continue;
    }
    if (latest === null) continue;
    // a verdict at or before the reopen judged the build the reopen rejected: it holds nothing
    if (reopenedAt !== undefined && new Date(latest.createdAt ?? 0).getTime() <= reopenedAt)
      continue;
    if (HOLDING.has(String(latest.verdict))) {
      unmet.set(
        c.n,
        `its newest verdict is \`${String(latest.verdict)}\` on a build this issue shipped`,
      );
    }
  }
  const pending: string[] = [];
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
  // (b) the issue's own test: its newest `tests` write holds a red of its own, net of base-red and flaky
  // (ISS-1638, REQ-122 BC-12, ISS-2371); none recorded holds nothing back
  const ownRed = await ownTestHold(ctx.executor, ctx.issue.id);
  if (ownRed) pending.push(ownRed);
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
  const lead =
    unproven && rejected
      ? `this issue was reopened at ${rejected.toISOString()} and nothing has landed since, so each live criterion needs a pass, recorded before or after that reopen. `
      : '';
  return {
    code: 'CLOSE_LIVE_CRITERION_UNMET',
    detail: `${lead}an issue closes unless a live criterion fails on a build it shipped or something is pending on it, and ${list.length + pending.length} still ${list.length + pending.length === 1 ? 'stands' : 'stand'} in the way (${each}): ${who}, from every actor. The way on: fix a failing criterion and judge it again to a pass (\`POST /api/issues/${ctx.issue.id}/verdicts\`), settle what is pending (answer the question; record the issue's own test green at the build that ships), or move a criterion out on the record by closing from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where it goes: an issue the next batch works (\`{"criterion":<n>,"to":{"issue":"<its key>"}}\`), a new issue filed for it first, or the requirement it serves (\`{"criterion":<n>,"to":"requirement"}\`). A criterion that cannot be judged before the ship is not a hold: store it as a watch (\`POST /api/issues/${ctx.issue.id}/watches\`).`,
    details: {
      from: ctx.from,
      to: ctx.to,
      unmet: list.map(([criterion, why]) => ({ criterion, why })),
      pending,
      byRelease,
    },
  };
}

function unprovenOf(latest: { verdict?: unknown } | null, underSkip?: string): string | null {
  if (latest === null) return 'it has no verdict';
  if (latest.verdict === 'skipped' && underSkip !== undefined)
    return underSkip === 'pass' ? null : `its newest verdict under a skip is \`${underSkip}\``;
  return latest.verdict === 'pass' ? null : `its newest verdict is \`${String(latest.verdict)}\``;
}

async function verdictsUnderSkipOf(
  ctx: GuardContext,
  live: readonly { id: string; latest: { verdict?: unknown } | null }[],
): Promise<Map<string, string>> {
  const skipped = live.filter((c) => c.latest?.verdict === 'skipped').map((c) => c.id);
  if (skipped.length === 0) return new Map();
  const rows = (await ctx.executor.execute(sql`
    SELECT DISTINCT ON (v.criterion_id) v.criterion_id::text AS id, v.verdict
      FROM criterion_verdicts v
     WHERE v.criterion_id = ANY(${uuidArray(skipped)}) AND v.verdict <> 'skipped'
     ORDER BY v.criterion_id, v.created_at DESC, v.id DESC`)) as unknown as Array<{
    id: string;
    verdict: string;
  }>;
  return new Map(rows.map((r) => [r.id, r.verdict]));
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

/**
 * The holding run's move into `awaiting_release` of an issue with no live criterion (ISS-1748): a
 * release closes only an issue whose criteria are met (`CLOSE_NO_CRITERIA`), so an issue with none
 * would stand at the release gate and re-form every draft around it. Refused by name at the entry,
 * naming the route that writes criteria; null where a live criterion stands.
 */
export async function awaitingReleaseNoCriteriaFault(
  ctx: GuardContext,
): Promise<GuardFault | null> {
  const live = await listCriteria(ctx.executor, ctx.issue.id);
  if (live.length > 0) return null;
  // an adoption-only issue ships nothing: the record it adopted is what landed, and it closes with no criterion (REQ-5 BC-17)
  if ((await readAdoptionDelivery(ctx.executor, ctx.issue.id)).refs) return null;
  const id = ctx.issue.id;
  return {
    code: 'AWAITING_RELEASE_NO_CRITERIA',
    detail: `a release closes an issue only when its criteria are met, and issue ${id} has no live acceptance criterion, so nothing could be met and it would wait at \`awaiting_release\` for good. The way on: give it criteria from the run holding it (\`PUT /api/issues/${id}/criteria\` { "criteria": [{ "statement": "<what a person can check>" }, …] }), then make the move again.`,
    details: {
      from: ctx.from,
      to: ctx.to,
      liveCriteria: 0,
      route: `PUT /api/issues/${id}/criteria`,
    },
  };
}
