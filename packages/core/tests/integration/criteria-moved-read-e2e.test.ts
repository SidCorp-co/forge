/**
 * ISS-2093 c9: a criterion a close moved out reads as moved to where it went, never passed, in the
 * criteria read and in the verdict door's refusal.
 *
 * @direct-test-of packages/core/src/issues/criteria/moved.ts
 */

import { describe, expect, it } from 'vitest';
import { call, close, landed, lease, useCloseScopeWorld } from '../helpers/close-scope-world.js';
import { ok } from '../helpers/ecosystem-world.js';

useCloseScopeWorld();

interface Read {
  criteria: { n: number }[];
  retired: { n: number; movedTo: unknown; supersededBy: unknown }[];
}

const criteriaOf = async (id: string) =>
  ok(await call('owner', 'GET', `/api/issues/${id}/criteria`)) as unknown as Read;

describe('a moved criterion is discharged, and says where it went (ISS-2093)', () => {
  it('reads movedTo on the closed issue and names it where its number is judged', async () => {
    const { id } = await landed(['the field is listed', 'the field is sortable']);
    const next = await landed(['the next batch keeps its own'], 'open');
    await lease(id);
    const r = await close(id, { unmet: [{ criterion: 2, to: { issue: next.key } }] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);

    const read = await criteriaOf(id);
    expect(read.criteria.map((c) => c.n)).toEqual([1]);
    expect(read.retired).toHaveLength(1);
    expect(read.retired[0]).toMatchObject({
      n: 2,
      movedTo: { issue: next.key, criterion: 2 },
      supersededBy: null,
    });

    const judged = await call('other', 'POST', `/api/issues/${id}/verdicts`, {
      criterion: 2,
      verdict: 'skipped',
      reason: 'nothing to reach',
      identity: { kind: 'commit', sha: 'ab12'.repeat(10) },
      evidence: [],
    });
    expect(judged.status).toBe(422);
    expect(JSON.stringify(judged.json)).toContain(`criterion 2 moved to ${next.key} criterion 2`);
    expect(JSON.stringify(judged.json)).toContain('never passed');
  });
});
