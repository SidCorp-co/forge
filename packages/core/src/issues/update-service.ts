import type { IssueUpdateRefusalCode } from '@forge/contracts/issues';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issueLabels, issues } from '../db/schema.js';
import { stableStringify } from '../lib/canonical-json.js';
import { dataPolicyOf } from '../lib/data-egress.js';
import { refuser } from '../lib/refusal.js';
import { notFound } from '../middleware/route-errors.js';
import { emitEvent } from '../outbox/index.js';
import { type Actor, recordActivityTx } from './activity.js';
import { refuseHeldTake } from './blocked-by.js';
import { callerBoxOf } from './caller-box.js';
import { unrecordedCriteriaWarning } from './criteria/description-criteria.js';
import { liveRows, syncCriteriaFromText } from './criteria/store.js';
import { assertDesignPasses } from './design-record.js';
import { issueGateOf } from './gates.js';
import { refuseScopeHeldForBuild } from './issue-scope.js';
import type { ResolvedLabelAttach } from './label-service.js';
import { refuseNewLeaseHolder } from './lease-holder.js';
import { scrubIssueText } from './patch-fields.js';
import {
  assertNoUnansweredReturn,
  assertPatternReviewsSettledForIssue,
  catalogOf,
} from './patterns.js';
import { refusePlanUnapprovedForBuild, refuseUnplannedForBuild } from './plan-checkpoint.js';
import { plannedRevisionFor } from './ports.js';
import { ISSUE_READ_COLUMNS, type IssueRow, issueScopeOf } from './read-service.js';
import { leaseOriginFor } from './run-holder.js';
import { leaseWriteTakes } from './session-claim.js';
import type { SessionContextExpect } from './session-context.js';
import {
  advanceStepOnEvidence,
  readWorkState,
  splitSessionContext,
  type WorkStateWrite,
  writeSplitSessionContext,
  writeWorkStateFields,
} from './work-state.js';

const refuse = refuser<IssueUpdateRefusalCode>('ISSUE_UPDATE_REFUSED');

/** The steps the design check, the plan checkpoint, a new pattern awaiting its reviewer or an unanswered return holds the work out of. */
const BUILD_STEPS: readonly string[] = ['build', 'test', 'release'];

type IssueUpdateInput = {
  issueId: string;
  /** Plain column writes, already filtered through `collectIssueFieldUpdates`. */
  updates: Record<string, unknown>;
  /**
   * Replace-set. `undefined` leaves labels untouched; `[]` clears them. Resolved rows only —
   * run them through `label-service` BEFORE calling, so an unknown label or an illegal
   * primary fails outside the transaction rather than rolling one back.
   */
  labelIds?: ResolvedLabelAttach[] | undefined;
  /**
   * ISS-959 — the `sessionContext` the caller read, sent back as the write's
   * precondition. `undefined` writes unconditionally, exactly as before.
   */
  expect?: SessionContextExpect | undefined;
  /** ISS-54 — the step, branch and head of the work, written to `issue_work_state`. */
  workState?: WorkStateWrite | undefined;
  actor: Actor;
  /** The fields the write moves, before and after; non-empty, they are its `issue.updated` event. */
  changes?: { fields: string[]; before: Record<string, unknown>; after: Record<string, unknown> };
};

/**
 * The written issue, and what the write is told without being refused: a write that takes the lease
 * on an issue with no criteria on the record while its description lists some is told so
 * (`criteria/description-criteria.ts`, ISS-1080).
 */
export interface IssueFieldsWritten {
  issue: IssueRow;
  warnings: string[];
}

export async function updateIssueFields(input: IssueUpdateInput): Promise<IssueFieldsWritten> {
  return writeIssueFields(input);
}

type UpdateTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * One write of an issue's fields. The row is locked first, so the `sessionContext` the
 * precondition and the unread-drop rule compare against is the value this write replaces.
 *
 * ISS-54 cm:hack — that value is the COMPOSED one (`issue_session_context`): the blob with the
 * lease `issue_work_state` holds put back, because that is what every reader was handed and so
 * what a caller sends back as `expect`. A whole `sessionContext` write is split the same way: the
 * lease and the worklog's branch and head go to the work state, the rest to the column. Exit: until
 * forge-plugin moves to the 10-status model (plugin-followups.md).
 */
async function writeIssueFields(input: IssueUpdateInput): Promise<IssueFieldsWritten> {
  const { issueId, labelIds, expect, workState, actor } = input;
  const scope = await issueScopeOf(issueId);
  const level = scope ? await dataPolicyOf(scope.projectId) : 'off';
  const updates = scrubIssueText(level, input.updates);
  const changes = input.changes && {
    ...input.changes,
    after: scrubIssueText(level, input.changes.after),
  };

  // the design check reads the project's catalog and the plan checkpoint its gate off the project
  // document: read before the row lock
  const intoBuild = scope && workState?.step && BUILD_STEPS.includes(workState.step) ? scope : null;
  const catalog = intoBuild ? await catalogOf(intoBuild.projectId) : undefined;
  const planGate = intoBuild ? await issueGateOf(intoBuild.projectId, 'plan_approval') : null;
  const designGate = intoBuild ? await issueGateOf(intoBuild.projectId, 'design_record') : null;

  // the box a lease write comes from is stamped on the lease it takes (`run-holder.ts`), and a
  // criteria write past the lock is its holder's (`criteria/late-add.ts`)
  const writer =
    updates.sessionContext === undefined && updates.acceptanceCriteria === undefined
      ? null
      : await callerBoxOf(
          actor.type === 'user' ? actor.id : null,
          actor.type === 'device' ? actor.id : null,
        );

  // a step this write moves is carried on its own `issue.updated`, where it writes one (ISS-1181)
  const stepTold = changes && changes.fields.length > 0 ? ('issue.updated' as const) : undefined;
  let stepMoved = false;
  return db.transaction(async (tx) => {
    const current = await lockComposedSessionContext(tx, issueId);
    if (!current) throw notFound('issue not found');
    if (expect && !sameJson(current.sessionContext, expect.sessionContext)) {
      throw refuse(
        'SESSION_CONTEXT_MISMATCH',
        '`sessionContext` no longer holds the value this write expected — another writer moved it. ' +
          'Re-read the issue, decide whether your claim still stands, and send the write again with the new `expect`.',
        '/expect/sessionContext',
      );
    }

    const columns = { ...updates };
    if (updates.plan !== undefined) {
      const planned = await plannedRevisionFor(tx, issueId, updates.plan as string | null);
      if (planned) Object.assign(columns, planned);
    }
    let tookLease = false;
    if (updates.sessionContext !== undefined) {
      if (!expect) refuseUnreadSessionContextDrop(current.sessionContext, updates.sessionContext);
      const read = splitSessionContext(updates.sessionContext);
      const prior = leaseIn(current.sessionContext);
      if (scope) await refuseNewLeaseHolder(tx, scope, read.lease, prior, writer);
      tookLease = read.lease.present && leaseWriteTakes(prior, read.lease.value, new Date());
      if (tookLease) await refuseHeldTake(tx, issueId, 'a write that takes the lease');
      const held = await readWorkState(tx, issueId);
      const origin = writer
        ? leaseOriginFor(
            {
              lease: prior,
              origin: held && { deviceId: held.leaseDeviceId, tokenId: held.leaseTokenId },
            },
            read.lease.value,
            writer,
          )
        : null;
      columns.sessionContext = read.rest;
      await writeSplitSessionContext(tx, issueId, read, origin);
    }
    let planCheckpointAsked = false;
    if (workState) {
      // a new pattern awaiting its reviewer, a return the issue has not answered, or, where the
      // design_record gate is enforced, a design that is missing or incomplete holds the work at
      // design (Issue lifecycle r15 design-check)
      if (scope && workState.step && BUILD_STEPS.includes(workState.step)) {
        await assertPatternReviewsSettledForIssue(scope.projectId, issueId, tx);
        await assertNoUnansweredReturn(issueId, tx);
        // a write naming the step the work is already at moves nothing, so it asks no design check
        // (a run at build recording its head is not a move into build)
        const from = (await readWorkState(tx, issueId))?.step ?? null;
        if (designGate && from !== workState.step) {
          await assertDesignPasses(
            tx,
            { id: issueId, projectId: scope.projectId },
            designGate,
            catalog,
          );
          planCheckpointAsked = true;
          // the design it now passes may meet a scope another run is building (REQ-36 BC-5): asked
          // where the work starts, never on a move within build, test and release, where the
          // change may already have landed (ISS-843)
          if (!from || !BUILD_STEPS.includes(from)) {
            await refuseScopeHeldForBuild(
              tx,
              { id: issueId, projectId: scope.projectId },
              { from, to: workState.step },
            );
          }
        }
      }
      stepMoved = await writeWorkStateFields(tx, issueId, workState, stepTold);
    }

    const [row] = await tx
      .update(issues)
      .set(columns)
      .where(eq(issues.id, issueId))
      .returning({ id: issues.id });
    if (!row) throw notFound('issue not found');
    // a plan written is planning, whoever wrote it; a write naming its own step says where it is (ISS-951)
    if (
      typeof updates.plan === 'string' &&
      updates.plan.trim() !== '' &&
      workState?.step === undefined
    ) {
      const advanced = await advanceStepOnEvidence(tx, issueId, 'plan_written', stepTold);
      stepMoved ||= advanced !== null;
    }
    // build waits for a plan written against the requirement it delivers (ISS-778), then, where plan
    // approval is enforced, for approved since the plan's last write (REQ-2 BC-4; issue-lifecycle
    // design-check -> in_progress); both asked once this write's own plan is in
    if (planCheckpointAsked && designGate && workState?.step) {
      await refuseUnplannedForBuild(tx, issueId, designGate, workState.step);
    }
    if (planCheckpointAsked && planGate && workState?.step) {
      await refusePlanUnapprovedForBuild(tx, issueId, planGate, workState.step);
    }
    if (updates.acceptanceCriteria !== undefined) {
      await syncCriteriaFromText(
        tx,
        issueId,
        (updates.acceptanceCriteria as string | null) ?? null,
        writer && { actor, box: writer },
      );
    }

    if (labelIds !== undefined) {
      const existing = await tx
        .select({ labelId: issueLabels.labelId })
        .from(issueLabels)
        .where(eq(issueLabels.issueId, issueId));
      const oldSet = new Set(existing.map((r) => r.labelId));
      const newSet = new Set(labelIds.map((l) => l.labelId));

      await tx.delete(issueLabels).where(eq(issueLabels.issueId, issueId));
      if (labelIds.length > 0) {
        await tx
          .insert(issueLabels)
          .values(labelIds.map((l) => ({ issueId, labelId: l.labelId, isPrimary: l.isPrimary })));
      }

      for (const labelId of [...newSet].filter((l) => !oldSet.has(l))) {
        await recordActivityTx(tx, {
          issueId,
          actor,
          action: 'issue.labeled',
          payload: { labelId },
        });
      }
      for (const labelId of [...oldSet].filter((l) => !newSet.has(l))) {
        await recordActivityTx(tx, {
          issueId,
          actor,
          action: 'issue.unlabeled',
          payload: { labelId },
        });
      }
    }

    const [written] = await tx
      .select(ISSUE_READ_COLUMNS)
      .from(issues)
      .where(eq(issues.id, issueId))
      .limit(1);
    if (!written) throw notFound('issue not found');
    const told = tookLease
      ? unrecordedCriteriaWarning({
          id: issueId,
          description: written.description,
          liveCriteria: (await liveRows(tx, issueId)).length,
        })
      : null;
    if (changes && changes.fields.length > 0) {
      await emitEvent(tx, 'issue.updated', {
        issueId,
        projectId: written.projectId,
        actor,
        ...changes,
        ...(stepMoved ? { stepMoved: true as const } : {}),
      });
    }
    return { issue: written, warnings: told ? [told] : [] };
  });
}

/**
 * Locks the row, then reads the composed value in a statement of its own. One statement doing both
 * waits on the lock and then composes the lease from `issue_work_state` as its snapshot saw it
 * before the wait, so a writer queued behind another compared against the value that writer
 * replaced, and both compare-and-sets won.
 */
async function lockComposedSessionContext(
  tx: UpdateTx,
  issueId: string,
): Promise<{ sessionContext: unknown } | null> {
  const locked = (await tx.execute(sql`
    SELECT 1 FROM issues WHERE id = ${issueId} FOR UPDATE
  `)) as unknown as unknown[];
  if (locked.length === 0) return null;
  const rows = (await tx.execute(sql`
    SELECT issue_session_context(i.id, i.session_context) AS session_context
      FROM issues i WHERE i.id = ${issueId}
  `)) as unknown as Array<{ session_context: unknown }>;
  const row = rows[0];
  return row ? { sessionContext: row.session_context ?? null } : null;
}

function leaseIn(context: unknown): unknown {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  return (context as Record<string, unknown>).lease ?? null;
}

/** JSON equality as `jsonb` compares it: key order is not part of the value. */
function sameJson(a: unknown, b: unknown): boolean {
  return stableStringify(a ?? null) === stableStringify(b ?? null);
}

/**
 * A `sessionContext` write replaces the field whole, so one that omits a key the
 * field already holds destroys it — there is no history to read it back from.
 * A caller that sent `expect` read the current value and means the removal, so
 * it passes. One that did not is refused by name, naming the keys it would drop.
 */
function refuseUnreadSessionContextDrop(held: unknown, next: unknown): void {
  if (!held || typeof held !== 'object' || Array.isArray(held)) return;
  const kept = next && typeof next === 'object' && !Array.isArray(next) ? next : {};
  const dropped = Object.keys(held).filter((k) => !(k in (kept as Record<string, unknown>)));
  if (dropped.length === 0) return;
  throw refuse(
    'SESSION_CONTEXT_DROPS_UNREAD_KEYS',
    `this write replaces \`sessionContext\` whole and would remove ${dropped.join(', ')}, ` +
      'which it never read. Read the field, add your key to what is there, and send it back complete — ' +
      'or send `expect: { sessionContext: <what you read> }` to say the removal is deliberate.',
    '/sessionContext',
  );
}
