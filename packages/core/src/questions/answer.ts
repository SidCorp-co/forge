// Answering a question: who may, with what, and what the answer resumes.

import type { PersonVia } from '@forge/contracts/ecosystem';
import type { ActorAgency } from '@forge/contracts/permissions';
import { QUESTION_MACHINE } from '@forge/contracts/question-machine';
import type { AnswerCredential, AnswerHold, WaitsOnParty } from '@forge/contracts/questions';
import { isStewardDecisionQuestion, stewardDecisionOf } from '@forge/contracts/steward';
import { and, eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues } from '../db/schema.js';
import {
  agentQuestions,
  isChoiceStep,
  type QuestionOption,
  type QuestionStep,
} from '../db/schema-questions.js';
import { issueDisplayIds, writeIssueRelations } from '../issues/index.js';
import { transition } from '../lifecycle/index.js';
import { notFound } from '../middleware/route-errors.js';
import { emitEvent } from '../outbox/index.js';
import {
  holds,
  type PermissionFacts,
  requireDeclaredOr,
  requireHeld,
} from '../permissions/index.js';
import { recordOnRequirement } from './answer-decision.js';
import { recordAnswerOnIssue } from './answer-record.js';
import type { AnswerSourceRecord } from './answer-source.js';
import { carryStewardDecision, decideChannelGate, type StewardDecisionAnswer } from './ports.js';
import { answeredBody, optionPermission, refuseQuestion, view } from './write.js';

/** An option, with the words it is answered in where it takes them (`takesText`, ISS-826); or a free answer. */
export type GivenAnswer =
  | { kind: 'option'; optionId: string; text?: string }
  | { kind: 'text'; text: string }
  | { kind: 'decline'; reason: string }
  | { kind: 'keep' };

/** What the answerer says the issue still waits on; `blockedBy` is an issue uuid of the question's project. */
export type StillWaits = { reason: string; blockedBy?: string; waitsOn?: WaitsOnParty };

export type AnswerInput = {
  questionId: string;
  answer: GivenAnswer;
  /** The round the answerer was looking at. Never defaulted to the current one. */
  round: number;
  by: string;
  /** Recorded on the move; who may answer is `facts`'s. */
  agency: ActorAgency;
  facts: PermissionFacts;
  askedReporter?: boolean;
  note?: string;
  /** The door the answerer came through, which a channel gate records as the decider's via. */
  via: PersonVia;
  /** The token the answer arrived on, recorded on the round; absent for a session or a room. */
  answeredWith?: AnswerCredential;
  /** The recorded decision an agent's answer carried to a question that is a person's (ISS-1985). */
  source?: AnswerSourceRecord;
  /** The answer does not release the issue: it still waits on this (ISS-257). */
  stillWaits?: StillWaits;
};

export function mayAnswerFreeText(facts: PermissionFacts | null): boolean {
  return facts !== null && holds(facts, 'project.write');
}

type QuestionRow = typeof agentQuestions.$inferSelect;

function refuseClosed(row: QuestionRow, now: Date): QuestionStep {
  if (row.batchId) {
    throw refuseQuestion(
      'QUESTION_IN_QUESTIONNAIRE',
      `question ${row.id} is an item of questionnaire ${row.batchId}; answer it with its batch (POST …/questionnaires/${row.batchId}/answers)`,
    );
  }
  if (row.status !== 'open') {
    throw refuseQuestion(
      'QUESTION_NOT_OPEN',
      `this question is ${row.status} — only an open question takes an answer`,
    );
  }
  if (row.parkDeadlineAt && row.parkDeadlineAt.getTime() <= now.getTime()) {
    throw refuseQuestion(
      'QUESTION_EXPIRED',
      `this question's park deadline passed at ${row.parkDeadlineAt.toISOString()}`,
    );
  }
  const current = row.steps[row.steps.length - 1];
  if (!current) throw new Error(`question ${row.id} has no round to answer`);
  return current;
}

function refuseStaleRound(current: QuestionStep, round: number): void {
  if (current.round !== round) {
    throw refuseQuestion(
      'QUESTION_ROUND_STALE',
      `this answer names round ${round} and the question is on round ${current.round} — the round you were shown has been superseded`,
    );
  }
}

function refuseAnswerTo(row: QuestionRow, args: AnswerInput, now: Date): QuestionStep {
  const current = refuseClosed(row, now);
  const decision = isChoiceStep(current) && isStewardDecisionQuestion(current.options);
  // an agent deciding a question a person was asked records why on the round (REQ-79 BC-14)
  const agentsReason = args.agency === 'agent' && row.blockerKind !== 'master_or_peer';
  if (
    args.note !== undefined &&
    row.origin?.kind !== 'channel_gate' &&
    row.origin?.kind !== 'permission_prompt' &&
    !decision &&
    !agentsReason
  ) {
    throw refuseQuestion(
      'QUESTION_NOTE_NOT_TAKEN',
      'a note travels only with an answer that carries it somewhere, and this question carries none — a channel gate, a relayed permission prompt, a steward decision and an agent deciding what a person was asked take one; here, answer with the option alone',
    );
  }
  refuseStaleRound(current, args.round);
  if (args.answer.kind === 'decline') {
    refuseDecline(row, current, args.answer.reason);
    return current;
  }
  const choice = isChoiceStep(current);
  if (choice && args.answer.kind === 'text' && !decision && takesDecidersWords(row)) {
    refuseWordsWithoutDecision(row, current, args.answer.text, args.source);
  } else if (choice !== (args.answer.kind === 'option')) {
    throw refuseQuestion(
      'QUESTION_ANSWER_WRONG_SHAPE',
      choice
        ? `round ${current.round} offers options and this answer carries text — reply with the number of the option you mean`
        : `round ${current.round} asks for text and this answer names an option — it has none to name`,
    );
  }
  return current;
}

/** What the answer said, a decline read as one (ISS-2174). */
export const saidOf = (s: QuestionStep): string =>
  s.declined ? `Declined: ${s.answerText}` : answeredBody(s);

/** A decline answers none of what the round offers and says why (ISS-2174); a gate or a prompt declines by its own option. */
function refuseDecline(row: QuestionRow, current: QuestionStep, reason: string): void {
  const own = row.origin?.kind === 'channel_gate' ? 'return' : 'deny';
  if (row.origin?.kind === 'channel_gate' || row.origin?.kind === 'permission_prompt') {
    throw refuseQuestion(
      'QUESTION_DECLINE_NOT_TAKEN',
      `this question is a ${row.origin.kind.replace('_', ' ')}, which says no by its own option: answer with optionId "${own}" and a note saying why`,
    );
  }
  if (!reason.trim()) {
    throw refuseQuestion(
      'QUESTION_DECLINE_NEEDS_REASON',
      `a decline of round ${current.round} says why: send { round, decline: true, text } with text giving the reason`,
    );
  }
}

const takesDecidersWords = (row: QuestionRow) =>
  row.origin?.kind !== 'channel_gate' && row.origin?.kind !== 'permission_prompt';

function refuseWordsWithoutDecision(
  row: QuestionRow,
  current: QuestionStep,
  text: string,
  source: AnswerSourceRecord | undefined,
): void {
  if (!source) {
    throw refuseQuestion(
      'QUESTION_ANSWER_WRONG_SHAPE',
      `round ${current.round} offers options and this answer carries text with no evidence: reply with the number of the option meant, or, where the person who decides it answered in other words, record them for this question (\`POST /api/projects/:id/support/room-decisions\` with \`question: ${row.id}\`) and send those words as \`text\` beside \`source: { decision }\``,
    );
  }
  if (text.trim() !== source.value.trim()) {
    throw refuseQuestion(
      'QUESTION_ANSWER_WRONG_SHAPE',
      `words outside the options are ${source.by}'s own, as recorded: send \`text\` as decision ${source.key} holds it, ${JSON.stringify(source.value)}`,
    );
  }
}

/**
 * The hold an answer carries, refused by name where it cannot be carried, and its `blocks` edge
 * written in the answer's transaction: the answer and what it says the issue waits on commit
 * together or not at all.
 */
async function holdOf(
  tx: Tx,
  row: QuestionRow,
  args: AnswerInput,
): Promise<AnswerHold | undefined> {
  const wait = args.stillWaits;
  if (!wait) return undefined;
  const issueId = row.issueId;
  if (!issueId) {
    throw refuseQuestion(
      'QUESTION_HOLD_NO_ISSUE',
      'this question stops no issue, so there is nothing for `stillWaits` to keep waiting — answer it without `stillWaits`',
    );
  }
  const reason = wait.reason.trim();
  if (!reason) {
    throw refuseQuestion(
      'QUESTION_HOLD_REASON_REQUIRED',
      '`stillWaits.reason` is blank — say what the issue still waits on after this answer, in words a person can check',
    );
  }
  const [parked] = await tx
    .select({ status: issues.status })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  if (parked?.status !== 'needs_info') {
    throw refuseQuestion(
      'QUESTION_HOLD_NOT_PARKED',
      `\`stillWaits\` keeps a park parked, and the issue this question stops is ${parked?.status ?? 'gone'}, not \`needs_info\` — answer it without \`stillWaits\``,
    );
  }
  const waitsOn = wait.waitsOn ? { waitsOn: wait.waitsOn } : {};
  if (!wait.blockedBy) return { reason, ...waitsOn };
  const [blocker] = await tx
    .select({ id: issues.id, status: issues.status })
    .from(issues)
    .where(and(eq(issues.id, wait.blockedBy), eq(issues.projectId, row.projectId)))
    .limit(1);
  if (!blocker) {
    throw refuseQuestion(
      'QUESTION_HOLD_BLOCKER_UNKNOWN',
      `\`stillWaits.blockedBy\` names ${wait.blockedBy}, which is no issue of this question's project — name an issue of the same project by its key or id`,
    );
  }
  if (blocker.status === 'closed' || blocker.status === 'dropped') {
    throw refuseQuestion(
      'QUESTION_HOLD_BLOCKER_DONE',
      `\`stillWaits.blockedBy\` names ${wait.blockedBy}, which is ${blocker.status} and holds nothing — name the issue the park still waits on, or send \`stillWaits\` with \`reason\` alone`,
    );
  }
  await writeIssueRelations(
    { actor: { type: 'user', id: args.by, agency: args.agency }, createdById: args.by },
    row.projectId,
    issueId,
    [{ kind: 'blocks', dependsOnId: blocker.id, reason }],
    tx,
  );
  const key = (await issueDisplayIds([blocker.id], tx)).get(blocker.id) ?? blocker.id;
  return { reason, blockedBy: { id: blocker.id, key }, ...waitsOn };
}

async function keepOpen(tx: Tx, row: QuestionRow, args: AnswerInput, now: Date) {
  const current = refuseClosed(row, now);
  refuseStaleRound(current, args.round);
  requireDeclaredOr(args.facts, 'project.write', 'keeping a question open');
  const extra = [
    args.note !== undefined ? '`note`' : null,
    args.source ? '`source`' : null,
    args.stillWaits?.blockedBy ? '`stillWaits.blockedBy`' : null,
    args.stillWaits?.waitsOn ? '`stillWaits.waitsOn`' : null,
  ].filter((f): f is string => f !== null);
  if (extra.length > 0) {
    throw refuseQuestion(
      'QUESTION_KEEP_TAKES_REASON_ONLY',
      `\`stillWaits\` with no optionId or text answers nothing: the question stays open and owed by whoever owed it, so it takes \`reason\` alone, not ${extra.join(', ')}. Send { round, stillWaits: { reason } }, or answer the question`,
    );
  }
  const hold = await holdOf(tx, row, args);
  if (!hold) throw new Error(`question ${row.id}: an act with no answer carried no \`stillWaits\``);
  const kept = { reason: hold.reason, at: now.toISOString(), by: args.by };
  const steps = row.steps.map((s, i) => (i === row.steps.length - 1 ? { ...s, kept } : s));
  await tx
    .update(agentQuestions)
    .set({ steps, updatedAt: now })
    .where(eq(agentQuestions.id, row.id));
  return { ...row, steps };
}

/**
 * The words an option is answered in (ISS-826): required where the option takes text, refused where it
 * takes none, the refusal naming the options of the round that do.
 */
function optionText(
  current: QuestionStep & { options: QuestionOption[] },
  option: QuestionOption,
  given: string | undefined,
): string | undefined {
  const text = given?.trim() || undefined;
  if (option.takesText && !text) {
    throw refuseQuestion(
      'QUESTION_OPTION_TEXT_REQUIRED',
      `option ${option.id} ("${option.label}") is answered in words: send its text beside optionId`,
    );
  }
  if (!option.takesText && text) {
    const taking = current.options.filter((o) => o.takesText).map((o) => `${o.id} ("${o.label}")`);
    throw refuseQuestion(
      'QUESTION_OPTION_TAKES_NO_TEXT',
      taking.length > 0
        ? `option ${option.id} takes no text; on round ${current.round} only ${taking.join(', ')} ${taking.length === 1 ? 'takes' : 'take'} text — choose it to answer in words, or send ${option.id} alone`
        : `option ${option.id} takes no text, and no option on round ${current.round} does — send ${option.id} alone`,
    );
  }
  return text;
}

/** The answered round; a channel gate's question decides its gate in the answer's transaction. */
async function answerRound(
  tx: Tx,
  row: QuestionRow,
  current: QuestionStep,
  args: AnswerInput,
  now: Date,
): Promise<QuestionStep> {
  const note = args.note?.trim() || undefined;
  if (isChoiceStep(current) && args.answer.kind === 'option') {
    const optionId = args.answer.optionId;
    const option = current.options.find((o) => o.id === optionId);
    if (!option) {
      throw refuseQuestion(
        'QUESTION_OPTION_UNKNOWN',
        `option ${optionId} is not on round ${current.round} of this question`,
      );
    }
    const chosenText = optionText(current, option, args.answer.text);
    // a body-dependent rule the declaration cannot carry: the chosen option's authority names the
    // permission, project.write (the route's declared floor) or project.admin for an admin option
    requireHeld(args.facts, optionPermission(option), `choosing option ${option.id}`);
    if (row.origin?.kind === 'channel_gate') {
      await decideChannelGate(tx, {
        documentId: row.origin.documentId,
        projectId: row.projectId,
        optionId: option.id,
        note,
        by: args.by,
        via: args.via,
      });
    }
    return {
      ...current,
      answeredAt: now.toISOString(),
      chosenOptionId: option.id,
      ...(chosenText ? { chosenText } : {}),
      answeredBy: args.by,
      ...(args.answeredWith ? { answeredWith: args.answeredWith } : {}),
      ...(note ? { note } : {}),
      ...(args.source ? { source: args.source } : {}),
    };
  }
  if (args.answer.kind === 'decline') {
    if (!args.askedReporter) requireDeclaredOr(args.facts, 'project.write', 'declining a round');
    return {
      ...current,
      answeredAt: now.toISOString(),
      answerText: args.answer.reason.trim(),
      declined: true,
      answeredBy: args.by,
      ...(args.answeredWith ? { answeredWith: args.answeredWith } : {}),
      ...(note ? { note } : {}),
    };
  }
  if (args.answer.kind === 'text') {
    const text = args.answer.text.trim();
    if (!text) {
      throw refuseQuestion(
        'QUESTION_ANSWER_WRONG_SHAPE',
        `round ${current.round} asks for text and this answer carries none`,
      );
    }
    if (!args.askedReporter) {
      requireDeclaredOr(args.facts, 'project.write', 'answering a free-text round');
    }
    return {
      ...current,
      answeredAt: now.toISOString(),
      answerText: text,
      answeredBy: args.by,
      ...(args.answeredWith ? { answeredWith: args.answeredWith } : {}),
      ...(note ? { note } : {}),
      ...(args.source ? { source: args.source } : {}),
    };
  }
  throw refuseQuestion(
    'QUESTION_ANSWER_WRONG_SHAPE',
    `round ${current.round} and this answer do not name the same shape`,
  );
}

/** The steward decision an option answer names, read from the question's current round; else null. */
async function stewardDecisionAnswered(args: AnswerInput): Promise<StewardDecisionAnswer | null> {
  if (args.answer.kind !== 'option') return null;
  const decision = stewardDecisionOf(args.answer.optionId);
  if (!decision) return null;
  const [row] = await db
    .select()
    .from(agentQuestions)
    .where(eq(agentQuestions.id, args.questionId))
    .limit(1);
  const step = row?.steps.at(-1);
  if (!row || !step || !isChoiceStep(step) || !isStewardDecisionQuestion(step.options)) {
    return null;
  }
  const subject = row.issueId
    ? ({ kind: 'issue', id: row.issueId } as const)
    : row.requirementId
      ? ({ kind: 'requirement', id: row.requirementId } as const)
      : row.about?.kind === 'feedback'
        ? ({ kind: 'feedback', id: row.about.feedbackId } as const)
        : null;
  // a decision whose item is gone (its row deleted, the column set null) decides nothing: refused
  if (!subject) {
    throw refuseQuestion(
      'QUESTION_ANSWER_WRONG_SHAPE',
      `question ${row.id} is a steward decision whose item no longer exists; void it (POST /api/questions/${row.id}/void)`,
    );
  }
  return {
    questionId: row.id,
    projectId: row.projectId,
    subject,
    decision,
    optionId: args.answer.optionId,
    by: args.by,
    note: args.note?.trim() || null,
    fingerprint: step.options[0]?.fingerprint ?? null,
    askedAt: new Date(step.askedAt),
  };
}

/**
 * Record one answer, or refuse and leave the row exactly as it was. A steward decision's answer is
 * carried out as the answerer in the same transaction (REQ-48 BC-5): an act the kernel refuses
 * refuses the answer, by its own name, and the question stays open.
 */
export async function answerQuestion(args: AnswerInput) {
  const decision = await stewardDecisionAnswered(args);
  const answerIn = (tx: Tx) => answerQuestionIn(tx, args);
  const committed = decision
    ? await carryStewardDecision(decision, answerIn)
    : await db.transaction(answerIn);
  return view(committed);
}

/** The answer's writes inside `tx`: the round, the issue's record, the requirement's, and the event. */
export async function answerQuestionIn(tx: Tx, args: AnswerInput) {
  {
    const [row] = await tx
      .select()
      .from(agentQuestions)
      .where(eq(agentQuestions.id, args.questionId))
      .limit(1)
      .for('update');
    if (!row) throw notFound(`no question ${args.questionId}`);
    const now = new Date();
    if (args.answer.kind === 'keep') return keepOpen(tx, row, args, now);
    const current = refuseAnswerTo(row, args, now);
    const hold = await holdOf(tx, row, args);
    const round = await answerRound(tx, row, current, args, now);
    const answered = hold ? { ...round, hold } : round;
    const steps = row.steps.map((s, i) => (i === row.steps.length - 1 ? answered : s));
    await transition(tx, QUESTION_MACHINE, {
      to: 'answered',
      from: 'open',
      set: { steps, updatedAt: now },
      where: eq(agentQuestions.id, args.questionId),
      actor: { type: 'user', id: args.by, agency: args.agency },
      source: 'questions',
      returning: ['id'],
    });
    await recordAnswerOnIssue(tx, {
      issueId: row.issueId ?? null,
      questionId: args.questionId,
      round: answered.round,
      answer: saidOf(answered),
      by: args.by,
      agency: args.agency,
      hold,
      source: answered.source,
    });
    await recordOnRequirement(tx, row, answered, args);
    await emitEvent(tx, 'question.answered', {
      questionId: args.questionId,
      projectId: row.projectId,
      issueId: row.issueId ?? null,
      answeredBy: args.by,
      body: saidOf(answered),
    });
    return { ...row, steps, status: 'answered' as const };
  }
}
