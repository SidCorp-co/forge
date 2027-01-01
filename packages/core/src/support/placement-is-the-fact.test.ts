// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/one-answerer-placed.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/health.ts
import { describe, expect, it } from 'vitest';
import { MASTER_WAIT_MINUTES, masterWaitOf } from './health.js';
import { answererAfterPlacement } from './one-answerer-placed.js';
import { BELONGING_TEACHING } from './receiver-turn.js';
import { answersMessage } from './thread-answer.js';

const at = (m: number) => new Date(Date.UTC(2026, 11, 24, 10, m));

describe('the answerer and the voiced project of one message are one fact (ISS-2193 D)', () => {
  it('a master answerer follows the project the receiver placed the message on (red before: orvio stayed)', () => {
    expect(answererAfterPlacement({ by: 'master', project: 'orvio' }, ['epod', 'orvio'])).toEqual({
      by: 'master',
      project: 'epod',
      projects: ['epod', 'orvio'],
    });
    expect(answererAfterPlacement({ by: 'master', project: 'orvio' }, ['epod'])).toEqual({
      by: 'master',
      project: 'epod',
    });
  });
  it('a session answerer, or a message placed on nothing, is left alone', () => {
    expect(answererAfterPlacement({ by: 'session', project: 'orvio' }, ['epod'])).toBeNull();
    expect(answererAfterPlacement({ by: 'master', project: 'orvio' }, [])).toBeNull();
    expect(answererAfterPlacement(null, ['epod'])).toBeNull();
  });
});

describe('a post answers only a message handed to its master before it (ISS-2193 C)', () => {
  it('a post written before the message was placed answers nothing (red before: any later-than-arrival post answered)', () => {
    expect(answersMessage(at(48), { createdAt: at(42), handedAt: at(50) })).toBe(false);
  });
  it('a post after the hand-on answers; with no placement time, after arrival', () => {
    expect(answersMessage(at(54), { createdAt: at(49), handedAt: at(50) })).toBe(true);
    expect(answersMessage(at(54), { createdAt: at(49) })).toBe(true);
    expect(answersMessage(at(40), { createdAt: at(49) })).toBe(false);
  });
});

describe('the receiver is taught whose a thread message is (ISS-2193 E)', () => {
  it('names the belonging rule and to name both when unsure', () => {
    expect(BELONGING_TEACHING).toMatch(
      /belongs to that project unless it plainly concerns another/,
    );
    expect(BELONGING_TEACHING).toMatch(/name both/);
  });
});

describe('a message waiting on its master over ten minutes is a visible wait (ISS-2193 criterion 6)', () => {
  const min = (n: number) => n * 60_000;
  it('N is ten minutes', () => expect(MASTER_WAIT_MINUTES).toBe(10));
  it('counts the unanswered member messages of the room past N, with the oldest', () => {
    const owed = [
      { rid: 'r', sinceMs: min(30) },
      { rid: 'r', sinceMs: min(12) },
      { rid: 'r', sinceMs: min(3) },
      { rid: 'other', sinceMs: min(99) },
      { rid: 'r', sinceMs: min(99), core: true },
    ];
    expect(masterWaitOf(owed, 'r')).toEqual({ n: 2, oldestMin: 30 });
  });
  it('says nothing when none waits past N (the answered one is no longer on the owed list)', () => {
    expect(masterWaitOf([{ rid: 'r', sinceMs: min(9) }], 'r')).toBeNull();
    expect(masterWaitOf([], 'r')).toBeNull();
  });
  it('counts no message the owed list shows as answered by another project (ISS-2288 c178)', () => {
    expect(masterWaitOf([{ rid: 'r', sinceMs: min(50), answered: true }], 'r')).toBeNull();
  });
});
