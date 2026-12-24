import { REQUIREMENT_READY_CHECKLIST } from '@forge/contracts/checklist-registry';
import { checklistRefusals, evaluateChecklist } from '@forge/contracts/checklists';
import { REQUIREMENT_MACHINE } from '@forge/contracts/requirement-machine';
import {
  type BaselineReadiness,
  isAgreedStatus,
  requirementKey,
} from '@forge/contracts/requirements';
import { eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import {
  type RequirementStatus,
  type RevisionState,
  requirementBaselines,
  requirementRevisions,
  requirements,
} from '../db/schema-requirements.js';
import { gateRefusals } from '../lib/gated.js';
import { movedRow, transition } from '../lifecycle/index.js';
import { emitEvent } from '../outbox/index.js';
import { gateOf, personGateOf } from '../project-config/index.js';
import { signoffReasonRefusal } from './acceptance-rules.js';
import { linkedContracts, writePinsIn } from './baselines.js';
import {
  readyAnswersOf,
  readyFactsAt,
  readyFactsIn,
  requirementReadyRecord,
} from './checklist-record.js';
import { accepterColumns, agreerColumns, type DeclaredAccepter } from './declared-accepter.js';
import { requirementDependents } from './dependents.js';
import { embedRequirementHeadLater } from './embeddings.js';
import {
  fileUndecidedDuplicates,
  type NearDuplicate,
  nearDuplicateRefusal,
  nearDuplicatesOf,
} from './near-duplicate.js';
import { linkedDesigns, type RequirementActor, rowIn, signerRefusal } from './read.js';
import {
  agreeRefusals,
  baselineReadiness,
  deferredRefusal,
  droppedRefusal,
  type LinkedDesign,
  type RequirementRefusal,
  staleBaseRefusal,
  stateRefusal,
} from './rules.js';
import {
  answer,
  inTx,
  lockRequirements,
  type RequirementOutcome,
  requirementKernelActor,
  revisionIn,
  revisionWhere,
  voidsItsDecisions,
} from './write-tx.js';

/** The requirement-ready checklist read for `revision`, the head-to-be of an agreed requirement. */
export async function readyRefusalsAt(
  tx: Tx,
  row: { id: string; reqSeq: number; projectId: string },
  revision: number,
): Promise<RequirementRefusal[]> {
  const facts = await readyFactsAt(tx, row.id, requirementKey(row.reqSeq), revision, 'proposed');
  const ready = evaluateChecklist(REQUIREMENT_READY_CHECKLIST, {
    given: {},
    record: readyAnswersOf(facts),
  });
  if (ready.complete) return [];
  // the ready checklist is gate `requirement_ready`: where the project's profile has it advise, its
  // gaps let the accept through, as the kernel lets the agree through (REQ-76 BC-5)
  const gate = await gateOf(row.projectId, 'requirement_ready');
  return gate.mode === 'enforce' ? gateRefusals(gate, checklistRefusals(ready)) : [];
}

/** Writes the agree's baseline of `revision` and its pins; answers the baseline's seq. */
async function writeBaseline(
  tx: Tx,
  requirementId: string,
  revision: number,
  designs: readonly LinkedDesign[],
  actor: RequirementActor,
  reason: string | null,
  readiness: BaselineReadiness | null = null,
  declared?: DeclaredAccepter,
): Promise<number> {
  const [baseline] = await tx
    .insert(requirementBaselines)
    .values({ requirementId, revision, ...agreerColumns(actor, declared), reason, readiness })
    .returning({ seq: requirementBaselines.seq });
  if (!baseline) throw new Error(`requirements: no baseline row returned for ${requirementId}`);
  await writePinsIn(
    tx,
    { requirementId, revision, seq: baseline.seq },
    designs,
    await linkedContracts(tx, requirementId),
  );
  return baseline.seq;
}

/**
 * The agree, or a re-agree at a new head, is told on the outbox: it wakes the master that owes the
 * breakdown, and it is the act's one report of its move to agreed (REQ-12 BC-18), so the kernel
 * writes no `requirement.transitioned` beside it.
 */
function announceAgreed(
  tx: Tx,
  row: { projectId: string; id: string; reqSeq: number },
  agreed: { revision: number; baselineSeq: number; act: 'requirement.agree' | 'revision.accept' },
) {
  return emitEvent(tx, 'requirement.agreed', {
    projectId: row.projectId,
    requirementId: row.id,
    key: requirementKey(row.reqSeq),
    ...agreed,
    at: new Date().toISOString(),
  });
}

/**
 * A person accepts the proposed revision: it becomes the head and the previous current is
 * superseded. After the agree it must pass every agree guard, and re-baselines in the same write.
 * A speaker a project admin declared by chat identity for `accept` (`declared`, REQ-90 BC-15)
 * accepts it the same way, recorded as that identity: the declaration, read by the caller, stands
 * for the signer, and `actor` is the room's session that makes the move.
 */
export async function acceptRevision(input: {
  projectId: string;
  ref: string;
  actor: RequirementActor;
  revision: number;
  /** The signer's own words, owed (REQ-4 BC-16); on an agreed requirement it is the re-baseline's reason. */
  reason?: string | null | undefined;
  declared?: DeclaredAccepter | undefined;
}): Promise<RequirementOutcome> {
  const { projectId, actor, declared } = input;
  const row = await rowIn(db, projectId, input.ref);
  if (!declared) {
    const gate = await personGateOf(projectId, 'revisions');
    const signer = await signerRefusal(actor, projectId, gate.act, row, gate.permission);
    if (signer) return { ok: false, refusals: [signer] };
  }
  // owed whoever accepts, whatever the gate lets through: the gate says who, never whether why
  const unsaid = signoffReasonRefusal('accept', input.reason);
  if (unsaid) return { ok: false, refusals: [unsaid] };
  const acceptReason = (input.reason ?? '').trim();
  const refusals = await inTx(async (tx) => {
    await lockRequirements(tx, projectId);
    const current = await rowIn(tx, projectId, row.id);
    const target = await revisionIn(tx, current, input.revision);
    const refusal =
      droppedRefusal(
        current.status as RequirementStatus,
        requirementKey(current.reqSeq),
        `accepting revision ${target.revision}`,
      ) ??
      deferredRefusal(current.status as RequirementStatus, 'accepting a revision', '/revision') ??
      stateRefusal(target.revision, target.state as RevisionState, 'proposed') ??
      staleBaseRefusal(target.baseRevision, current.currentRevision);
    if (refusal) return [refusal];
    const rebaseline = isAgreedStatus(current.status);
    const designs = rebaseline ? await linkedDesigns(tx, row.id) : [];
    let readiness: BaselineReadiness | null = null;
    if (rebaseline) {
      const guards = agreeRefusals({
        status: current.status as RequirementStatus,
        named: target.revision,
        head: target.revision,
        headState: 'current',
        designs,
        rebaseline: true,
      });
      if (guards.length) return guards;
      // the accept that re-baselines reads the ready checklist on the new head, as the agree does
      const notReady = await readyRefusalsAt(tx, current, target.revision);
      if (notReady.length) return notReady;
      const { check, near } = await nearDuplicatesOf({
        ...current,
        currentRevision: target.revision,
        alsoDecidedAt: [current.currentRevision],
      });
      // the criteria the accept lets through that no judge can check there stay flagged on the baseline (BC-1)
      const facts = await readyFactsAt(
        tx,
        row.id,
        requirementKey(current.reqSeq),
        target.revision,
        'proposed',
      );
      readiness = baselineReadiness(check, facts.uncheckable);
      const duplicate = nearDuplicateRefusal(
        requirementKey(current.reqSeq),
        near,
        current.currentRevision,
      );
      if (duplicate) return [duplicate];
    }
    if (current.currentRevision !== null) {
      await tx
        .update(requirementRevisions)
        .set({ state: 'superseded' })
        .where(revisionWhere(row.id, current.currentRevision));
    }
    await tx
      .update(requirementRevisions)
      .set({
        state: 'current',
        ...accepterColumns(actor, declared),
        decidedAt: new Date(),
        acceptReason,
      })
      .where(revisionWhere(row.id, target.revision));
    await tx
      .update(requirements)
      // the accepted revision's title becomes the requirement's (ISS-829): a retitle is agreed, never patched
      .set({
        currentRevision: target.revision,
        ...(target.title === null ? {} : { title: target.title }),
        updatedAt: new Date(),
      })
      .where(eq(requirements.id, row.id));
    if (rebaseline) {
      await transition(tx, REQUIREMENT_MACHINE, {
        to: 'agreed',
        from: ['in_delivery', 'delivered', 'accepted'],
        set: { acceptedAt: null },
        where: eq(requirements.id, row.id),
        reason: acceptReason,
        actor: requirementKernelActor(actor),
        afterWrite: voidsItsDecisions('agreed', actor, acceptReason, 'requirements'),
        source: 'requirements',
        reportedBy: 'requirement.agreed',
        returning: ['id'],
      });
      // The baseline records who re-agreed and in their own words; the revision's reason is its
      // author's, already on the revision row.
      const seq = await writeBaseline(
        tx,
        row.id,
        target.revision,
        designs,
        actor,
        acceptReason,
        readiness,
        declared,
      );
      await announceAgreed(tx, row, {
        revision: target.revision,
        baselineSeq: seq,
        act: 'revision.accept',
      });
    }
    await requirementDependents().revised(tx, row.id, target.revision);
    // an accept that re-baselines nothing reports itself (ISS-1053); one that does is its
    // `requirement.agreed`, never both (REQ-12 BC-18, ISS-1181)
    if (!rebaseline) {
      await emitEvent(tx, 'decision.settled', {
        projectId,
        act: 'revision.accept',
        subject: requirementKey(current.reqSeq),
      });
    }
    return null;
  });
  if (!refusals) embedRequirementHeadLater(row.id);
  return answer(projectId, row.id, actor, refusals);
}

/** A person signs the head off: draft → agreed, with a baseline pinning every linked design and contract. */
export async function agreeRequirement(input: {
  projectId: string;
  ref: string;
  actor: RequirementActor;
  revision: number;
  reason?: string | null | undefined;
}): Promise<RequirementOutcome> {
  const { projectId, actor } = input;
  const row = await rowIn(db, projectId, input.ref);
  const gate = await personGateOf(projectId, 'agree');
  const signer = await signerRefusal(actor, projectId, gate.act, row, gate.permission);
  if (signer) return { ok: false, refusals: [signer] };
  const unsaid = signoffReasonRefusal('agree', input.reason);
  if (unsaid) return { ok: false, refusals: [unsaid] };
  let undecided: { near: NearDuplicate[]; currentRevision: number | null } | null = null;
  const refusals = await inTx(async (tx) => {
    await lockRequirements(tx, projectId);
    const current = await rowIn(tx, projectId, row.id);
    const head =
      current.currentRevision === null
        ? null
        : await revisionIn(tx, current, current.currentRevision);
    const deferred = deferredRefusal(
      current.status as RequirementStatus,
      'agreeing it',
      '/revision',
    );
    if (deferred) return [deferred];
    const designs = await linkedDesigns(tx, row.id);
    const guards = agreeRefusals({
      status: current.status as RequirementStatus,
      named: input.revision,
      head: current.currentRevision,
      headState: (head?.state as RevisionState | undefined) ?? null,
      designs,
      rebaseline: false,
    });
    if (guards.length) return guards;
    const { check, near } = await nearDuplicatesOf(current);
    // where the ready gate advises, an agree with an uncheckable criterion passes: the baseline keeps
    // which criterion and why, and the baseline rides the answer, so the agreeing person is told (BC-1)
    const readiness = baselineReadiness(check, (await readyFactsIn(tx, row.id)).uncheckable);
    const duplicate = nearDuplicateRefusal(requirementKey(current.reqSeq), near);
    if (duplicate) {
      undecided = { near, currentRevision: current.currentRevision };
      return [duplicate];
    }
    const seq = await writeBaseline(
      tx,
      row.id,
      input.revision,
      designs,
      actor,
      input.reason?.trim() || null,
      readiness,
    );
    const agreed = await transition(tx, REQUIREMENT_MACHINE, {
      to: 'agreed',
      expect: 'draft',
      set: { updatedAt: new Date() },
      where: eq(requirements.id, row.id),
      reason: input.reason?.trim() || null,
      actor: requirementKernelActor(actor),
      afterWrite: voidsItsDecisions('agreed', actor, input.reason?.trim() || null, 'requirements'),
      source: 'requirements',
      reportedBy: 'requirement.agreed',
      returning: ['id'],
      // the ready checklist (Requirement lifecycle r15 ready_check), judged by the kernel
      checklist: {
        record: ({ tx: moveTx, row: moved }) => requirementReadyRecord(moveTx, moved.id),
      },
    });
    movedRow(agreed);
    await announceAgreed(tx, row, {
      revision: input.revision,
      baselineSeq: seq,
      act: 'requirement.agree',
    });
    return null;
  });
  const held = undecided as { near: NearDuplicate[]; currentRevision: number | null } | null;
  if (held) {
    // filed after the refusal rolled the agree back, so the suggestion outlives it
    const near = await fileUndecidedDuplicates(
      { id: row.id, projectId, currentRevision: held.currentRevision },
      actor,
      held.near,
      requirementDependents().proposeDuplicate,
    );
    const named = nearDuplicateRefusal(requirementKey(row.reqSeq), near);
    return answer(projectId, row.id, actor, named ? [named] : refusals);
  }
  return answer(projectId, row.id, actor, refusals);
}
