import { db, type Tx } from '../../db/client.js';
import { RefusalError } from '../../lib/refusal.js';
import {
  criterionNamed as criterionOfLine,
  isCriterionNumber,
} from '../../messaging/criterion-named.js';
import type { Actor } from '../activity.js';
import { acceptedMissedOf } from '../close-accepted-missed.js';
import { weighingOf } from '../criteria-weighing.js';
import { criterionRoutesOf } from '../design-record.js';
import { criteriaWeighingOf } from '../ports.js';
import { namedCriteriaOf } from './criterion-names.js';
import {
  type CriterionRef,
  criterionNamed,
  rewordCriterion,
  rewordingsOf,
  verdictsAcrossPut,
} from './criterion-reword.js';
import type { CriteriaWriter } from './late-add.js';
import { movedOf } from './moved.js';
import { keptProbesOf } from './probes.js';
import { renumberWarnings } from './renumbered.js';
import { retractTraceTx } from './retract.js';
import {
  type CriterionInput,
  listCriteria,
  listRetiredCriteria,
  liveRows,
  lockIssue,
  putCriteria,
} from './store.js';
import { withCurrentDrafts } from './storefront-draft.js';
import { supersedeCriterionTx, supersessionsOf } from './supersede.js';
import { type TraceInput, tieTracedCriteria } from './tie.js';
import { countingOf } from './verdict-counting.js';
import { recordVerdict } from './verdict-record.js';
import { verdictRefused } from './verdict-refused.js';

/**
 * An issue's live criteria with their latest verdicts and the storefront's current drafts, each with
 * the class its design records, the judge that class routes it to (null where none classes it) and
 * the probe it keeps (null where it keeps none). A latest pass or short the building run recorded
 * names why it never counts (`notCounted`), as its write answered (`verdict-counting.ts`), and one
 * recorded before the builder-pass cutover says it counts only under it (`countedUnderCutover`).
 * Any latest verdict the building run recorded is marked `byBuilder`, counted or not (ISS-2415).
 */
export async function readCriteriaWithDrafts(issue: { id: string; projectId: string }) {
  const criteria = await withCurrentDrafts(issue.projectId, await listCriteria(db, issue.id));
  const ids = criteria.map((c) => c.id);
  const latest = criteria.flatMap((c) => (c.latest ? [c.latest] : []));
  const [routes, probes, counting] = await Promise.all([
    criterionRoutesOf(ids),
    keptProbesOf(db, ids),
    countingOf(db, issue.projectId, latest),
  ]);
  return criteria.map((c) => ({
    ...c,
    latest: c.latest
      ? {
          ...c.latest,
          notCounted: counting.get(c.latest.id)?.notCounted ?? null,
          countedUnderCutover: counting.get(c.latest.id)?.countedUnderCutover ?? false,
          byBuilder: counting.get(c.latest.id)?.byBuilder ?? false,
        }
      : null,
    class: routes.get(c.id)?.class ?? null,
    judge: routes.get(c.id)?.judge ?? null,
    probe: probes.get(c.id) ?? null,
  }));
}

/**
 * What the criteria read answers: the live criteria with their latest verdicts and the storefront's
 * current drafts, each with `weighing`, what the gate that will decide the issue counts it
 * (`criteria-weighing.ts`), and beside them the retired ones with every verdict each earned.
 */
export async function readCriteriaAndRetired(issue: { id: string; projectId: string }) {
  const [criteria, retired, weighing, superseded, moved, missed] = await Promise.all([
    readCriteriaWithDrafts(issue),
    listRetiredCriteria(db, issue.id),
    criteriaWeighingOf(issue),
    supersessionsOf(db, issue.id),
    movedOf(db, issue.id),
    acceptedMissedOf(db, issue.id),
  ]);
  return {
    criteria: criteria.map((c) => ({ ...c, weighing: weighingOf(weighing, c.n) })),
    // a superseded one names the superseding criterion and why (ISS-1240), a moved one where it went
    retired: retired.map((r) => ({
      ...r,
      supersededBy: superseded.get(r.id) ?? null,
      movedTo: moved.get(r.id)?.to ?? null,
      acceptedMissed: missed.get(r.id) ?? null,
    })),
  };
}

/**
 * Replaces an issue's criteria in one transaction, answering which verdicts already recorded it kept
 * and which it voided; null where the issue is gone. `writer` is who writes them: the one add after
 * landing is its holder's (`late-add.ts`), so a write naming none never takes it.
 */
export async function replaceCriteria(
  issueId: string,
  criteria: readonly CriterionInput[],
  writer: CriteriaWriter | null = null,
) {
  return db.transaction(async (tx) => {
    if (!(await lockIssue(tx, issueId))) return null;
    const before = await liveRows(tx, issueId);
    if (!(await putCriteria(tx, issueId, criteria, writer))) return null;
    return acrossPut(tx, issueId, before);
  });
}

async function acrossPut(tx: Tx, issueId: string, before: Awaited<ReturnType<typeof liveRows>>) {
  const after = await liveRows(tx, issueId);
  return {
    ...(await verdictsAcrossPut(tx, before, new Set(after.map((r) => r.id)))),
    warnings: renumberWarnings(before, after),
  };
}

/** Thrown inside a dry run's transaction, once every check passed, so that nothing it wrote is kept. */
const DRY_RUN_ROLLBACK = new Error('dry run: rolled back');

/**
 * `replaceCriteria` that keeps nothing (REQ-137 BC-3): the same checks run in the same transaction
 * (the lock, the traces, the renumbering, every refusal by name), then it is rolled back. It answers
 * what the write would have kept and voided; a breach throws the refusal the write would.
 */
export async function replaceCriteriaDryRun(
  issueId: string,
  criteria: readonly CriterionInput[],
  writer: CriteriaWriter | null = null,
): Promise<Awaited<ReturnType<typeof acrossPut>> | null> {
  let answered: Awaited<ReturnType<typeof acrossPut>> | null = null;
  try {
    await db.transaction(async (tx) => {
      if (!(await lockIssue(tx, issueId))) throw DRY_RUN_ROLLBACK;
      const before = await liveRows(tx, issueId);
      if (!(await putCriteria(tx, issueId, criteria, writer))) throw DRY_RUN_ROLLBACK;
      answered = await acrossPut(tx, issueId, before);
      throw DRY_RUN_ROLLBACK;
    });
  } catch (err) {
    if (err === DRY_RUN_ROLLBACK) return answered as Awaited<ReturnType<typeof acrossPut>> | null;
    throw err;
  }
  return null;
}

/** Corrects one criterion's wording in one transaction, keeping its id and its verdicts. */
export async function correctCriterion(args: Parameters<typeof rewordCriterion>[1]) {
  return db.transaction((tx) => rewordCriterion(tx, args));
}

/** Retires one landed criterion as superseded by a later landed issue's, in one transaction (ISS-1240). */
export async function supersedeCriterion(args: Parameters<typeof supersedeCriterionTx>[1]) {
  return db.transaction((tx) => supersedeCriterionTx(tx, args));
}

/** One live criterion as the criteria read shows it, with the history of its wording. */
export async function readCriterion(issue: { id: string; projectId: string }, ref: CriterionRef) {
  const live = await readCriteriaWithDrafts(issue);
  const criterion = criterionNamed(live, ref);
  return { criterion, history: await rewordingsOf(db, issue.id, criterion.id) };
}

type VerdictWrite = Parameters<typeof recordVerdict>[1];

/**
 * Records one verdict in its own transaction, answering the criterion number it went on. A criterion
 * named by its exact line (`messaging/criterion-named.ts`) is read under the issue's row lock, the
 * one a criteria replacement takes, so no renumbering lands between the reading and the write.
 */
export async function addVerdict(
  args: Omit<VerdictWrite, 'draft'> & {
    draft: Omit<VerdictWrite['draft'], 'criterion'> & { criterion: number | string };
  },
) {
  return db.transaction(async (tx) => {
    const criterion = await criterionNumberIn(tx, args.issue.id, args.draft.criterion);
    const written = await recordVerdict(tx, { ...args, draft: { ...args.draft, criterion } });
    return { ...written, criterion };
  });
}

export async function addVerdicts(
  list: readonly Parameters<typeof addVerdict>[0][],
  after?: (tx: Tx) => Promise<unknown>,
) {
  return db.transaction(async (tx) => {
    const out: (Awaited<ReturnType<typeof recordVerdict>> & { criterion: number })[] = [];
    for (const [i, args] of list.entries()) {
      try {
        const criterion = await criterionNumberIn(tx, args.issue.id, args.draft.criterion);
        out.push({
          ...(await recordVerdict(tx, { ...args, draft: { ...args.draft, criterion } })),
          criterion,
        });
      } catch (err) {
        throw err instanceof RefusalError ? atVerdict(err, i, list.length) : err;
      }
    }
    await after?.(tx);
    return out;
  });
}

function atVerdict(err: RefusalError, i: number, total: number) {
  const refusals = err.refusals.map((r) => ({
    ...r,
    path: `/verdicts/${i}${r.path === '' || r.path.startsWith('/') ? r.path : `/${r.path}`}`,
    detail: `verdict ${i + 1} of ${total}: ${r.detail.replace(/\s*Nothing was written\.?\s*$/, '')} None of the ${total} verdicts of this call was written; fix this one and send the call again whole.`,
  }));
  return new RefusalError(refusals, err.fallbackCode, err.detail);
}

/** The number a verdict's `criterion` names; any text but a number leading a label or one criterion's exact line is refused. */
async function criterionNumberIn(tx: Tx, issueId: string, criterion: number | string) {
  if (typeof criterion === 'number') return criterion;
  if (isCriterionNumber(criterion)) return Number(criterion.trim());
  await lockIssue(tx, issueId);
  const named = criterionOfLine(criterion, await namedCriteriaOf(tx, issueId));
  if ('n' in named) return named.n;
  throw verdictRefused({ code: 'VERDICT_CRITERION_UNKNOWN', criterion: 0, detail: named.why });
}

export async function retractTrace(args: Parameters<typeof retractTraceTx>[1]) {
  return db.transaction((tx) => retractTraceTx(tx, args));
}

/** Ties the issue to business criteria of its requirement, existing lines tied and codes added, in one transaction. */
export async function traceCriteria(issueId: string, input: TraceInput, actor: Actor) {
  return db.transaction((tx) => tieTracedCriteria(tx, issueId, input, actor));
}
