import { describe, expect, it } from 'vitest';
import { duplicatesOf } from './same-decision.js';

// @direct-test-of packages/core/src/questions/same-decision.ts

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

  it('the gwork iPhone agreement case: a differently worded question with no thread naming the first one’s issue repeats it', () => {
    const dup = duplicatesOf([
      {
        id: '437091ec-0000-4000-8000-000000000001',
        createdAt: at(0),
        words: 'may the iphone app go out?',
        issueKey: 'GW-41',
      },
      {
        id: 'd086a8b5-0000-4000-8000-000000000002',
        createdAt: at(900),
        words: 'asked in chat about gw-41: is the iphone build agreed?',
      },
    ]);
    expect(dup.get('d086a8b5-0000-4000-8000-000000000002')).toBe(
      '437091ec-0000-4000-8000-000000000001',
    );
  });

  it('a question naming another by its id repeats it, and a third naming the repeat joins the same original', () => {
    const dup = duplicatesOf([
      {
        id: '437091ec-0000-4000-8000-000000000001',
        createdAt: at(0),
        words: 'may the iphone app go out?',
      },
      {
        id: 'd086a8b5-0000-4000-8000-000000000002',
        createdAt: at(10),
        words: 'same as 437091ec: agreed?',
      },
      { id: 'e1e1e1e1-0000-4000-8000-000000000003', createdAt: at(20), words: 'see d086a8b5' },
    ]);
    expect(dup.get('d086a8b5-0000-4000-8000-000000000002')).toBe(
      '437091ec-0000-4000-8000-000000000001',
    );
    expect(dup.get('e1e1e1e1-0000-4000-8000-000000000003')).toBe(
      '437091ec-0000-4000-8000-000000000001',
    );
  });

  it('a separate decision about the same app is never grouped: not by a shared thread, its own issue, or an issue two questions stand on', () => {
    const dup = duplicatesOf([
      {
        id: 'q1',
        createdAt: at(0),
        words: 'may the iphone app go out?',
        issueKey: 'GW-41',
        thread: 'rid\u0000tmid',
      },
      {
        id: 'price',
        createdAt: at(5),
        words: 'which price for the iphone app on gw-41?',
        issueKey: 'GW-41',
        thread: 'rid\u0000tmid',
      },
      {
        id: 'icon',
        createdAt: at(8),
        words: 'which icon does the iphone app use?',
        thread: 'rid\u0000tmid',
      },
      {
        id: 'q2',
        createdAt: at(900),
        words: 'asked in chat about gw-41: is the iphone build agreed?',
      },
    ] as Parameters<typeof duplicatesOf>[0]);
    expect(dup.has('price')).toBe(false);
    expect(dup.has('icon')).toBe(false);
    expect(dup.has('q2'), 'two open questions stand on GW-41: naming it picks neither').toBe(false);
  });

  it('a question on its own issue naming another issue in passing is its own decision (ISS-2432 c2)', () => {
    const dup = duplicatesOf([
      { id: 'release', createdAt: at(0), words: 'may the iphone app go out?', issueKey: 'ISS-41' },
      {
        id: 'price',
        createdAt: at(5),
        words: 'once iss-41 is agreed, which price should the iphone app carry in japan?',
        issueKey: 'ISS-42',
      },
    ]);
    expect(dup.has('price')).toBe(false);
  });
});
