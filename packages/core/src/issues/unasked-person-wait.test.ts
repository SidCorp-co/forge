// @direct-test-of packages/core/src/issues/unasked-person-wait.ts
import { describe, expect, it } from 'vitest';
import { namesGoneBy } from './call-names.js';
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

  it('is quiet at 2 and 12 hours once it cites the ask by its message id', () => {
    expect(unaskedWaitOf({ latest: held, questions: [], people: [], now })).toBeNull();
  });

  it('still alarms where the hold cites no message id', () => {
    expect(
      unaskedWaitOf({ latest: decision(hoursAgo(13)), questions: [], people: [], now }),
    ).toMatchObject({ stage: 'owner' });
  });
});

// ISS-2283 c127 (FB-1787): sid-sso ISS-41 was held for the owner, asked by the orchestrator's DM, and the
// decision cited that message in the shape the brief prescribes; the rule counted only Forge's own posts,
// and its line read "2 h at on_hold" from the decision for a row parked since 2026-12-27T14:56Z.
describe('an ask another seat sent, cited by its message id, takes the row off the rule (ISS-2283 c127)', () => {
  const people = namesGoneBy({ name: 'Lê Đức Chương', email: 'chuongld@sidcorp.co' }); // i18n-allow: a Vietnamese display name with accents
  const parkedAt = new Date('2026-12-27T14:56:00Z');
  const decidedAt = new Date('2026-12-29T18:06:32Z');
  const seen = new Date('2026-12-29T20:12:38Z');
  const iss41 = {
    at: decidedAt,
    decision: 'hold until anh Chương (chuongld) answers…', // i18n-allow: sid-sso ISS-41's decision, verbatim
    why: 'asked in chat by message MQvQGpzDHPsfKy6RL (roto, DM room 6b1e0fde334c5b59ceb7a94d, 2026-12-28T03:11:01Z)…',
    condition: null,
  };

  it('is quiet for ISS-41: the cited DM is the ask, though no Forge post holds it', () => {
    expect(
      unaskedWaitOf({ latest: iss41, questions: [], people, now: seen, statusSince: parkedAt }),
    ).toBeNull();
  });

  it('lists the same hold citing no ask, its hours read from when it entered on_hold', () => {
    const unasked = { ...iss41, why: 'no answer yet' };
    expect(
      unaskedWaitOf({ latest: unasked, questions: [], people, now: seen, statusSince: parkedAt }),
    ).toMatchObject({ stage: 'master', hours: 53 });
  });

  it('is not quieted by a seventeen-letter word that is no message id', () => {
    const word = { ...iss41, why: 'the telecommunication team owes nothing; no answer yet' };
    expect(
      unaskedWaitOf({ latest: word, questions: [], people, now: seen, statusSince: parkedAt }),
    ).toMatchObject({ stage: 'master' });
  });
});
