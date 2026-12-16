// @direct-test-of packages/core/src/release-batch/release-held-facts.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const headHeldBy = vi.fn();
vi.mock('./head-already-tagged.js', () => ({ headHeldBy: (...a: unknown[]) => headHeldBy(...a) }));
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
  ({ state, version: '1.0.0', landedOn: null, releasedAt: null, ...over }) as unknown as Part;

beforeEach(() => headHeldBy.mockReset());

describe('heldFactsOf', () => {
  it('reads the held head for a draft on every read, withHeld or not', async () => {
    headHeldBy.mockResolvedValue({ version: '0.9.0' });
    expect((await heldFactsOf('p', [part('draft')], false)).headHeldBy).toBe('0.9.0');
    expect((await heldFactsOf('p', [part('draft')], true)).headHeldBy).toBe('0.9.0');
  });

  it('asks nothing where no part is a draft', async () => {
    const r = await heldFactsOf('p', [part('shipped')], true);
    expect(r.headHeldBy).toBeNull();
    expect(headHeldBy).not.toHaveBeenCalled();
  });

  it('reads promotions only on the release page', async () => {
    headHeldBy.mockResolvedValue(null);
    const landed = part('landed', { landedOn: 'dev', releasedAt: new Date() });
    expect((await heldFactsOf('p', [landed], false)).promotedBy.size).toBe(0);
    expect((await heldFactsOf('p', [landed], true)).promotedBy.get('1.0.0')).toBe(7);
  });
});
