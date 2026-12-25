import { describe, expect, it } from 'vitest';
import { duplicatesOf } from './open-facts.js';

// @direct-test-of packages/core/src/questions/open-facts.ts
// ISS-2228 c2 / ISS-2229 c2: one matter asked twice is one ask, whatever the words.

const at = (min: number) => new Date(Date.UTC(2026, 11, 24, 6, min));

describe('duplicatesOf', () => {
  it('links a question to an earlier one with the same words', () => {
    const dup = duplicatesOf([
      { id: 'a', createdAt: at(0), words: 'ship the iphone app?' },
      { id: 'b', createdAt: at(5), words: 'ship the iphone app?' },
    ]);
    expect(dup.get('b')).toBe('a');
    expect(dup.has('a')).toBe(false);
  });

  it('links the pair of 12-24 (gwork, the iPhone app): different words, put in the same chat thread', () => {
    const dup = duplicatesOf([
      {
        id: '437091ec',
        createdAt: at(0),
        words: 'may the iphone app go out?',
        thread: 'rid\u0000tmid',
      },
      {
        id: 'd086a8b5',
        createdAt: at(900),
        words: 'asked in chat about the iphone app: ship it?',
        thread: 'rid\u0000tmid',
      },
      { id: 'other', createdAt: at(910), words: 'a different matter', thread: 'rid\u0000other' },
    ]);
    // red before: only identical words linked, so both stood as separate asks with duplicateOf null
    expect(dup.get('d086a8b5')).toBe('437091ec');
    expect(dup.has('other')).toBe(false);
  });
});
