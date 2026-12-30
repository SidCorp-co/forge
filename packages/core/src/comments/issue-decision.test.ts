// @direct-test-of packages/core/src/comments/entity-rules.ts
// @direct-test-of packages/core/src/comments/entity-service.ts
import { createEntityCommentRequestSchema } from '@forge/contracts/comments';
import { describe, expect, it } from 'vitest';
import { commentCreateSchema } from './body-input.js';
import { decisionBody as entityDecisionBody } from './entity-rules.js';
import { scrubbedDecision } from './entity-service.js';
import { decisionBody } from './service.js';

describe('an owner records a decision on an issue unprompted', () => {
  it('the issue comment door takes decision fields with no body', () => {
    const parsed = commentCreateSchema.safeParse({
      intent: 'decision',
      decision: { decision: 'HOP takes the hospital CRM scope', reason: 'HOP settled points win' },
    });
    expect(parsed.success).toBe(true);
  });

  it('refuses a blank decision or reason by shape, and an unknown field by name', () => {
    expect(
      commentCreateSchema.safeParse({
        intent: 'decision',
        decision: { decision: ' ', reason: 'r' },
      }).success,
    ).toBe(false);
    expect(commentCreateSchema.safeParse({ body: 'x', ruling: 'y' }).success).toBe(false);
  });

  it('the body every reader of the thread reads writes the decision and its reason out', () => {
    const body = decisionBody({ decision: 'Build REQ-26 first', reason: 'Leads feed it' });
    expect(body).toBe('**Decision:** Build REQ-26 first\n\n**Reason:** Leads feed it');
  });

  it('takes the options and the evidence on every door, and both bodies write them out (REQ-79 BC-11)', () => {
    const fields = {
      decision: 'Build REQ-26 first',
      reason: 'Leads feed it',
      options: ['REQ-26 first', 'REQ-27 first'],
      evidence: ['leads.ts:feed reads REQ-26', 'FB-12'],
    };
    expect(commentCreateSchema.safeParse({ intent: 'decision', decision: fields }).success).toBe(
      true,
    );
    expect(
      createEntityCommentRequestSchema.safeParse({ intent: 'decision', decision: fields }).success,
    ).toBe(true);
    for (const body of [decisionBody(fields), entityDecisionBody(fields)]) {
      expect(body).toContain('REQ-26 first; REQ-27 first');
      expect(body).toContain('**Evidence:** leads.ts:feed reads REQ-26; FB-12');
    }
  });

  // ISS-2379 c2: the requirement, workflow and feedback doors answered 201 and stored the options with
  // no evidence, because the one path they share copied every field but that one
  it('keeps the evidence a requirement, workflow or feedback decision sends, as it keeps the options', () => {
    const kept = scrubbedDecision('off', {
      decision: 'Build REQ-26 first',
      reason: 'Leads feed it',
      options: ['REQ-26 first', 'REQ-27 first'],
      evidence: ['leads.ts:feed reads REQ-26'],
    });
    expect(kept.options).toEqual(['REQ-26 first', 'REQ-27 first']);
    expect(kept.evidence).toEqual(['leads.ts:feed reads REQ-26']);
  });
});
