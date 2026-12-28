// @direct-test-of packages/core/src/issues/stale.ts
// @direct-test-of packages/core/src/issues/room-name.ts
// @direct-test-of packages/core/src/masters/owed-stale.ts
// ISS-2283 c110 (FB-1647): SidChat's master was nudged at 20:41Z on 27 December 2026 with 77 rows
// "unblocked, nobody acting", each held by a dated decision naming a person the room's way ("anh
// Thanh", "Lucy", "Gray"), none a Forge account. Planted red: only a role word or an account name was
// read as a wait, so every row was listed.
import { describe, expect, it } from 'vitest';
import { staleWorkLine } from '../masters/owed-stale.js';
import { heldByDecision, namesWhatItWaitsOn } from './stale.js';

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
  'chị Lan reviews the Vietnamese strings first', // i18n-allow: a room's own words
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
