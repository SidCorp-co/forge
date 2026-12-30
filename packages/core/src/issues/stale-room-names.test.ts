// @direct-test-of packages/core/src/issues/stale.ts
// @direct-test-of packages/core/src/issues/room-name.ts
// @direct-test-of packages/core/src/masters/owed-stale.ts
// @direct-test-of packages/core/src/issues/call-names.ts
// ISS-2283 c110 (FB-1647): SidChat's rows, each held by a dated decision naming a room's person, all listed silent.
import { describe, expect, it } from 'vitest';
import { staleWorkLine } from '../masters/owed-stale.js';
import { namesGoneBy } from './call-names.js';
import { heldByDecision, namesWhatItWaitsOn } from './stale.js';
import { DATE_ONLY_WORDS, holdSaysWhatItWaitsOn } from './wait-words.js';

const now = new Date('2026-12-27T20:41:00Z');
const until = new Date('2026-12-29T09:00:00Z');
const people = ['Chuong Le', 'SidChat master'];

const sidchat = [
  "parked for anh Thanh's look on TestFlight 0.13.0 (9)",
  "waits on anh Thanh's look on TestFlight 0.13.0 (9); revisit after the build is read",
  "held for Lucy's verdict on the onboarding copy",
  'waits on Lucy to confirm the invoice layout',
  'waiting for Gray on the Android crash repro',
  "Gray's check on the Play Store listing is owed",
  'anh Lan reviews the onboarding strings first',
  'hold: anh Thanh tests push on his own phone',
];
const queued = [
  'queued behind the next batch',
  'nothing blocks it, no run declared: queue place 7 of 18',
  'held until Monday for the next batch',
  'waits on TestFlight processing, then the next wave',
];
const decision = (issueId: string, why: string) => ({
  issueId,
  until,
  condition: null,
  decision: null,
  why,
});

describe('a dated decision naming a person the way the room does holds its issue off the stale list (c110)', () => {
  it('reads each room-named person as a wait, and no queue note or product word as one', () => {
    for (const why of sidchat)
      expect([why, namesWhatItWaitsOn(decision('x', why), people)]).toEqual([why, true]);
    for (const why of queued)
      expect([why, namesWhatItWaitsOn(decision('x', why), people)]).toEqual([why, false]);
  });

  it('holds every person-named row until its date, and leaves the queued one listed', () => {
    const decisions = [...sidchat, ...queued].map((why, i) => decision(`i${i}`, why));
    const held = heldByDecision(decisions, now, (d) => namesWhatItWaitsOn(d, people));
    expect([...held].sort()).toEqual(sidchat.map((_, i) => `i${i}`).sort());
    const lapsed = heldByDecision(decisions, new Date('2026-12-29T09:01:00Z'), (d) =>
      namesWhatItWaitsOn(d, people),
    );
    expect(lapsed.size).toBe(0);
  });

  it('lists a dated decision that names nobody as held with its date, never as owing no person', () => {
    const line = staleWorkLine([
      {
        issueId: 'q',
        key: 'ISS-31',
        status: 'open',
        hours: 30,
        lastActivityAt: '2026-12-26T14:00:00.000Z',
        holder: 'the project master',
        heldUntil: until.toISOString(),
      },
    ]);
    expect(line).toContain('ISS-31 30 h at `open` until 2026-12-29T09:00:00.000Z');
    expect(line).toContain('does not say whom it waits on');
    expect(line).not.toContain('no person owes an answer');
  });
});

describe('a dated decision naming the owner by his handle holds its issue (c110, J29 on ISS-2321 and ISS-2337)', () => {
  const owner = namesGoneBy({ name: 'Lê Đức Chương', email: 'chuongld@sidcorp.co' }); // i18n-allow: a Vietnamese display name with accents
  const iss2321 = {
    issueId: 'ISS-2321',
    until: new Date('2026-12-31T12:00:00Z'),
    condition: null,
    decision:
      'c16-c19 landed e257d52377. Remaining c13 waits on chuongld naming the rke2-sidcorp cluster admin (asked 12:08Z, message yo9rzmsTx6dZteXt3); then the stg probe runs.',
    why: 'Waits on chuongld: the stg-hub deployment needs a cluster admin nobody on record holds',
  };
  const iss2337 = {
    issueId: 'ISS-2337',
    until: new Date('2026-12-31T12:00:00Z'),
    condition: null,
    decision:
      'Waits on chuongld: the runner workflow push needs his word (message bvPqDuP9xSEK7pqFF); nothing else to build.',
    why: 'Waits on chuongld for the workflow push',
  };
  const queuedForMaster = {
    issueId: 'ISS-2288',
    until: new Date('2026-12-30T12:00:00Z'),
    condition: null,
    decision:
      "Mine, not a person's: c9, c11 and c116 are re-judged by the live judge after batch b77 deploys; a fail goes to a new round then.",
    why: 'Queued for the next live judge',
  };
  const at = new Date('2026-12-29T19:00:00Z');

  it('reads the handle, the short name and the name without accents as that person', () => {
    expect(owner).toEqual(expect.arrayContaining(['chuongld', 'Chuong', 'Le Duc Chuong']));
    for (const why of [
      'waits on chuongld for the push',
      'waits on Chuong to confirm',
      'Chuong must sign',
    ])
      expect([why, namesWhatItWaitsOn({ condition: null, decision: null, why }, owner)]).toEqual([
        why,
        true,
      ]);
  });

  it('holds both decisions that wait on chuongld, and leaves the master queue listed', () => {
    const held = heldByDecision([iss2321, iss2337, queuedForMaster], at, (d) =>
      namesWhatItWaitsOn(d, owner),
    );
    expect([...held].sort()).toEqual(['ISS-2321', 'ISS-2337']);
  });

  it('still lists a decision that names nobody, however the owner is named', () => {
    const nobody = {
      ...iss2337,
      decision: 'Waits on no person: read on the next release.',
      why: 'Only a release shows it',
    };
    expect(namesWhatItWaitsOn(nobody, owner)).toBe(false);
  });
});

describe('a hold on its date alone leaves the unnamed-hold line until that date (ISS-2283 c134, FB-1823)', () => {
  // Sidcorp Mail ISS-76, as its master wrote it on 2026-12-30 10:18Z
  const iss76 = {
    issueId: 'ISS-76',
    until: new Date('2027-01-06T01:00:00Z'),
    condition: null,
    decision: 'hold until the mail-tester report expires',
    why: 'waits on no person, only the date: the mail-tester report expires',
  };
  const at = (why: string, decision: string | null = null) => ({ ...iss76, decision, why });
  const silent16h = new Date('2026-12-31T02:00:00Z');

  it('reads a hold on its date alone, or on what falls due by then, as saying what it waits on', () => {
    for (const d of [
      iss76,
      at('waits only on its date'),
      at(`${DATE_ONLY_WORDS.replace('<what falls due by then>', 'the certificate renews')}`),
      at('Waits on nobody: the vendor quota resets by then.'),
    ])
      expect([d.why, holdSaysWhatItWaitsOn(d, people)]).toEqual([d.why, true]);
  });

  it('still lists a queue note, a release wait and a bare carry-on (c110, c135)', () => {
    for (const why of [
      'queued behind the next batch',
      'Waits on no person: read on the next release.',
      'Carries on the hold of 2026-12-29T11:40Z; its reason stands.',
      'waits on no person',
    ])
      expect([why, holdSaysWhatItWaitsOn(at(why), people)]).toEqual([why, false]);
    expect(holdSaysWhatItWaitsOn({ ...iss76, until: null }, people)).toBe(false);
  });

  it('holds ISS-76 off the list until 2027-01-06T01:00Z, then lists it again', () => {
    const read = (now: Date) =>
      heldByDecision([iss76], now, (d) => holdSaysWhatItWaitsOn(d, people));
    expect([...read(silent16h)]).toEqual(['ISS-76']);
    expect([...read(new Date('2027-01-06T01:00:01Z'))]).toEqual([]);
    expect([...heldByDecision([iss76], silent16h, (d) => namesWhatItWaitsOn(d, people))]).toEqual(
      [],
    );
  });

  it('the held line teaches the date-only wording and that a standing hold needs no new record', () => {
    const line = staleWorkLine([
      {
        issueId: 'q',
        key: 'ISS-31',
        status: 'open',
        hours: 30,
        lastActivityAt: '2026-12-26T14:00:00.000Z',
        holder: 'the project master',
        heldUntil: until.toISOString(),
      },
    ]);
    expect(line).toContain(`\`${DATE_ONLY_WORDS}\``);
    expect(line).toContain('needs no new record while that date is to come');
    expect(line).toContain('it is yours to move');
  });
});
