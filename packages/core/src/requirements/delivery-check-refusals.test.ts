// @direct-test-of packages/core/src/requirements/delivery-check.ts
// A refusal for an open question names who may answer it (ISS-2096 c10).
import type { RequirementDeliveryCheck } from '@forge/contracts/delivery-check';
import { describe, expect, it } from 'vitest';
import { deliveryCheckRefusals } from './delivery-check.js';

const check = (owedBy: 'master' | 'person', askedOf: string | null): RequirementDeliveryCheck => ({
  owed: false,
  checkedAt: null,
  attempt: null,
  gaps: [],
  clear: false,
  questions: [
    { id: 'q1', prompt: 'Which price?', askedAt: '2026-12-01T00:00:00Z', owedBy, askedOf },
  ],
});
const said = (c: RequirementDeliveryCheck) =>
  deliveryCheckRefusals(c, { projectId: 'p1', reqSeq: 8 })[0]?.detail;

describe('the refusal for an open question', () => {
  it('names the one person it is asked of, and where they answer it', () => {
    expect(said(check('person', 'Lan Tran'))).toContain(
      'owed by Lan Tran, who answers it in Needs you',
    );
  });
  it('names who may where it is asked of nobody in particular, and the master its own', () => {
    expect(said(check('person', null))).toContain('a person who may write to this project');
    expect(said(check('master', null))).toContain("owed by the project's master");
  });
});
