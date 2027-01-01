import { describe, expect, it } from 'vitest';
import { OWNER_EVENING_ASK } from '../owner-evening-ask.js';
import { noticeLinesMissing, noticeMissingNote } from './master-draft-notice.js';
import { askIdOfLine, askTailOf, withoutAskTail } from './owner-ask-store.js';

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

describe('the evening notice (ISS-2047 c4, ISS-2288 c180)', () => {
  it("says every line is said in the master's own words, never dropped, and reads the draft first", () => {
    expect(OWNER_EVENING_ASK).toMatch(/every other line/i);
    expect(OWNER_EVENING_ASK).toMatch(/never left out/i);
    expect(OWNER_EVENING_ASK).toContain('master-draft-checks');
  });

  it('teaches reading each open ask where it came from and where its work runs, settling one found done and leaving it out', () => {
    // red before: the notice said every line is said and never left out, and named no read and no settle
    expect(OWNER_EVENING_ASK).toMatch(/thread it came from/);
    expect(OWNER_EVENING_ASK).toMatch(/channel that carries its work/);
    expect(OWNER_EVENING_ASK).toMatch(/status done/);
    expect(OWNER_EVENING_ASK).toMatch(/where it was told/);
    expect(OWNER_EVENING_ASK).toMatch(/leave it out/);
  });
});

describe("an open ask's line, read by its figures alone (ISS-2288 c180)", () => {
  const ask = {
    id: '4b6f2e1a-9c3d-4e58-8a71-0d2c5f6e7b89',
    projectId: 'a1b2c3d4-0000-4000-8000-000000000001',
    source: 'Forge-Communicate agenfold thread, 2026-12-30',
  };
  const line = `deploy the export fix (chuongld, carried by master); open; due 2026-12-31 09:00 UTC${askTailOf(ask)}`;

  it('carries the id, the source and the settling call, and gives the id back', () => {
    expect(line).toContain(`ask ${ask.id}`);
    expect(line).toContain(`from ${ask.source}`);
    expect(line).toContain(`PATCH /api/projects/${ask.projectId}/support/owner-asks/${ask.id}`);
    expect(askIdOfLine(line)).toBe(ask.id);
    expect(askIdOfLine(share)).toBeNull();
    expect(withoutAskTail(line)).not.toContain(ask.id);
  });

  it('is not carried by a figure of its id or its source, only of its own words', () => {
    expect(noticeLinesMissing('4 of 7 acted; ask 4b6f2e1a settled on 30', [line])).toEqual([line]);
    expect(noticeLinesMissing('the export fix was due on the 31st', [line])).toEqual([]);
  });
});
