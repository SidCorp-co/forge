/**
 * Triage (Feedback triage r16 `check` and `decide`; Feedback lifecycle r14 `triage-check`). The
 * triager answers the triage checklist and picks the route, or the short form gives it; triage checks
 * the answers and the route against the target, moves the item to triaged (or declined, the decline
 * act) and writes what carries the route, all in one transaction. The kernel judges the checklist on
 * the edge into triaged, alike at every door; an agent's `feedback_triage` suggestion reaches
 * `triageIn` from its accept, held to the same permission as a direct triage. Who routes is the
 * project's `approvals.triage` (REQ-34 BC-25, ISS-639): on, as it is wherever nothing sets it, a holder
 * of feedback.approve; off, any project writer. A decline is feedback.approve's either way.
 */

import {
  FEEDBACK_SEVERITIES,
  type FeedbackPhase,
  type FeedbackSeverity,
  type FeedbackTriage,
  type FeedbackTriageEffect,
  type FeedbackTriageRoute,
  feedbackKey,
} from '@forge/contracts/feedback';
import { FEEDBACK_MACHINE } from '@forge/contracts/feedback-machine';
import {
  namedCriterionOf,
  triageAnswersOf,
  triageDerivedOf,
  triageRouteOf,
} from '@forge/contracts/feedback-triage';
import { requirementKey } from '@forge/contracts/requirements';
import { SUGGESTION_MACHINE } from '@forge/contracts/suggestion-machine';
import { and, eq, ne, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { feedback, feedbackRouteIssues } from '../db/schema-feedback.js';
import { suggestions } from '../db/schema-suggestions.js';
import { isRefusal, type Refusal } from '../lib/refusal.js';
import { movedRow, transition } from '../lifecycle/index.js';
import {
  type PermissionFacts,
  permissionRefusal,
  requireDeclaredOn,
} from '../permissions/index.js';
import { readRecording } from '../previews/index.js';
import { personGateOf } from '../project-config/index.js';
import { carryAfterTriage } from './carry-files.js';
import { feedbackTriageRecord } from './checklist-record.js';
import { keepTriageAsCorrection } from './correction.js';
import { phaseOfRow } from './list-read.js';
import {
  type FeedbackActor,
  type Row,
  rowIn,
  type TargetRequirement,
  targetRequirementOf,
} from './read.js';
import { standingReplyOf } from './reply.js';
import { answerAddressRefusal } from './reply-rules.js';
import { duplicateNotice, tellReporters } from './reporter-notices.js';
import { reportersOf, tellStepToReporters, withBell } from './reporters.js';
import { NO_ROUTE, writeRouteIn } from './route-write.js';
import {
  carriersNamed,
  contractUnnamedRefusal,
  decideActRefusal,
  type Replan,
  refusal,
  routeRuleRefusal,
  routeShapeRefusal,
  triagePhaseRefusal,
  triageShapeOf,
} from './rules.js';
import {
  answer,
  closeClarification,
  decide,
  declineIn,
  type FeedbackChannel,
  type FeedbackOutcome,
  feedbackKernelActor,
  inTx,
  lockFeedback,
  NOT_SNOOZED,
  roleFacts,
} from './service.js';
import {
  answersShapeRefusal,
  criterionFitRefusal,
  criterionTextRefusal,
  type FoundCriterion,
  judgeRetriage,
  reproductionRefusal,
  shortFormRouteRefusal,
} from './triage-checklist.js';
import { secondIssueRefusal, unchangedTriageRefusal } from './triage-unchanged.js';

/**
 * Who may take the triage `t` sends on `projectId`: a decline asks feedback.approve, and a route what
 * the project's `approvals.triage` asks, the refusal naming that gate and what relaxes it (ISS-639).
 */
async function triageActRefusal(
  projectId: string,
  t: Pick<FeedbackTriage, 'route'>,
): Promise<(facts: PermissionFacts) => Refusal | null> {
  if (t.route === 'decline') return (facts) => decideActRefusal(facts, 'declining feedback');
  const gate = await personGateOf(projectId, 'triage');
  return (facts) => permissionRefusal(facts, gate.permission, gate.act);
}

/** What a triage or a route write did, which its caller announces once the transaction committed. */
interface TriageWritten {
  refusals: Refusal[] | null;
  effect?: FeedbackTriageEffect;
}

/**
 * A triage or a decline of `row` retires every other `feedback_triage` proposal still waiting on
 * it (ISS-832): the item was moved by another act, so a proposal made while it was new would triage
 * it a second time and write a second decision. The proposal being accepted is the act itself. The
 * suggestions module imports feedback, so the move is written through the kernel, not its helpers.
 */
async function retireOtherTriageProposals(
  tx: Tx,
  row: Row,
  actor: FeedbackActor,
  exceptId: string | null,
): Promise<void> {
  const why = `${feedbackKey(row.fbSeq)} was triaged by another act`;
  await transition(tx, SUGGESTION_MACHINE, {
    to: 'stale',
    from: 'proposed',
    set: { decidedAt: new Date(), reason: why },
    where: and(
      eq(suggestions.kind, 'feedback_triage'),
      eq(suggestions.feedbackId, row.id),
      exceptId ? ne(suggestions.id, exceptId) : undefined,
    ),
    reason: why,
    actor: feedbackKernelActor(actor),
    source: 'feedback-triage',
    returning: ['id'],
  });
}

async function declineTriageIn(
  tx: Tx,
  row: Row,
  actor: FeedbackActor,
  note: string | undefined,
): Promise<TriageWritten> {
  await tx.update(feedback).set({ kind: row.kind }).where(eq(feedback.id, row.id));
  const refused = await declineIn(tx, row, actor, note);
  if (refused) return { refusals: [refused] };
  return {
    refusals: null,
    effect: { feedback: feedbackKey(row.fbSeq), route: 'decline', carriers: [] },
  };
}

/**
 * A diagnosis (REQ-41 BC-19) rides the issue route only, and names a recording of this very item
 * that still holds its timeline: the reproduction the cause was read from. Read as the triager,
 * so a recording they may not read is refused as unknown, never trusted.
 */
async function diagnosisRefusal(
  t: FeedbackTriage,
  route: FeedbackTriageRoute,
  row: Row,
  actor: FeedbackActor,
): Promise<Refusal | null> {
  const d = t.diagnosis;
  if (!d) return null;
  if (route !== 'issue') {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      '/diagnosis',
      `a diagnosis is the cause and fix of a reproduced bug, carried by the issue that builds the fix: send it with route issue, not ${route}, or leave it out.${triageShapeOf(route)}`,
    );
  }
  const key = feedbackKey(row.fbSeq);
  let recording: Awaited<ReturnType<typeof readRecording>>;
  try {
    recording = await readRecording(d.recording, actor);
  } catch (err) {
    if (!isRefusal(err)) throw err;
    const why = err.refusals.map((r) => r.detail).join('; ');
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      '/diagnosis/recording',
      `recording ${d.recording} cannot be read as ${key}'s reproduction (${why}): name a recording of ${key}`,
    );
  }
  if (recording.feedbackId !== row.id) {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      '/diagnosis/recording',
      `recording ${d.recording} is a reproduction of another item, not ${key}: name a recording of ${key}`,
    );
  }
  if (recording.state === 'redacted') {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      '/diagnosis/recording',
      `recording ${d.recording} was deleted with ${key}'s reporter data, so it evidences nothing: name a recording that stands`,
    );
  }
  return null;
}

/** What a diagnosis says on the item's history when the triager wrote no note of their own. */
const diagnosisNote = (t: FeedbackTriage): string | null =>
  t.diagnosis ? `Cause: ${t.diagnosis.cause} Fix: ${t.diagnosis.fix}` : null;

type Criterion = Extract<FoundCriterion, { found: true }> & { requirementStatus: string };

/** A `REQ-n BC-m` of this project, as it stands at its requirement's current revision. */
async function criterionIn(
  tx: Tx,
  projectId: string,
  named: { requirement: string; code: string },
): Promise<Criterion | { found: false; awaitingAccept?: string }> {
  const seq = Number(named.requirement.slice('REQ-'.length));
  const rows = (await tx.execute(sql`
    SELECT c.id, r.id AS requirement_id, r.req_seq, r.status
      FROM requirement_criteria c
      JOIN requirements r ON r.id = c.requirement_id
     WHERE r.project_id = ${projectId} AND r.req_seq = ${seq} AND c.code = ${named.code}
       AND r.current_revision IS NOT NULL
       AND c.since_revision <= r.current_revision
       AND (c.retired_revision IS NULL OR c.retired_revision > r.current_revision)
     LIMIT 1
  `)) as unknown as Array<{ id: string; requirement_id: string; req_seq: number; status: string }>;
  const row = rows[0];
  if (!row) {
    // written on a requirement with no accepted revision: said as that, not as "no such criterion"
    const drafted = (await tx.execute(sql`
      SELECT r.req_seq
        FROM requirement_criteria c
        JOIN requirements r ON r.id = c.requirement_id
       WHERE r.project_id = ${projectId} AND r.req_seq = ${seq} AND c.code = ${named.code}
         AND r.current_revision IS NULL AND r.status <> 'dropped'
       LIMIT 1
    `)) as unknown as Array<{ req_seq: number }>;
    const waiting = drafted[0];
    return waiting
      ? { found: false, awaitingAccept: requirementKey(Number(waiting.req_seq)) }
      : { found: false };
  }
  return {
    found: true,
    id: row.id,
    requirementId: row.requirement_id,
    requirementKey: requirementKey(Number(row.req_seq)),
    requirementStatus: row.status,
  };
}

/** The severity the answers give, where it is one; anything else is the checklist's to refuse. */
function severityAnswerOf(answers: unknown): FeedbackSeverity | null {
  const given =
    typeof answers === 'object' && answers !== null
      ? (answers as Record<string, unknown>).severity
      : undefined;
  return (FEEDBACK_SEVERITIES as readonly unknown[]).includes(given)
    ? (given as FeedbackSeverity)
    : null;
}

/**
 * What a re-route of `row` moves from: its route, and for a merge the root it names with whether an
 * issue carries both (REQ-66 BC-3). A root that is no item of the project is the route write's to refuse.
 */
async function replanOf(t: FeedbackTriage, route: FeedbackTriageRoute | undefined, row: Row) {
  const replan: Replan = { from: row.route };
  if (route !== 'duplicate' || !t.duplicateOf) return replan;
  const root = await rowIn(db, row.projectId, t.duplicateOf);
  const shared = (await db.execute(sql`
    SELECT 1 FROM feedback_route_issues mine
      JOIN feedback_route_issues theirs ON theirs.issue_id = mine.issue_id
     WHERE mine.feedback_id = ${row.id} AND theirs.feedback_id = ${root.id}
     LIMIT 1
  `)) as unknown as unknown[];
  return { ...replan, root: { key: feedbackKey(root.fbSeq), sharesCarrier: shared.length > 0 } };
}

/** The checks a triage meets before anything is written: the answers' shape, the route and its carriers. */
async function earlyRefusal(
  t: FeedbackTriage,
  route: FeedbackTriageRoute | undefined,
  row: Row,
  actor: FeedbackActor,
  phase: FeedbackPhase,
): Promise<Refusal | null> {
  return (
    triagePhaseRefusal(phase, route, await replanOf(t, route, row)) ??
    answersShapeRefusal(t.route, t.answers) ??
    criterionTextRefusal(t.answers) ??
    reproductionRefusal(t.answers) ??
    shortFormRouteRefusal(row.kind, t.answers, t.route) ??
    (route ? routeShapeRefusal(t, route) : null) ??
    (route ? await diagnosisRefusal(t, route, row, actor) : null)
  );
}

/**
 * The criterion the answers name, checked against the item: the requirement it is about is its
 * target's, else the criterion's, which the issue route then files the issue against.
 */
async function criterionAndTarget(
  tx: Tx,
  row: Row,
  answers: unknown,
): Promise<
  { refusal: Refusal } | { criterion: Criterion | null; target: TargetRequirement | null }
> {
  const own = await targetRequirementOf(tx, row);
  const named = namedCriterionOf(answers);
  if (!named) return { criterion: null, target: own };
  const found = await criterionIn(tx, row.projectId, named);
  const misfit = criterionFitRefusal(named, found, {
    key: feedbackKey(row.fbSeq),
    requirement: own,
  });
  if (misfit) return { refusal: misfit };
  const criterion = found as Criterion;
  return {
    criterion,
    target: own ?? {
      id: criterion.requirementId,
      key: criterion.requirementKey,
      status: criterion.requirementStatus,
    },
  };
}

/**
 * Triage inside the caller's transaction: the answers and the route are checked against the target,
 * the item moves to triaged through its checklist (or declined, the decline act), and what carries
 * the route is written in the same act.
 */
export async function triageIn(
  tx: Tx,
  input: {
    projectId: string;
    row: Row;
    triage: FeedbackTriage;
    actor: FeedbackActor;
    channel: FeedbackChannel;
    fromSuggestionId?: string | null;
  },
): Promise<TriageWritten> {
  const { projectId, triage: t, actor } = input;
  const fromSuggestionId = input.fromSuggestionId ?? null;
  const refusalOf = await triageActRefusal(projectId, t);
  const forbidden = refusalOf(await roleFacts(actor, projectId));
  if (forbidden) return { refusals: [forbidden] };
  await lockFeedback(tx, projectId);
  const kind = t.kind ?? input.row.kind;
  const route: FeedbackTriageRoute | undefined =
    t.route === 'decline' ? 'decline' : triageRouteOf({ kind, route: t.route, answers: t.answers });
  const phase = await phaseOfRow(projectId, input.row);
  const early = await earlyRefusal(t, route, { ...input.row, kind }, actor, phase);
  if (early) return { refusals: [early] };
  // the route and carriers the item already stands on move nothing and would move its `since` (ISS-833)
  const unchanged = await unchangedTriageRefusal(tx, input.row, { ...t, kind });
  if (unchanged) return { refusals: [unchanged] };
  const second = await secondIssueRefusal(tx, input.row, { ...t, kind });
  if (second) return { refusals: [second] };
  // an answer to a reopened item names the reopen or reply it answers, read under this lock (REQ-47 BC-13)
  const standing = await standingReplyOf(tx, input.row);
  const unaddressed = answerAddressRefusal(
    feedbackKey(input.row.fbSeq),
    route,
    t.inReplyTo,
    standing,
  );
  if (unaddressed) return { refusals: [unaddressed] };
  if (route === 'decline') {
    const declined = await declineTriageIn(tx, { ...input.row, kind }, actor, t.note);
    if (!declined.refusals)
      await retireOtherTriageProposals(tx, input.row, actor, fromSuggestionId);
    return declined;
  }
  const read = await criterionAndTarget(tx, { ...input.row, kind }, t.answers);
  if ('refusal' in read) return { refusals: [read.refusal] };
  const { criterion, target } = read;
  const row: Row = {
    ...input.row,
    kind,
    severity: severityAnswerOf(t.answers) ?? input.row.severity,
    violatedCriterionId: criterion?.id ?? null,
  };
  const rule = route
    ? routeRuleRefusal(route, {
        kind: row.kind,
        targetRequirement: target,
        suggestion: null,
        routedRequirement: null,
      })
    : null;
  if (rule) return { refusals: [rule] };
  // before anything is filed or written: a row naming no contract version cannot take the issue route
  const unnamed = route === 'issue' ? contractUnnamedRefusal(row) : null;
  if (unnamed) return { refusals: [unnamed] };
  await tx
    .update(feedback)
    .set({
      kind: row.kind,
      severity: row.severity,
      violatedCriterionId: row.violatedCriterionId,
      route: null,
      ...NO_ROUTE,
      ...NOT_SNOOZED,
      resolvedSeenAt: null,
      updatedAt: new Date(),
    })
    .where(eq(feedback.id, row.id));
  await tx.delete(feedbackRouteIssues).where(eq(feedbackRouteIssues.feedbackId, row.id));
  // the route the triager sent is theirs; the one the short form gives is recorded as derived
  const sent = t.route === 'decline' ? undefined : t.route;
  const answers = triageAnswersOf({ route: sent, answers: t.answers });
  const derived = triageDerivedOf({ kind, route: sent, answers: t.answers });
  const firstTriage = row.status !== 'triaged';
  if (firstTriage) {
    const moved = await transition(tx, FEEDBACK_MACHINE, {
      to: 'triaged',
      expect: row.status,
      where: eq(feedback.id, row.id),
      actor: feedbackKernelActor(actor),
      source: 'feedback-triage',
      checklist: {
        answers,
        derived,
        record: ({ tx: lockTx }) => feedbackTriageRecord(lockTx, row.id),
      },
      returning: ['id'],
    });
    movedRow(moved);
  } else {
    const judged = judgeRetriage(answers, await feedbackTriageRecord(tx, row.id), derived);
    if ('refusals' in judged) return { refusals: judged.refusals };
  }
  // the checklist asks the route, so a triage that reaches here has one
  if (route === undefined)
    throw new Error(`feedback triage: ${row.id} passed its checklist with no route`);
  // an issue route naming no existing issue files a draft in the same act (feedback-triage r4 `issue`)
  const routed = { ...t, route };
  const write =
    route === 'issue' && carriersNamed(routed).length === 0
      ? { ...routed, createIssue: {} }
      : routed;
  const written = await writeRouteIn(tx, {
    row,
    route,
    write,
    target,
    actor,
    channel: input.channel,
    fromSuggestionId,
    replan: phase === 'planned' && route === 'new_requirement',
  });
  if ('refusals' in written) return { refusals: written.refusals };
  const carriers = written.carriers;
  if (route === 'duplicate') await tellDuplicateReporters(tx, row, carriers[0] ?? '');
  // a triage that moves the item tells its reporters where it went; a re-route moves no step
  else if (firstTriage)
    await tellStepToReporters(tx, row, 'triaged', actor.userId, carriers.join(', ') || null);
  await decide(tx, row, actor, {
    decision: 'triaged',
    route,
    carrier: carriers.length ? carriers.join(', ') : null,
    reason: t.note ?? diagnosisNote(t),
    fromSuggestionId,
    inReplyTo: route === 'answer' ? (standing?.id ?? null) : null,
  });
  await closeClarification(tx, row.id, `routed as ${route}`);
  await retireOtherTriageProposals(tx, row, actor, fromSuggestionId);
  // a first triage onto work keeps the report as its reporter's correction (ISS-867)
  if (firstTriage) await keepTriageAsCorrection(tx, row, route);
  const { warnings } = written;
  return {
    refusals: null,
    effect: {
      feedback: feedbackKey(row.fbSeq),
      route,
      carriers,
      ...(warnings.length ? { warnings } : {}),
    },
  };
}

/** A merged item tells its own reporters and its repeats', once, which item carries their report. */
async function tellDuplicateReporters(tx: Tx, row: Row, original: string) {
  const told = withBell((await reportersOf(tx, row)).filter((r) => r.from === null)).map(
    (r) => r.id,
  );
  await tellReporters(
    tx,
    { projectId: row.projectId, feedbackId: row.id, kind: 'duplicate' },
    told,
    duplicateNotice(feedbackKey(row.fbSeq), row.title, original),
  );
}

/** A holder of feedback.approve acts on one item under the feedback lock, then reads it back. */
export function approvedActOn(
  input: { projectId: string; ref: string; actor: FeedbackActor },
  act: string,
  body: (tx: Tx, row: Row) => Promise<TriageWritten>,
): Promise<FeedbackOutcome> {
  return actOn(input, (facts) => decideActRefusal(facts, act), body);
}

/** Whoever `refusalOf` lets through acts on one item under the feedback lock, then reads it back. */
async function actOn(
  input: { projectId: string; ref: string; actor: FeedbackActor },
  refusalOf: (facts: PermissionFacts) => Refusal | null,
  body: (tx: Tx, row: Row) => Promise<TriageWritten>,
): Promise<FeedbackOutcome> {
  const { projectId, actor } = input;
  await requireDeclaredOn(projectId, actor.userId, 'project.read');
  const forbidden = refusalOf(await roleFacts(actor, projectId));
  if (forbidden) return { ok: false, refusals: [forbidden] };
  const first = await rowIn(db, projectId, input.ref);
  let written: TriageWritten = { refusals: null };
  const refusals = await inTx(async (tx) => {
    await lockFeedback(tx, projectId);
    written = await body(tx, await rowIn(tx, projectId, first.id, true));
    return written.refusals;
  });
  if (refusals) return { ok: false, refusals };
  return answer(projectId, first.id, actor, written.effect ? { effect: written.effect } : {});
}

/** Whoever the project's `approvals.triage` asks picks the route, an agent included (ADR 0007). */
export async function triageFeedback(input: {
  projectId: string;
  ref: string;
  actor: FeedbackActor;
  triage: FeedbackTriage;
  channel: FeedbackChannel;
}): Promise<FeedbackOutcome> {
  const out = await actOn(input, await triageActRefusal(input.projectId, input.triage), (tx, row) =>
    triageIn(tx, { ...input, row }),
  );
  await carryAfterTriage(input.projectId, input.actor.userId, out);
  return out;
}
