// @direct-test-of packages/core/src/development/needs-you-question-decline.ts
// ISS-539 (REQ-7 c2, K31 on 0.4.0-dev.269): which answer of a decision says no is core's to say, so
// the Approvals page's ✕ presses that answer and no other. Each builder marks exactly the act that
// returns, rejects, drops, defers or reopens; an act that approves, answers or re-pins never declines,
// and a kind with no such act has no declining answer at all.

import { needsYouDecisionSchema } from '@forge/contracts/needs-you-decisions';
import { describe, expect, it } from 'vitest';
import type { ChoiceStep, QuestionStep } from '../db/schema-questions.js';
import type { OpenPersonQuestion } from '../questions/index.js';
import type { AttentionRow } from './needs-you.js';
import { acceptDecision, repinDecision } from './needs-you-accept-builders.js';
import {
  agreeDecision,
  designDecision,
  releaseDecision,
  revisionDecision,
} from './needs-you-approve-builders.js';
import type { Built } from './needs-you-decision-builders.js';
import { feedbackDecision } from './needs-you-decision-builders.js';
import { asked } from './needs-you-escalation.js';

const P = '6f0ee160-8432-4b84-98cf-956b6cd65a29';
const row = (entity: AttentionRow['entity'], key: string): AttentionRow =>
  ({ entity, key, title: key, touchedAt: '2026-10-21T09:00:00.000Z' }) as unknown as AttentionRow;

/** The decision as the read serves it, parsed by the contract, and the ids of its declining answers. */
function declining(b: Built): string[] {
  const d = needsYouDecisionSchema.parse({
    id: 'x',
    stuck: false,
    dueAt: null,
    topic: 'requirement',
    proposal: null,
    ...b.decision,
  });
  return d.answers.filter((a) => a.declines).map((a) => `${a.act}:${a.id}`);
}

describe('the answer that says no', () => {
  it('is the return, drop, defer or reopen, each asking why', () => {
    expect(
      declining(revisionDecision(row('requirement', 'REQ-1'), 'requirements', P, 2, 'Adds BC-2')),
    ).toEqual(['revision.return:return']);
    expect(
      declining(agreeDecision(row('requirement', 'REQ-1'), 'requirements', P, 2, 'Adds BC-2')),
    ).toEqual(['requirement.drop:drop']);
    expect(
      declining(
        acceptDecision(row('requirement', 'REQ-1'), 'requirements', P, 2, { passing: 1, total: 2 }),
      ),
    ).toEqual(['requirement.defer:defer']);
    expect(
      declining(feedbackDecision(row('feedback', 'FB-1'), 'feedback', P, null, 'fix')),
    ).toEqual(['feedback.reopen:reopen']);
    expect(
      declining(
        designDecision(row('workflow', 'flow'), 'designs', P, {
          workflowId: 'wf',
          revision: 3,
          title: 'Order flow',
        }),
      ),
    ).toEqual(['design.decide:return']);
  });

  it("is a release's return, never its approve, though both take words", () => {
    const b = releaseDecision(
      row('release', '0.4.0-dev.270'),
      'releases',
      P,
      { runId: 'run-7', failing: 0, total: 4, changeRequests: [] },
      'ap-7',
    );
    expect(declining(b)).toEqual(['release.decide:return']);
    const approve = b.decision.answers.find((a) => a.id === 'approve');
    expect(approve).toMatchObject({
      body: { decision: 'approve' },
      needsReason: true,
      declines: false,
    });
  });

  it('is absent where the kind has no act that says no: a re-pin', () => {
    expect(declining(repinDecision(row('requirement', 'REQ-50'), 'requirements', P, 4))).toEqual(
      [],
    );
  });
});

// ISS-2174 (ISS-2395 c1): a person's question lists Decline beside its answers, asking why
const opt = (id: string, label = id) => ({
  id,
  label,
  authority: 'writer' as const,
  bindsTo: 'this_call' as const,
  executedBy: 'agent' as const,
});
const choice = (ids: string[], recommended = ids[0] as string): ChoiceStep => ({
  round: 2,
  answerShape: 'choice',
  prompt: 'Which store gets the export first?',
  askedAt: '2026-12-30T09:00:00.000Z',
  options: ids.map((id) => opt(id, `Option ${id}`)),
  recommendedOptionId: recommended,
});
const question = (
  current: QuestionStep,
  originKind: OpenPersonQuestion['originKind'] = null,
): OpenPersonQuestion =>
  ({
    id: '9b0d6f5e-2c4a-4d1e-9f3b-1a2b3c4d5e6f',
    issueId: null,
    issueKey: null,
    requirementId: null,
    current,
    originKind,
    suggestion: null,
    subject: null,
    at: current.askedAt,
    escalated: null,
  }) as unknown as OpenPersonQuestion;
const decisionOf = (q: OpenPersonQuestion) =>
  needsYouDecisionSchema.parse({
    stuck: false,
    dueAt: null,
    topic: 'question',
    proposal: null,
    ...asked(row('question', 'Q'), 'questions', q, null, P).decision,
  });

describe("a person's question says no by Decline, which asks why", () => {
  it('offers Decline on a choice round, posting the decline the question door takes', () => {
    const d = decisionOf(question(choice(['yes', 'no'])));
    expect(d.answers.filter((a) => a.declines)).toEqual([
      expect.objectContaining({
        id: 'decline',
        act: 'question.answer',
        path: '/api/questions/9b0d6f5e-2c4a-4d1e-9f3b-1a2b3c4d5e6f/answer',
        body: { round: 2, decline: true },
        needsReason: true,
        recommended: false,
      }),
    ]);
    expect(d.answers.map((a) => a.id)).toEqual(['yes', 'no', 'decline']);
  });

  it('offers it on a free-text round too', () => {
    const step = {
      round: 1,
      answerShape: 'free_text',
      prompt: 'Which hostname serves the API?',
      needed: 'the hostname',
      askedAt: '2026-12-30T09:00:00.000Z',
    } as QuestionStep;
    expect(
      decisionOf(question(step))
        .answers.filter((a) => a.declines)
        .map((a) => a.id),
    ).toEqual(['decline']);
  });

  it("marks a round's own no instead where it has one: a steward drop, a gate's return", () => {
    const steward = choice(['steward.open', 'steward.keep', 'steward.drop']);
    expect(declining({ questionId: null, decision: decisionOf(question(steward)) })).toEqual([
      'question.answer:steward.drop',
    ]);
    const gate = decisionOf(question(choice(['approve', 'return']), 'channel_gate'));
    expect(gate.answers.find((a) => a.declines)).toMatchObject({ id: 'return', needsReason: true });
  });

  it('keeps its recommended answer and Decline within eight answers on a long round', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const d = decisionOf(question(choice(ids, 'h')));
    expect(d.answers).toHaveLength(8);
    expect(d.answers.map((a) => a.id)).toContain('h');
    expect(d.answers.at(-1)?.id).toBe('decline');
  });
});
