import { describe, expect, it } from 'vitest';
import { withReadMemo } from '../db/read-memo.js';
import { completionStandingsOf, offerStandings } from './standing-share.js';

type Listed = Awaited<ReturnType<Parameters<typeof offerStandings>[1]>>;
const listed = [
  { id: 'r1', standing: { state: 'agreed', coverage: [{ code: 'BC-1', issues: [] }] } },
] as unknown as Listed;

describe('the standings a listing offers the rest of its read', () => {
  it('hands every reader the one read-only answer, never a copy made for each', async () => {
    await withReadMemo(async () => {
      await offerStandings('p', async () => listed);
      const rows = [{ id: 'r1' }] as unknown as Parameters<typeof completionStandingsOf>[1];
      const [one, two] = await Promise.all([
        completionStandingsOf('p', rows),
        completionStandingsOf('p', rows),
      ]);
      expect(two.get('r1')).toBe(one.get('r1'));
      expect(Object.isFrozen(one.get('r1')?.coverage)).toBe(true);
    });
  });
});
