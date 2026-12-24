import { describe, expect, it } from 'vitest';
import { OWNER_EVENING_ASK } from '../owner-evening-ask.js';
import { noticeLinesMissing, noticeMissingNote } from './master-draft-notice.js';

const share =
  'Scheduled agent runs, last 24h: 4 of 7 took an action (57%); 3 scheduled reads found no change and woke no agent';
const asks = 'ISS-2047 waits on the owner (decision)';

describe('a draft read against the owner notice it answers', () => {
  it('flags a draft that leaves the share line out', () => {
    expect(
      noticeLinesMissing('One ask waits on you: ISS-2047, a decision.', [asks, share]),
    ).toEqual([share]);
    expect(noticeMissingNote([share])).toContain('never left out');
  });

  it('does not flag a draft that carries the share in other words', () => {
    const draft =
      'ISS-2047 needs your decision. Of 7 scheduled runs, 4 acted (57%), 3 woke nobody.';
    expect(noticeLinesMissing(draft, [asks, share])).toEqual([]);
    expect(noticeMissingNote([])).toBe('');
  });

  it('judges no line that holds no number', () => {
    expect(noticeLinesMissing('hello', ['nothing slipped'])).toEqual([]);
  });
});

describe('the notice teaches that no line is left out', () => {
  it('says every line is said, reworded and never dropped', () => {
    expect(OWNER_EVENING_ASK).toMatch(/every line/i);
    expect(OWNER_EVENING_ASK).toMatch(/never left out/i);
    expect(OWNER_EVENING_ASK).toContain('master-draft-checks');
  });
});
