// @direct-test-of packages/core/src/issues/answered-wait.ts
import { describe, expect, it } from 'vitest';
import { answeredWait } from './answered-wait.js';

const hold = (reason: string) => ({ hold: { reason, blockedBy: null }, resume: null }) as never;

describe('an answered hold routes by who supplies what it waits on (ISS-1778)', () => {
  it('a hold naming the orchestrator or the operator waits on a person, not the master', () => {
    for (const reason of ['the orchestrator mints it', 'an operator account is issued']) {
      expect(answeredWait(hold(reason))).toMatchObject({ on: 'person', resumes: false });
    }
  });

  it('a hold naming neither stays the master’s to resume', () => {
    expect(answeredWait(hold('the next release is cut'))).toMatchObject({
      on: 'master',
      resumes: true,
    });
  });

  it('a hold naming the owner or the BA waits on that person, and no one new owes the park (ISS-1739)', () => {
    for (const reason of [
      'waits on the owner to decide the payroll rule',
      'until the BA confirms the leave policy',
      'the business analyst signs off the wording',
    ]) {
      expect(answeredWait(hold(reason))).toMatchObject({ on: 'person', resumes: false });
    }
  });

  it('a hold naming no person, or only a lookalike word, stays the master’s to resume (ISS-1739)', () => {
    for (const reason of [
      'stays parked at 5 pm',
      'the sheet is shown in a bar',
      'ownership moves',
    ]) {
      expect(answeredWait(hold(reason))).toMatchObject({ on: 'master', resumes: true });
    }
  });

  it('a hold with no reason words and no hold at all resume as before', () => {
    expect(
      answeredWait({ hold: null, resume: { kind: 'resumed', to: 'open' } } as never),
    ).toMatchObject({
      on: 'master',
      resumes: true,
    });
  });
});
