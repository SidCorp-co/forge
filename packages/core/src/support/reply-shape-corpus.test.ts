// @direct-test-of packages/core/src/support/reply-shape.ts
// @direct-test-of packages/core/src/support/reply-lead.ts
// @direct-test-of packages/core/src/support/reply-pictured.ts

import { describe, expect, it } from 'vitest';
import corpus from './reply-shape.corpus.fixture.json' with { type: 'json' };
import { type ReplayVisual, shapeFindingsIn } from './reply-shape.js';

const JUDGED = new Set([
  'ROOM_REPLY_OUTCOME_NOT_FIRST',
  'ROOM_REPLY_LENGTH',
  'ROOM_REPLY_FLOW_NO_PICTURE',
  'ROOM_REPLY_CHOICE_NO_PICTURE',
]);

const judged = (draft: string, pictures: readonly string[]) =>
  shapeFindingsIn(draft, undefined, pictures as ReplayVisual[])
    .map((f) => f.rule)
    .filter((r) => JUDGED.has(r));

describe('every draft the judges sent, and lines of the same class no judge sent, read as expected (ISS-2318 c3, c4)', () => {
  it.each(corpus.map((c) => [`${c.judge} ${c.label}`, c] as const))('%s', (_, c) => {
    expect(judged(c.draft, c.pictures)).toEqual(c.expect);
  });

  it('the corpus holds both judges, announcing lines and their controls alike', () => {
    const judges = corpus.filter((c) => c.judge !== 'unseen');
    expect(judges.filter((c) => c.judge === 'J18')).toHaveLength(48);
    expect(judges).toHaveLength(106);
    expect(corpus.filter((c) => c.judge === 'unseen').length).toBeGreaterThan(90);
  });
});
