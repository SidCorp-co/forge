/**
 * ISS-1732: the room agent's check of a draft before it posts: lines against the 3-line shape and the
 * thread's one-post-per-15-minutes standing, as facts. Each planted red names its limit.
 *
 * @direct-test-of packages/core/src/support/draft-check.ts
 */
import { describe, expect, it } from 'vitest';
import { draftFacts, readsProductTerms } from './draft-check.js';

const NOW = new Date('2026-12-20T10:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const base = {
  operations: true,
  previous: null,
  now: NOW,
  roles: ['technical'],
  keyPrefixes: ['ISS'],
};

describe('the draft check before a post', () => {
  it('planted red: a 5-line draft in an operations room names the 3-line limit', () => {
    const out = draftFacts({ ...base, text: 'one\ntwo\nthree\nfour\nfive' });
    expect(out.lines).toBe(5);
    expect(out.flags).toHaveLength(1);
    expect(out.flags[0]).toContain('over the 3-line limit');
    expect(out.flags[0]).toContain('5 lines, the bar is 3');
  });

  it('boundary: exactly 3 lines passes, and a short draft breaks nothing', () => {
    expect(draftFacts({ ...base, text: 'a\nb\nc' }).flags).toEqual([]);
    expect(draftFacts({ ...base, text: 'Done.' }).note).toContain('keeps both limits');
  });

  it('a room that is not an operations room keeps 5 lines, and a 6th names the room-reply shape', () => {
    expect(draftFacts({ ...base, operations: false, text: 'a\nb\nc\nd\ne' }).flags).toEqual([]);
    const out = draftFacts({ ...base, operations: false, text: 'a\nb\nc\nd\ne\nf' });
    expect(out.flags).toEqual([
      expect.stringContaining('off the room-reply shape (ROOM_REPLY_LENGTH): it runs 6 lines'),
    ]);
  });

  it('planted red: an option block with no recommendation is named in any room, and once in an operations room', () => {
    const text = 'Which rule? Reply 1 or 2\n1) Flat - simple\n2) Weight - fair';
    expect(draftFacts({ ...base, operations: false, text }).flags.join()).toContain(
      'option block with no line recommending',
    );
    expect(draftFacts({ ...base, text }).flags).toHaveLength(1);
  });

  it('planted red: a second post 4 min after the last, the person silent, names the budget and the edit', () => {
    const out = draftFacts({
      ...base,
      text: 'ok',
      previous: { at: ago(4), messageId: 'M1', personWroteSince: false },
    });
    expect(out.flags[0]).toContain('one-post-per-15-minutes');
    expect(out.flags[0]).toContain('support.edit');
    expect(out.budget).toContain('holds for 11 more min');
  });

  describe('a reply to a product role holds no technical detail (ISS-2040)', () => {
    const sha = '4f1c2ab09d7e6b3a58c0d1e2f3a4b5c6d7e8f901';
    const run = '9d2b7c14-3e5f-4a68-b7c9-0d1e2f3a4b5c';
    it.each([
      ['a 40-hex commit', `The fix is live, commit ${sha}.`, `commit sha "${sha}"`],
      ['a run id', `Run ${run} finished it.`, 'run or record id "9d2b7c14"'],
      ['an issue key', 'ISS-12 is done.', 'issue key "ISS-12"'],
    ])('planted red: %s is flagged, and an engineer may have it', (_, text, named) => {
      const flags = draftFacts({ ...base, roles: ['product'], text }).flags.join();
      expect(flags).toContain('technical detail to a product role');
      expect(flags).toContain(named);
      expect(draftFacts({ ...base, text }).flags).toEqual([]);
    });

    it('passes plain product terms, an order number included', () => {
      const text = 'It is live: order 100012345678 now shows its label.';
      expect(draftFacts({ ...base, roles: ['product'], text }).flags).toEqual([]);
    });

    it('a role the record does not hold, or an owner who is also technical, reads product terms', () => {
      expect(readsProductTerms([])).toBe(true);
      expect(readsProductTerms(['product', 'technical'])).toBe(true);
      expect(readsProductTerms(['user'])).toBe(true);
      expect(readsProductTerms(['technical', 'maintenance'])).toBe(false);
    });
  });

  it('the budget is clear once the person wrote again or fifteen minutes passed', () => {
    const wrote = draftFacts({
      ...base,
      text: 'ok',
      previous: { at: ago(4), messageId: 'M1', personWroteSince: true },
    });
    const late = draftFacts({
      ...base,
      text: 'ok',
      previous: { at: ago(15), messageId: 'M1', personWroteSince: false },
    });
    expect(wrote.flags).toEqual([]);
    expect(late.flags).toEqual([]);
  });
});
