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
});
