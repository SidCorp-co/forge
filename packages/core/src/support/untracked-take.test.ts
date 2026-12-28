import { describe, expect, it } from 'vitest';
import { type UntrackedTake, untrackedTakeNote } from './untracked-take.js';

const take = (n: number): UntrackedTake => ({
  projectId: 'p',
  conversation: `conv-${n}`,
  message: `msg-${n}`,
  thread: 'T1',
  node: `node-${n}`,
  revision: n + 1,
  what: `ask number ${n}`,
  askedAt: new Date(`2026-12-27T1${n}:0${n}:00Z`),
  answeredAt: null,
});

describe('FB-1640: the untracked-take note names every ask it counts (ISS-2288 c128)', () => {
  it('gives each ask its words, time and own close call, so the master can close the one meant', () => {
    const note = untrackedTakeNote([take(1), take(2), take(3), take(4)]);
    expect(note).toContain('4 asks');
    for (const n of [1, 2, 3, 4]) {
      expect(note).toContain(`"ask number ${n}" (1${n}:0${n} UTC)`);
      expect(note).toContain(
        `POST /api/conversations/conv-${n}/tree/place {"message":"msg-${n}","revision":${n + 1},"acts":[{"act":"close","node":"node-${n}","state":"closed"}]}`,
      );
    }
  });

  it('bounds the list at five and says the rest show once those are dealt with', () => {
    const note = untrackedTakeNote([1, 2, 3, 4, 5, 6, 7].map((n) => take(n % 10)));
    expect(note.match(/tree\/place/g)).toHaveLength(5);
    expect(note).toContain('2 more show once these are closed or taken');
    expect(untrackedTakeNote([])).toBe('');
  });
});
