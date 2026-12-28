// @direct-test-of packages/core/src/issues/unasked-person-wait.ts
import { describe, expect, it } from 'vitest';
import { unaskedStageOf, unaskedWaitOf } from './unasked-person-wait.js';

const now = new Date('2026-12-24T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const decision = (at: Date, why = 'held for the owner to decide before the deploy') => ({
  at,
  decision: 'hold',
  why,
  condition: null,
});

describe('a row waiting on a named person with no question delivered (REQ-130 BC-8, ISS-2076)', () => {
  it('goes red for the master at 2 hours, naming who, and for the owner at 12', () => {
    const at2 = unaskedWaitOf({ latest: decision(hoursAgo(2)), questions: [], people: [], now });
    expect(at2).toMatchObject({ who: 'the owner', hours: 2, stage: 'master' });
    const at12 = unaskedWaitOf({ latest: decision(hoursAgo(12)), questions: [], people: [], now });
    expect(at12).toMatchObject({ stage: 'owner' });
  });

  it('is quiet below 2 hours, at 1 h 59 min too', () => {
    expect(unaskedStageOf(1)).toBeNull();
    expect(
      unaskedWaitOf({ latest: decision(hoursAgo(119 / 60)), questions: [], people: [], now }),
    ).toBeNull();
    expect(
      unaskedWaitOf({ latest: decision(hoursAgo(1)), questions: [], people: [], now }),
    ).toBeNull();
  });

  it('is quiet once a question is open with a person, or answered since the decision', () => {
    const latest = decision(hoursAgo(5));
    expect(
      unaskedWaitOf({
        latest,
        questions: [{ createdAt: hoursAgo(9), status: 'open' }],
        people: [],
        now,
      }),
    ).toBeNull();
    expect(
      unaskedWaitOf({
        latest,
        questions: [{ createdAt: hoursAgo(4), status: 'answered' }],
        people: [],
        now,
      }),
    ).toBeNull();
  });

  it('is not quieted by a question answered before the decision was written', () => {
    expect(
      unaskedWaitOf({
        latest: decision(hoursAgo(5)),
        questions: [{ createdAt: hoursAgo(20), status: 'answered' }],
        people: [],
        now,
      }),
    ).not.toBeNull();
  });

  it('names a member and ignores a decision that waits on no person', () => {
    expect(
      unaskedWaitOf({
        latest: decision(hoursAgo(3), 'waiting for Tuyen to confirm the release'),
        questions: [],
        people: ['Tuyen'],
        now,
      })?.who,
    ).toBe('Tuyen');
    expect(
      unaskedWaitOf({
        latest: decision(hoursAgo(30), 'queued behind the batch, next pass'),
        questions: [],
        people: [],
        now,
      }),
    ).toBeNull();
  });
});

// ISS-2282 c34 (FB-1456): sidpeak ISS-226 was held for the owner's yes, asked in his thread 2026-12-25 11:35Z, and
// still listed as unasked, so the master was told to ask again and the owner was alarmed at 12 hours.
describe('a hold whose decision names the chat ask is not unasked (ISS-2282 c34)', () => {
  const held = decision(
    hoursAgo(13),
    'held for the owner to approve the deploy; asked him in his thread at 11:35Z, message Hq3kd8Zr2mPwYx7aB',
  );

  it('is quiet at 2 and 12 hours once the cited message is a master post on record', () => {
    expect(
      unaskedWaitOf({
        latest: held,
        questions: [],
        people: [],
        now,
        postedAsks: new Set(['Hq3kd8Zr2mPwYx7aB']),
      }),
    ).toBeNull();
  });

  it('still alarms where the cited message is no post on record, or the hold names no ask', () => {
    expect(
      unaskedWaitOf({ latest: held, questions: [], people: [], now, postedAsks: new Set() }),
    ).toMatchObject({ stage: 'owner' });
    expect(
      unaskedWaitOf({
        latest: decision(hoursAgo(13)),
        questions: [],
        people: [],
        now,
        postedAsks: new Set(['Hq3kd8Zr2mPwYx7aB']),
      }),
    ).toMatchObject({ stage: 'owner' });
  });
});
