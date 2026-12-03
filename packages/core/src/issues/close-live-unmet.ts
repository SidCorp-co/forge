// A close of an issue whose live criterion is unmet, refused from every actor (ISS-1538, REQ-117
// BC-2): release 0.4.0-dev.905 closed ISS-1534 with criteria 1 to 4 unmet, as it did ISS-1529,
// because a release's close read only a FAIL (`release-close-failing.ts`) and an owner's pending
// decision not at all. This is one more reading inside the same `in_scope` guard, never a second path.
//
// A criterion is LIVE where its design class says its verdict can only come from the running build:
// `observable` or `server_side` (`issue-design.ts:JUDGE_OF_CLASS`, judged by QA). `code_property` is
// the review's against the diff, and a criterion with no class recorded is one the model cannot tell
// either way, so it is NOT read as live here (a refusal over every unclassed criterion would refuse
// every close whose design never classed them). It is UNMET where no verdict stands on it at all,
// whoever judges the project: the close's own recorded pass (`close-verdicts.ts`) is the builder's
// word and never a running build's. A fail is the existing reading's (`failingThisRound`). A criterion
// a holder's close moves out in `unmet` is not left unmet. A `decision` record on the issue with an
// `until` still pending (a date to come, or a condition) that names a criterion with no verdict is the
// owner holding it for a run, and holds the close whatever that criterion's class.

import { listCriteria } from './criteria/store.js';
import { criterionRoutesOf } from './design-record.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

const NAMES = /criteri(?:on|a)\s+((?:\d+\s*(?:,|and|&|to|-|–)?\s*)+)/giu;

/** The criterion numbers a decision's words name: `criterion 3`, `criteria 1, 2 and 4`, `criteria 1 to 4`. */
export function criteriaNamedIn(text: string): Set<number> {
  const named = new Set<number>();
  for (const m of text.matchAll(NAMES)) {
    const parts = (m[1] ?? '').match(/\d+|to|-|–/giu) ?? [];
    for (let i = 0; i < parts.length; i++) {
      const n = Number(parts[i]);
      if (Number.isNaN(n)) continue;
      const range = /^(to|-|–)$/iu.test(parts[i + 1] ?? '') ? Number(parts[i + 2]) : Number.NaN;
      if (!Number.isNaN(range) && range >= n && range - n < 200) {
        for (let k = n; k <= range; k++) named.add(k);
        i += 2;
      } else named.add(n);
    }
  }
  return named;
}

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
  const unjudged = live.filter(
    (c) => !movedOut.has(c.n) && c.latest === null && routes.get(c.id)?.class !== 'code_property',
  );
  const unmetByVerdict = unjudged.filter((c) => {
    const klass = routes.get(c.id)?.class;
    return klass === 'observable' || klass === 'server_side';
  });
  const now = Date.now();
  const decisions = (await reasonedDecisionsOn([ctx.issue.id])).filter(
    (d) => d.condition !== null || (d.until !== null && d.until.getTime() > now),
  );
  const held = new Map<number, string>();
  for (const d of decisions) {
    const named = criteriaNamedIn([d.decision, d.why].filter(Boolean).join(' '));
    for (const c of unjudged) if (named.has(c.n) && !held.has(c.n)) held.set(c.n, d.why);
  }
  const unmet = new Map<number, string>();
  for (const c of unmetByVerdict)
    unmet.set(c.n, 'no verdict stands on it, and it can only be judged on the running build');
  for (const [n, why] of held) {
    unmet.set(n, `a decision with a pending \`until\` holds it unrun (${why.slice(0, 120)})`);
  }
  if (unmet.size === 0) return null;
  const list = [...unmet].sort((a, b) => a[0] - b[0]);
  const each = list.map(([n, why]) => `criterion ${n}: ${why}`).join('; ');
  const who = byRelease
    ? 'this release does not close it, and it waits at `awaiting_release`'
    : 'this close is refused';
  return {
    code: 'CLOSE_LIVE_CRITERION_UNMET',
    detail: `an issue closes when its live criteria are met in scope, and ${list.length === 1 ? 'one' : `${list.length}`} still stand${list.length === 1 ? 's' : ''} unmet (${each}): ${who}, from every actor. The way on: record each one's verdict on the live build (\`POST /api/issues/${ctx.issue.id}/criteria/<n>/verdicts\`, judged on the running build, and the release record against its version closes it there), or move it out on the record by closing from \`awaiting_release\` as the run holding it (or a holder of \`releases.approve\` or \`project.admin\`) with \`unmet\` naming where it goes: an issue the next batch works (\`{"criterion":<n>,"to":{"issue":"<its key>"}}\`), a new issue filed for it first, or the requirement it serves (\`{"criterion":<n>,"to":"requirement"}\`).`,
    details: {
      from: ctx.from,
      to: ctx.to,
      unmet: list.map(([criterion, why]) => ({ criterion, why })),
      byRelease,
    },
  };
}
