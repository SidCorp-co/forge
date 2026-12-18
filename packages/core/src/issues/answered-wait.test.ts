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

describe('an answered hold routes by the party its answer stated (ISS-1739)', () => {
  const stated = (reason: string, waitsOn: string) =>
    ({ hold: { reason, waitsOn }, resume: null }) as never;

  it('a stated party that is not the master waits on a person, whatever the words name', () => {
    for (const reason of [
      'Waits on Tuyen to confirm the opening hours',
      'Waits on a person with database access',
      'The designer has not sent the icon set',
    ]) {
      for (const waitsOn of ['owner', 'ba', 'person', 'peer']) {
        expect(answeredWait(stated(reason, waitsOn)), `${reason}/${waitsOn}`).toMatchObject({
          on: 'person',
          resumes: false,
        });
      }
    }
  });

  it('a stated master stays the master’s, even where the words name the owner', () => {
    expect(
      answeredWait(stated('the owner already ruled; the release is not cut', 'master')),
    ).toMatchObject({
      on: 'master',
      resumes: true,
    });
  });

  it('with none stated the closed list still reads the words, and the 5 pm boundary stays the master’s', () => {
    expect(answeredWait(hold('Waits on Tuyen to confirm'))).toMatchObject({ on: 'master' });
    expect(answeredWait(hold('The pricing page goes live at 5 pm.'))).toMatchObject({
      on: 'master',
      resumes: true,
    });
    expect(answeredWait(hold('the owner decides'))).toMatchObject({ on: 'person' });
  });
});
