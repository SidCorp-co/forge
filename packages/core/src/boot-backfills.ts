import { db } from './db/client.js';
import {
  backfillCloseVerdicts,
  drainStaleBuilderFacts,
  runActivityFieldChangesBackfillOnce,
  runCriteriaBackfillOnce,
  runMarkedRequestHeadBackfillOnce,
  runRescueCapRehomeOnce,
  runShortClosedReconcileOnce,
  runShortClosedRestoreOnce,
  withdrawDisplacingCloseVerdicts,
} from './issues/index.js';
import { logger } from './lib/logger.js';
import { composeOwedAtBoot } from './masters/index.js';
import { replayChangedCards } from './mcp/index.js';
import { runBoxFenceBackfillOnce } from './permissions/index.js';
import { sweepUncheckedSharedSignIns } from './project-config/index.js';
import { drainStaleCriteriaFacts } from './requirements/index.js';
import { runWithholdStoredReportsOnce } from './servers/index.js';
import { retireStaleDraftQuestionsOnce, runStewardReaskOnce } from './steward/index.js';
import {
  carryDroppedNotesToMasters,
  escalateStaleNotes,
  moveCheckNoticesToTheirProjects,
} from './support/index.js';

/**
 * The one-time data backfills, each gated by its `backfill_markers` row. They read domain code, so
 * they run here at boot, after `db/migrate.ts` has applied the schema and before the server
 * listens, rather than inside the migrator, which imports no domain.
 */
export async function runOnceBackfills(): Promise<void> {
  const criteria = await runCriteriaBackfillOnce();
  if (criteria) {
    for (const line of criteria.refusals)
      logger.warn({ refusal: line }, 'boot: criteria backfill refused a row');
    logger.info(
      {
        criteria: criteria.criteria,
        issues: criteria.issues,
        verdicts: criteria.verdicts,
        commitUnresolved: criteria.commitUnresolved,
        refused: criteria.refusals.length,
      },
      'boot: criteria backfill ran',
    );
  }
  // D2: issues closed before a close recorded its builder's verdict, once (`close-verdicts.ts`)
  const closed = await backfillCloseVerdicts();
  if (closed) {
    logger.info(
      {
        projects: closed.projects,
        issues: closed.issues,
        verdicts: closed.verdicts,
        independent: closed.independent,
      },
      'boot: close verdicts backfilled on projects that judge their own work',
    );
  }
  // ISS-1148: the close's verdicts the earlier rule wrote over a judge's reading, once
  const withdrawn = await withdrawDisplacingCloseVerdicts();
  if (withdrawn) {
    logger.info(
      { verdicts: withdrawn.verdicts, issues: withdrawn.issues },
      "boot: close verdicts withdrawn where they displaced a judge's",
    );
  }
  const rehome = await runRescueCapRehomeOnce();
  if (rehome) {
    for (const r of rehome.refusals)
      logger.error(
        { issueId: r.issueId, refusal: r.reason },
        'boot: rescue-cap re-home refused an issue; the marker stays unset',
      );
    logger.info(
      { rehomed: rehome.rehomed, left: rehome.left, refused: rehome.refusals.length },
      'boot: rescue-cap parks re-homed to the master',
    );
  }
  // ISS-1989 c1: issues closed with a short standing, which the release feed counts failing, once
  const shortClosed = await runShortClosedReconcileOnce();
  if (shortClosed) {
    for (const r of shortClosed.refusals)
      logger.error(
        { issueId: r.issueId, refusal: r.reason },
        'boot: a closed issue with a standing short was not reopened; the marker stays unset',
      );
    for (const r of shortClosed.reopened)
      logger.info(
        { issueId: r.issueId, criteria: r.criteria },
        'boot: a closed issue with a standing short was reopened',
      );
  }
  const restore = await runShortClosedRestoreOnce();
  if (restore) {
    for (const r of restore.refusals)
      logger.error(
        { issueId: r.issueId, refusal: r.reason },
        'boot: a reconcile-reopened issue was not put back to closed; the marker stays unset',
      );
    logger.info(
      {
        reopenTotal: restore.reopenTotal,
        restored: restore.restored.length,
        stayed: restore.stayed.length,
        refused: restore.refusals.length,
        dropped: restore.droppedTotal,
        candidates: restore.candidates,
        reopenAfter: restore.reopenAfter,
      },
      'boot: reconcile reopens decided (full report: backfill_markers short-closed-restore-2)',
    );
  }
  // ISS-1847 BC-8: what a machine reported before the typed-shape rule, withheld at rest, once
  const withheld = await runWithholdStoredReportsOnce();
  if (withheld) {
    logger.info(
      { changed: withheld.changed, read: withheld.read },
      'boot: stored machine reports withheld where they were no typed shape',
    );
  }
  // ISS-1885 BC-11: the facts the 2-hour age bound dropped from a voiced room before core carried them,
  // owed to its master now (a migration imports no domain; no marker, the carry is idempotent)
  const movedNotices = await moveCheckNoticesToTheirProjects();
  if (movedNotices.length > 0)
    logger.info({ notices: movedNotices.length }, 'boot: check notices moved to their projects');
  const carriedNotes = await carryDroppedNotesToMasters();
  if (carriedNotes.length > 0)
    logger.info(
      { notes: carriedNotes.length },
      'boot: facts an earlier drop closed carried to the masters of their voiced rooms',
    );
  // ISS-1965: a carried note nobody answered within a week is put to the owner, then leaves the masters' owed list
  const staleNotes = await escalateStaleNotes();
  if (staleNotes.length > 0)
    logger.info(
      { notes: staleNotes.length },
      'boot: carried notes past the owed bound were put to the owner in their projects technical threads',
    );
  const boxFence = await runBoxFenceBackfillOnce();
  if (boxFence) {
    for (const r of boxFence.refusals)
      logger.error(
        { userId: r.userId, refusal: r.reason },
        'boot: a box credential was not re-fenced from its bindings; the marker stays unset',
      );
    logger.info(
      { holders: boxFence.holders, refenced: boxFence.refenced, refused: boxFence.refusals.length },
      'boot: box credentials re-fenced from their bindings and memberships',
    );
  }
  const reask = await runStewardReaskOnce();
  if (reask) {
    for (const r of reask.refusals)
      logger.error(
        { questionId: r.questionId, refusal: r.reason },
        "boot: the steward's free-form question was not voided; the marker stays unset",
      );
    logger.info(
      { voided: reask.voided, reasked: reask.reasked, refused: reask.refusals.length },
      "boot: the steward's free-form questions voided and their items diagnosed again",
    );
  }
  const retired = await retireStaleDraftQuestionsOnce();
  if (retired) {
    for (const r of retired.refusals)
      logger.error(
        { questionId: r.questionId, refusal: r.reason },
        'boot: a stale-draft question was not voided; the marker stays unset',
      );
    logger.info(
      {
        voided: retired.voided,
        rediagnosed: retired.rediagnosed,
        refused: retired.refusals.length,
      },
      'boot: the stale-draft questions voided and their stuck items diagnosed again',
    );
  }
}

/**
 * The backfills too heavy to hold the boot (ISS-124): started after the server listens, off the
 * request path, and never awaited. A failure is logged and the next boot continues; each is
 * resumable by its own marker.
 */
export function startDeferredBackfills(): void {
  void composeOwedAtBoot().catch((err) =>
    logger.warn({ err }, 'boot: composing the owed work failed'),
  );
  void runActivityFieldChangesBackfillOnce()
    .then((report) => {
      if (!report) return;
      for (const r of report.refusals)
        logger.error(
          { issueId: r.issueId, refusal: r.reason },
          'boot: activity backfill refused an issue chain; the marker stays unset',
        );
      logger.info(
        { chains: report.chains, rows: report.rows, refused: report.refusals.length },
        'boot: activity field-changes backfill ran',
      );
    })
    .catch((err) => logger.error({ err }, 'boot: activity field-changes backfill failed'));
  void sweepUncheckedSharedSignIns()
    .then((r) => {
      if (r.checked > 0) logger.info(r, 'boot: org account sets with no sign-in check checked');
    })
    .catch((err) => logger.error({ err }, 'boot: the org account set sign-in sweep failed'));
  // it asks the host for each standing mark's tree, so it never holds the boot (ISS-1168)
  void runMarkedRequestHeadBackfillOnce().catch((err) =>
    logger.error({ err }, 'boot: giving standing merge marks their request head failed'),
  );
  // a card whose teaching changed in this build is replayed on its scenarios here, where it is
  // served, and the capabilities page reads each result on the card (ISS-1251 §5)
  void replayChangedCards()
    .then((r) => {
      if (r.cards === 0) return;
      const at = { cards: r.cards, scenarios: r.scenarios, failed: r.failed };
      if (r.failed.length > 0) logger.warn(at, 'boot: a changed card fails a scenario it names');
      else logger.info(at, 'boot: the changed cards replayed on their scenarios');
    })
    .catch((err) => logger.error({ err }, 'boot: replaying the changed cards failed'));
  void fillBuilderFacts()
    .then((n) => {
      if (n > 0) logger.info({ issues: n }, 'boot: builder facts written for the marked issues');
    })
    .catch((err) => logger.error({ err }, 'boot: writing the marked builder facts failed'))
    // the criteria facts carry the builder flags, so they are written after them (0633)
    .then(() => fillCriteriaFacts())
    .then((n) => {
      if (n) logger.info({ issues: n }, 'boot: criteria facts written for the marked issues');
    })
    .catch((err) => logger.error({ err }, 'boot: writing the marked criteria facts failed'));
}

const FILL_BATCH = 200;

/**
 * Drains marks a batch at a time until a batch comes back short. A mark a live writer holds or bumps
 * again stays among the oldest, so draining to an empty table could reread the same rows for as long
 * as that writer runs; what a short batch leaves is the ten-minute sweep's.
 */
async function fillMarked(
  drain: (ex: typeof db, limit: number) => Promise<number>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await drain(db, FILL_BATCH);
    total += n;
    if (n < FILL_BATCH) return total;
  }
}

/** Rewrites every issue marked for its builder facts, 0627's backfill among them, a batch at a time. */
function fillBuilderFacts(): Promise<number> {
  return fillMarked(drainStaleBuilderFacts);
}

/** Rewrites every issue marked for its criteria facts, 0633's backfill among them, a batch at a time. */
function fillCriteriaFacts(): Promise<number> {
  return fillMarked(drainStaleCriteriaFacts);
}
