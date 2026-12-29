// ISS-2096 E8 c26: a malformed triage is refused with the accepted body and the guide that teaches it.
// @direct-test-of packages/core/src/feedback/rules.ts

import type { FeedbackTriage } from '@forge/contracts/feedback';
import { describe, expect, it } from 'vitest';
import { routeRuleRefusal, routeShapeRefusal } from './rules.js';

const answers = { criterion: 'none', severity: 'low', reproduced: 'Read on dev.' };

describe('a malformed triage names the body that is accepted', () => {
  it('refuses route answer with no answer, sending an answer body and the triage guide', () => {
    const refused = routeShapeRefusal({ route: 'answer', answers } as FeedbackTriage, 'answer');
    expect(refused?.code).toBe('FEEDBACK_ANSWER_MISSING');
    expect(refused?.detail).toContain('Accepted body: {"route":"answer","answers":{');
    expect(refused?.detail).toContain('"answer":"<the text the reporter reads>"}');
    expect(refused?.detail).toContain('GET /api/guides/feedback-triage.md');
  });

  it('refuses a decline with no reason, its accepted body carrying a note and no answers', () => {
    const refused = routeShapeRefusal({ route: 'decline' } as FeedbackTriage, 'decline');
    expect(refused?.code).toBe('FEEDBACK_DECLINE_REASON_REQUIRED');
    expect(refused?.detail).toContain('Accepted body: {"route":"decline","note":');
  });

  it('refuses a duplicate naming no root with the duplicateOf body', () => {
    const refused = routeShapeRefusal(
      { route: 'duplicate', answers } as FeedbackTriage,
      'duplicate',
    );
    expect(refused?.code).toBe('FEEDBACK_ROUTE_INCOMPLETE');
    expect(refused?.detail).toContain('"duplicateOf":"FB-7"');
  });

  it('accepts a whole answer triage (boundary)', () => {
    expect(
      routeShapeRefusal(
        { route: 'answer', answers, answer: 'It does.' } as FeedbackTriage,
        'answer',
      ),
    ).toBeNull();
  });
});

describe('a revision route on an item about no requirement names retargeting first', () => {
  const retarget = 'POST /api/projects/:id/feedback/:fb/retarget { requirement, reason }';
  const facts = { kind: 'change_request', suggestion: null, routedRequirement: null } as const;

  it('an item about no requirement is told to retarget first, new_requirement only after', () => {
    const refused = routeRuleRefusal('revision', { ...facts, targetRequirement: null });
    expect(refused?.code).toBe('FEEDBACK_ROUTE_TARGET_MISMATCH');
    const detail = refused?.detail ?? '';
    expect(detail).toContain(retarget);
    expect(detail.indexOf(retarget)).toBeLessThan(detail.indexOf('new_requirement'));
    expect(detail).toMatch(/new_requirement only where no agreed requirement covers it/);
  });

  it('an item already about an agreed requirement passes (boundary)', () => {
    const agreed = { id: 'r1', key: 'REQ-12', status: 'agreed' };
    expect(routeRuleRefusal('revision', { ...facts, targetRequirement: agreed })).toBeNull();
  });

  it('`requirement` beside route revision says the requirement is set by retargeting', () => {
    const refused = routeShapeRefusal(
      { route: 'revision', answers, requirement: 'REQ-12' } as FeedbackTriage,
      'revision',
    );
    expect(refused?.code).toBe('FEEDBACK_ROUTE_TARGET_MISMATCH');
    expect(refused?.path).toBe('/requirement');
    expect(refused?.detail).toMatch(/requirement a revision changes is set by retargeting/);
    expect(refused?.detail).toContain(retarget);
  });

  it('a stray carrier on another route keeps its plain answer (negative)', () => {
    const refused = routeShapeRefusal(
      { route: 'answer', answers, answer: 'It does.', requirement: 'REQ-12' } as FeedbackTriage,
      'answer',
    );
    expect(refused?.code).toBe('FEEDBACK_ROUTE_TARGET_MISMATCH');
    expect(refused?.detail).not.toMatch(/retarget/);
  });
});
