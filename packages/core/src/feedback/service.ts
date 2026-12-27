/**
 * Feedback writes (workflows `feedback-lifecycle` rev 2 and `feedback-triage` rev 2). Each runs in
 * one transaction under the project's feedback lock and answers an outcome, refusals named and
 * nothing written. Triage, the case and the route write are `triage.ts`, which reaches the decline
 * act here; attachments and the clarification are `attachments.ts`. Every decision is a
 * `feedback_decisions` row.
 */

import {
  type CreateFeedbackRequest,
  type FeedbackDedup,
  type FeedbackRoute,
  type FeedbackTriageEffect,
  type FeedbackView,
  feedbackKey,
} from '@forge/contracts/feedback';
import { FEEDBACK_MACHINE } from '@forge/contracts/feedback-machine';
import { QUESTION_MACHINE } from '@forge/contracts/question-machine';
import type { NodeRef } from '@forge/contracts/workflow-health';
import type { WrittenLang } from '@forge/contracts/written-lang';
import { and, eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { feedback, feedbackDecisions } from '../db/schema-feedback.js';
import { agentQuestions } from '../db/schema-questions.js';
import { lockXact } from '../lib/advisory-lock.js';
import { dataPolicyOf, storedText } from '../lib/data-egress.js';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { writtenLangFor } from '../lib/written-lang.js';
import { type KernelActor, movedRow, transition } from '../lifecycle/index.js';
import { emitEvent } from '../outbox/index.js';
import { masterFactsOf, requireDeclaredOn } from '../permissions/index.js';
import { designNodesIn, nodeRefRefusal } from '../workflows/index.js';
import { keepDeclineAsCorrection } from './correction.js';
import { embedFeedbackLater, filingDuplicateCheck } from './embeddings.js';
import { voidQuestionsOnDecline } from './leave-questions.js';
import { linkedOf, phaseIn, phaseOfRow } from './list-read.js';
import { addOccurrenceIn } from './occurrences.js';
import { detailAs, type FeedbackActor, type Row, rowIn } from './read.js';
import { isRefusal, resolveTarget } from './refs.js';
import { declinedNotice, tellReporters } from './reporter-notices.js';
import { reportersOf, tellStepToReporters, withBell } from './reporters.js';
import {
  decideActRefusal,
  declineRefusal,
  personalActRefusal,
  redactedRefusal,
  reopenRefusal,
  targetCountRefusal,
} from './rules.js';
import { shippedFailingIn } from './shipped-held.js';
import { openItemOf } from './signal-item.js';
import { submitDedupKey, submitKeyRefusal } from './submit-key.js';
import { agentEvidenceRefusal } from './verb-rules.js';
import { verifyAskRefusal, verifyRefusal } from './verify-rules.js';

export type FeedbackOutcome =
  | {
      ok: true;
      feedback: FeedbackView;
      created?: boolean;
      repeat?: boolean;
      duplicateCheck?: FeedbackDedup;
      effect?: FeedbackTriageEffect;
    }
  | { ok: false; refusals: Refusal[] };

/** The transport a write came through, recorded on an issue a triage files. */
export type FeedbackChannel = 'web' | 'mcp';

export async function inTx(
  body: (tx: Tx) => Promise<Refusal[] | null | undefined>,
): Promise<Refusal[] | null> {
  try {
    return await db.transaction(async (tx) => {
      const refusals = await body(tx);
      if (refusals?.length) throw new RefusalError(refusals, 'FEEDBACK_REFUSED');
      return null;
    });
  } catch (err) {
    if (err instanceof RefusalError) return [...err.refusals];
    throw err;
  }
}

/** Serialises every feedback write of a project, which also orders the FB-n it allocates. */
export async function lockFeedback(tx: Tx, projectId: string): Promise<void> {
  await lockXact(tx, 'feedback', projectId);
}

export async function answer(
  projectId: string,
  id: string,
  viewer: FeedbackActor,
  extra: {
    created?: boolean;
    repeat?: boolean;
    duplicateCheck?: FeedbackDedup;
    effect?: FeedbackTriageEffect;
  } = {},
): Promise<FeedbackOutcome> {
  return { ok: true, feedback: await detailAs(viewer, projectId, id), ...extra };
}

/** The actor's facts, with what the project's master holds outside strict (REQ-79 r6 BC-11). */
export const roleFacts = (actor: FeedbackActor, projectId: string) =>
  masterFactsOf(actor.userId, projectId, actor.agency);

export async function decide(
  tx: Tx,
  row: Row,
  /** `'system'` is a decision Forge took itself, which has no person to name. */
  actor: FeedbackActor | 'system',
  d: {
    decision: typeof feedbackDecisions.$inferInsert.decision;
    route?: FeedbackRoute | null;
    carrier?: string | null;
    reason?: string | null;
    fromSuggestionId?: string | null;
    /** An answer's: the reopen or reply of this item it answers (REQ-47 BC-13). */
    inReplyTo?: string | null;
  },
) {
  const said = d.reason?.trim();
  // A reason is free text a person typed about the item; a sensitive project scrubs it like the body.
  const reason = said ? storedText(await dataPolicyOf(row.projectId), said).text : null;
  await tx.insert(feedbackDecisions).values({
    projectId: row.projectId,
    feedbackId: row.id,
    decision: d.decision,
    route: d.route ?? null,
    carrier: d.carrier ?? null,
    reason,
    decidedBy: actor === 'system' ? null : actor.userId,
    decidedAgency: actor === 'system' ? 'system' : actor.agency,
    fromSuggestionId: d.fromSuggestionId ?? null,
    inReplyTo: d.inReplyTo ?? null,
  });
  // every open view of the item reads it again: a triage the master made left the Feedback list, its
  // peek and its grouping on "You triage it" while the item read triaged (ISS-1131, FB-568)
  await emitEvent(tx, 'decision.settled', {
    projectId: row.projectId,
    act: `feedback.${d.decision}`,
    subject: feedbackKey(row.fbSeq),
  });
}

// a route picked closes the assistant's open clarification (feedback-lifecycle new -> triaged)
export async function closeClarification(tx: Tx, feedbackId: string, why: string) {
  await transition(tx, QUESTION_MACHINE, {
    to: 'void',
    from: 'open',
    set: { voidReason: why, endedBy: 'feedback', endedReason: why, updatedAt: new Date() },
    where: eq(agentQuestions.feedbackId, feedbackId),
    reason: why,
    actor: { type: 'system' },
    source: 'feedback',
    returning: ['id'],
  });
}

/** Lifts a snooze: written by every act that moves an item off New, since a snooze holds only there (feedback_snooze_chk). */
export const NOT_SNOOZED = { snoozedUntil: null, snoozeReason: null } as const;

/** Lifts a confirm wait (ISS-902): written by the verify or reopen it waited for, so no stale wait outlives it. */
export const NO_CONFIRM_WAIT = {
  confirmWaitUntil: null,
  confirmWaitOn: null,
  confirmWaitReason: null,
  confirmWaitSetAt: null,
  confirmWaitSetBy: null,
  confirmWaitRid: null,
  confirmWaitThread: null,
  confirmWaitMetAt: null,
  confirmWaitMetBy: null,
} as const;

type NewFeedback = Omit<typeof feedback.$inferInsert, 'fbSeq'>;

export function feedbackKernelActor(actor: FeedbackActor): KernelActor {
  return { type: 'user', id: actor.userId, agency: actor.agency };
}

export async function insertFeedbackIn(tx: Tx, values: NewFeedback): Promise<string> {
  const [{ next } = { next: 1 }] = await tx
    .select({ next: sql<number>`coalesce(max(${feedback.fbSeq}), 0)::int + 1` })
    .from(feedback)
    .where(eq(feedback.projectId, values.projectId));
  const [row] = await tx
    .insert(feedback)
    .values({ ...values, fbSeq: next })
    .returning({ id: feedback.id, severity: feedback.severity });
  if (!row) throw new Error('feedback: the insert returned no row');
  await emitEvent(tx, 'feedback.filed', {
    projectId: values.projectId,
    feedbackId: row.id,
    severity: row.severity,
  });
  return row.id;
}

/** An endpoint target's three columns, all set or all null (`feedback_endpoint_target_chk`). */
export const endpointColumns = (
  endpoint: { contractSlug: string; contractVersion: string; element: string } | null,
) => ({
  endpointContractSlug: endpoint?.contractSlug ?? null,
  endpointContractVersion: endpoint?.contractVersion ?? null,
  endpointElement: endpoint?.element ?? null,
});

/** A workflow node's columns, checked against that workflow's design; a node without a workflow is refused. */
export async function nodeColumns(
  projectId: string,
  workflowId: string | null,
  node: NodeRef | undefined,
): Promise<{ columns: Partial<NewFeedback> } | { refusal: Refusal }> {
  if (!node) return { columns: {} };
  if (!workflowId) {
    return {
      refusal: {
        code: 'FEEDBACK_NODE_NEEDS_WORKFLOW',
        path: '/node',
        detail:
          'a node names a step or edge of a workflow; send it with a workflow target, or drop it',
      },
    };
  }
  const nodes = await designNodesIn(db, projectId, workflowId);
  const wrong = nodes ? nodeRefRefusal(nodes, node, '/node') : null;
  if (wrong) return { refusal: wrong };
  return {
    columns:
      'step' in node
        ? { stepId: node.step }
        : { edgeFrom: node.edge.from, edgeTo: node.edge.to, edgeLabel: node.edge.label ?? null },
  };
}

export async function preparedFeedback(
  projectId: string,
  actor: FeedbackActor,
  request: CreateFeedbackRequest,
  /** The language of text copied from another row, which is that row's and never the copier's. */
  copiedLang?: { writtenLang: WrittenLang | null },
): Promise<{ ok: true; values: NewFeedback } | { ok: false; refusals: Refusal[] }> {
  const count = targetCountRefusal(request, request.whereSeen);
  if (count) return { ok: false, refusals: [count] };
  const target = await resolveTarget(projectId, request, actor.userId);
  if (isRefusal(target)) return { ok: false, refusals: [target] };
  const node = await nodeColumns(projectId, target.workflowId, request.node);
  if ('refusal' in node) return { ok: false, refusals: [node.refusal] };
  const level = await dataPolicyOf(projectId);
  const title = storedText(level, request.title.trim());
  const body = request.body?.trim() ? storedText(level, request.body) : null;
  const seen = target.screen ?? (request.whereSeen?.trim() || null);
  const whereSeen = seen ? storedText(level, seen) : null;
  return {
    ok: true,
    values: {
      projectId,
      kind: request.kind,
      severity: request.severity ?? 'medium',
      title: title.text,
      body: body?.text ?? null,
      whereSeen: whereSeen?.text ?? null,
      requirementId: target.requirementId,
      issueId: target.issueId,
      releaseRunId: target.releaseRunId,
      workflowId: target.workflowId,
      ...endpointColumns(target.endpoint),
      mockupId: target.mockupId,
      ...node.columns,
      reportedBy: actor.userId,
      reporterAgency: actor.agency,
      scrubbed: title.scrubbed,
      redactions: title.redactions + (body?.redactions ?? 0) + (whereSeen?.redactions ?? 0),
      writtenLang:
        request.writtenLang ??
        (copiedLang
          ? copiedLang.writtenLang
          : await writtenLangFor(
              actor,
              projectId,
              null,
              undefined,
              [title.text, body?.text].join('\n'),
            )),
    },
  };
}

export async function createFeedback(input: {
  projectId: string;
  actor: FeedbackActor;
  request: CreateFeedbackRequest;
  /** E3's seam (ISS-61): a filer naming a key gets the one item already filed under it. */
  dedupKey?: string | undefined;
}): Promise<FeedbackOutcome> {
  await requireDeclaredOn(input.projectId, input.actor.userId, 'project.write');
  const filed = await fileFeedback(input);
  if (!filed.ok) return filed;
  const duplicateCheck = await filingDuplicateCheck(input.projectId, filed.id, filed.embedding);
  return answer(input.projectId, filed.id, input.actor, {
    created: filed.created,
    duplicateCheck,
    ...(!filed.created && input.request.submitKey ? { repeat: true } : {}),
  });
}

const ownProject = (projectId: string) => ({
  projectId,
  issueId: null,
  runId: null,
  clientVersion: null,
});

/**
 * The one filing every door runs once it has decided the actor may file: the value check, the
 * dedup and the insert under the project's feedback lock. A person's door decides by
 * `project.write`; a product server's key (`server-key-door.ts`) by the key itself.
 */
export async function fileFeedback(input: {
  projectId: string;
  actor: FeedbackActor;
  request: CreateFeedbackRequest;
  dedupKey?: string | undefined;
}): Promise<
  | { ok: true; id: string; created: boolean; embedding: Promise<void> }
  | { ok: false; refusals: Refusal[] }
> {
  const { projectId, actor, request } = input;
  const prepared = await preparedFeedback(projectId, actor, request);
  if (!prepared.ok) return prepared;
  const { submitKey } = request;
  const dedupKey =
    input.dedupKey ?? (submitKey ? submitDedupKey(actor.userId, submitKey) : undefined);
  let id = '';
  let created = true;
  const refusals = await inTx(async (tx) => {
    await lockFeedback(tx, projectId);
    if (dedupKey) {
      const [twin] = await tx
        .select()
        .from(feedback)
        .where(and(eq(feedback.projectId, projectId), eq(feedback.dedupKey, dedupKey)));
      if (twin) {
        const reused = submitKey ? submitKeyRefusal(submitKey, twin, prepared.values) : null;
        if (reused) return [reused];
        id = twin.id;
        created = false;
        return null;
      }
    }
    const { signalKey } = request;
    const open = signalKey ? await openItemOf(tx, projectId, signalKey) : null;
    if (open) {
      id = open.id;
      created = false;
    } else {
      id = await insertFeedbackIn(tx, {
        ...prepared.values,
        dedupKey: dedupKey ?? null,
        ...(signalKey ? { signalKey } : {}),
      });
    }
    if (signalKey) await addOccurrenceIn(tx, id, actor, ownProject(projectId));
    return null;
  });
  if (refusals) return { ok: false, refusals };
  const embedding = created ? embedFeedbackLater(id) : Promise.resolve();
  return { ok: true, id, created, embedding };
}

/** The decline act, reached from triage's decline route: the reason the reporter reads, a decision row. */
export async function declineIn(
  tx: Tx,
  row: Row,
  actor: FeedbackActor,
  reason: string | undefined,
): Promise<Refusal | null> {
  const refused = declineRefusal(row.status, reason);
  if (refused) return refused;
  const moved = await transition(tx, FEEDBACK_MACHINE, {
    to: 'declined',
    expect: row.status,
    set: { ...NOT_SNOOZED, updatedAt: new Date() },
    where: eq(feedback.id, row.id),
    reason: reason ?? null,
    actor: feedbackKernelActor(actor),
    source: 'feedback',
    returning: ['id'],
  });
  movedRow(moved);
  await decide(tx, row, actor, { decision: 'declined', reason: reason ?? null });
  await keepDeclineAsCorrection(tx, row, actor, reason);
  await voidQuestionsOnDecline(tx, row, actor, reason ?? null);
  // one notice naming the reason, to every reporter with a bell: the item's own and each merged into it
  const told = withBell(await reportersOf(tx, row)).map((r) => r.id);
  await tellReporters(
    tx,
    { projectId: row.projectId, feedbackId: row.id, kind: 'declined' },
    told,
    declinedNotice(feedbackKey(row.fbSeq), row.title, reason ?? ''),
  );
  return null;
}

async function personalAct(
  input: { projectId: string; ref: string; actor: FeedbackActor; note: string | undefined },
  act: 'verified' | 'reopened',
): Promise<FeedbackOutcome> {
  const { projectId, actor } = input;
  await requireDeclaredOn(projectId, actor.userId, 'project.read');
  const first = await rowIn(db, projectId, input.ref);
  const forbidden = personalActRefusal(
    await roleFacts(actor, projectId),
    act,
    actor.userId === first.reportedBy,
  );
  if (forbidden) return { ok: false, refusals: [forbidden] };
  const refusals = await inTx(async (tx) => {
    await lockFeedback(tx, projectId);
    const row = await rowIn(tx, projectId, first.id, true);
    const refused = await personalActIn(tx, row, actor, act, input.note);
    return refused ? [refused] : null;
  });
  if (refusals) return { ok: false, refusals };
  return answer(projectId, first.id, actor);
}

/**
 * The verify or reopen of a locked row in `tx`, refused by its phase rule: the reporter's own, or a
 * holder's on their behalf (`personalActRefusal` is the caller's).
 */
export async function personalActIn(
  tx: Tx,
  row: Row,
  actor: FeedbackActor,
  act: 'verified' | 'reopened',
  note: string | undefined,
): Promise<Refusal | null> {
  const linked = await linkedOf(row.projectId, [row]);
  const phase = phaseIn(row, linked);
  const refused =
    (act === 'verified'
      ? verifyRefusal(phase, shippedFailingIn(row, linked))
      : reopenRefusal(phase, note)) ?? agentEvidenceRefusal(actor.agency, act, note);
  if (refused) return refused;
  const moved = await transition(tx, FEEDBACK_MACHINE, {
    to: act,
    expect: row.status,
    set: { ...NO_CONFIRM_WAIT, resolvedSeenAt: null, updatedAt: new Date() },
    where: eq(feedback.id, row.id),
    reason: note?.trim() || null,
    actor: feedbackKernelActor(actor),
    source: 'feedback',
    returning: ['id'],
  });
  movedRow(moved);
  const onBehalf = actor.userId === row.reportedBy ? null : 'on behalf of the reporter';
  await decide(tx, row, actor, {
    decision: act,
    reason:
      [note?.trim(), act === 'verified' ? onBehalf : null].filter(Boolean).join(' · ') || null,
  });
  await emitEvent(tx, 'feedback.verifySettled', {
    projectId: row.projectId,
    feedbackId: row.id,
    key: feedbackKey(row.fbSeq),
    decision: act,
  });
  // a triager's verify or reopen tells the reporters; their own tells nobody
  await tellStepToReporters(tx, row, act, actor.userId);
  return null;
}

/**
 * feedback-triage `verify-ask`: a holder of feedback.approve sends a resolved item to its reporter,
 * whose bell then holds the ask until the item is verified or reopened.
 */
export async function askReporterToVerify(input: {
  projectId: string;
  ref: string;
  actor: FeedbackActor;
}): Promise<FeedbackOutcome> {
  const { projectId, actor } = input;
  await requireDeclaredOn(projectId, actor.userId, 'project.read');
  const forbidden = decideActRefusal(
    await roleFacts(actor, projectId),
    'asking the reporter to verify',
  );
  if (forbidden) return { ok: false, refusals: [forbidden] };
  const first = await rowIn(db, projectId, input.ref);
  const refusals = await inTx(async (tx) => {
    await lockFeedback(tx, projectId);
    const row = await rowIn(tx, projectId, first.id, true);
    const refused =
      verifyAskRefusal(await phaseOfRow(projectId, row), row.reportedBy === actor.userId) ??
      redactedRefusal(row.redactedAt);
    if (refused) return [refused];
    await emitEvent(tx, 'feedback.verifyAsked', {
      projectId,
      feedbackId: row.id,
      key: feedbackKey(row.fbSeq),
      title: row.title,
      reporter: row.reportedBy,
    });
    return null;
  });
  if (refusals) return { ok: false, refusals };
  return answer(projectId, first.id, actor);
}

/** The reporter confirms the fix, or anyone on the project (`project.read`) on their behalf; never automatic. */
export const verifyFeedback = (input: {
  projectId: string;
  ref: string;
  actor: FeedbackActor;
  note?: string | undefined;
}) => personalAct({ ...input, note: input.note }, 'verified');

/** The reporter says the fix does not answer it, with the reason; it goes back to triage. Anyone else needs feedback.approve. */
export const reopenFeedback = (input: {
  projectId: string;
  ref: string;
  actor: FeedbackActor;
  reason: string | undefined;
}) => personalAct({ ...input, note: input.reason }, 'reopened');
