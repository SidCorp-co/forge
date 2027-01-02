// @direct-test-of packages/core/src/release-batch/release-held-facts.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const headHeldBy = vi.fn();
vi.mock('./head-already-tagged.js', () => ({
  headHeldBy: (...a: unknown[]) => headHeldBy(...a),
  landedAfter: (...a: unknown[]) => landedAfter(...(a as [])),
  recordedInNoRelease: async () => false,
}));
const landedAfter = vi.fn(async () => false);
const residueReleasesOf = vi.fn(async (_p: string, _ids: readonly string[]) => new Map());
vi.mock('../pipeline/index.js', () => ({
  releaseReadRuns: vi.fn(async () => [{ roster: ['a', 'b', 'd'] }]),
}));
vi.mock('./residue.js', () => ({
  residueOf: (ids: string[]) => ids,
  residueReleasesOf: (p: string, ids: readonly string[]) => residueReleasesOf(p, ids),
}));
const closeRefusalHeld = vi.fn(async (_ids: readonly string[]) => new Set<string>());
vi.mock('./unclosed-hold.js', () => ({
  closeRefusalHeld: (ids: readonly string[]) => closeRefusalHeld(ids),
}));
vi.mock('../issues/index.js', () => ({
  issueDisplayIds: async (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, `ISS-${id.toUpperCase()}`])),
}));
vi.mock('./promotion-standing.js', () => ({ mergedPromotionOf: vi.fn(async () => 7) }));
vi.mock('../project-config/index.js', () => ({
  readReleasePath: vi.fn(async () => ({
    ok: true,
    path: { production: { declaration: { deploysFrom: 'main' } } },
  })),
}));

import { heldFactsOf } from './release-held-facts.js';
import type { Part } from './release-read-views.js';

const part = (state: string, over: Partial<Part> = {}) =>
  ({
    state,
    version: '1.0.0',
    issueIds: [],
    landedOn: null,
    releasedAt: null,
    ...over,
  }) as unknown as Part;

beforeEach(() => headHeldBy.mockReset());

describe('heldFactsOf', () => {
  it('reads the held head for a draft on every read, withHeld or not', async () => {
    headHeldBy.mockResolvedValue({ version: '0.9.0' });
    expect((await heldFactsOf('p', [part('draft')], false)).headHeldBy).toBe('0.9.0');
    expect((await heldFactsOf('p', [part('draft')], true)).headHeldBy).toBe('0.9.0');
  });

  it('reads late from the draft issues against the holding release cut (FB-1411)', async () => {
    const cutAt = new Date('2026-12-01T00:00:00Z');
    headHeldBy.mockResolvedValue({ version: '0.9.0', cutAt });
    landedAfter.mockResolvedValueOnce(true);
    const r = await heldFactsOf(
      'p',
      [part('draft', { issueIds: ['a', 'b'] }), part('shipped', { issueIds: ['c'] })],
      false,
    );
    expect(r.headHeldLate).toBe(true);
    expect(landedAfter).toHaveBeenCalledWith(['a', 'b'], cutAt);
  });

  it('asks nothing where no part is a draft', async () => {
    const r = await heldFactsOf('p', [part('shipped')], true);
    expect(r.headHeldBy).toBeNull();
    expect(headHeldBy).not.toHaveBeenCalled();
  });

  // FB-1630 c2, ISS-2276 c7/c34: each issue names the release holding its own landing, never the head's holder or the union
  it('names each issue beside its own release, oldest first, and none where one issue is new work', async () => {
    headHeldBy.mockResolvedValue({ version: '0.35.0' });
    const at = (d: string) => new Date(`2026-12-${d}T00:00:00Z`);
    residueReleasesOf.mockResolvedValue(
      new Map([
        ['a', { version: '0.34.0', releasedAt: at('20'), refusedCode: 'CLOSE_CRITERION_UNPLACED' }],
        ['b', { version: '0.33.0', releasedAt: at('10'), refusedCode: null }],
        ['d', { version: '0.34.0', releasedAt: at('20'), refusedCode: 'CLOSE_CRITERION_UNBUILT' }],
      ]),
    );
    closeRefusalHeld.mockResolvedValue(new Set(['a']));
    const draft = (ids: string[]) => part('draft', { issueIds: ids });
    expect((await heldFactsOf('p', [draft(['a', 'b', 'd'])], false)).residueHeldBy).toEqual([
      { issueId: 'b', displayId: 'ISS-B', version: '0.33.0', refused: null },
      { issueId: 'a', displayId: 'ISS-A', version: '0.34.0', refused: 'CLOSE_CRITERION_UNPLACED' },
      { issueId: 'd', displayId: 'ISS-D', version: '0.34.0', refused: null },
    ]);
    expect((await heldFactsOf('p', [draft(['a', 'c'])], false)).residueHeldBy).toBeNull();
    expect((await heldFactsOf('p', [draft([])], false)).residueHeldBy).toBeNull();
    headHeldBy.mockResolvedValue(null);
    expect(
      (await heldFactsOf('p', [draft(['b'])], false)).residueHeldBy?.map((r) => r.version),
    ).toEqual(['0.33.0']);
  });

  it('reads promotions only on the release page', async () => {
    headHeldBy.mockResolvedValue(null);
    const landed = part('landed', { landedOn: 'dev', releasedAt: new Date() });
    expect((await heldFactsOf('p', [landed], false)).promotedBy.size).toBe(0);
    expect((await heldFactsOf('p', [landed], true)).promotedBy.get('1.0.0')).toBe(7);
  });
});
