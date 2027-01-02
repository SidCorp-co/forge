/**
 * ISS-1543 (REQ-117 BC-8): the freshness measure names the rule a stale or anchorless source breaks.
 * @direct-test-of packages/core/src/knowledge/freshness.ts
 */
import { describe, expect, it } from 'vitest';
import { type FreshnessEntry, freshnessOf, verifiedAtOf } from './freshness.js';
import { anchorsMet, anchorsOf } from './recheck.js';

const NOW = new Date('2026-12-04T00:00:00Z');
const entry = (o: Partial<FreshnessEntry>): FreshnessEntry => ({
  slug: 'a-guide',
  kind: 'guide',
  source: 'packages/core/src/knowledge/upsert.ts:upsertKnowledgeEntries',
  recheckWhen: 'upsert.ts moves',
  metadata: { verifiedAt: '2026-11-01T00:00:00Z' },
  mapAnchors: [],
  ...o,
});

describe('freshnessOf', () => {
  it('lists nothing for an anchored, unflagged source', () => {
    const f = freshnessOf([entry({})], [], NOW);
    expect(f).toMatchObject({ sources: 1, stale: 0, withoutAnchor: 0, unverified: 0, items: [] });
  });

  it('a planted change meeting the anchor goes red naming stale_source_owes_recheck, with its age', () => {
    const anchors = anchorsOf(entry({}).source, entry({}).recheckWhen);
    const matched = anchorsMet(anchors, {
      by: 'ISS-9',
      paths: ['packages/core/src/knowledge/upsert.ts'],
      text: '',
      rules: [],
    });
    expect(matched.length).toBeGreaterThan(0);
    const flagged = entry({
      kind: 'rule',
      metadata: { recheckDue: { since: '2026-11-24T00:00:00Z', by: 'ISS-9', matched } },
    });
    const f = freshnessOf([flagged], [], NOW);
    expect(f.stale).toBe(1);
    expect(f.servedWhileStale).toBe(1);
    expect(f.oldestStaleDays).toBe(10);
    expect(f.unverified).toBe(1);
    expect(f.items[0]).toMatchObject({
      rule: 'stale_source_owes_recheck',
      by: 'ISS-9',
      ageDays: 10,
    });
  });

  it('a stale source a run used is a finding naming stale_source_used_without_recheck, per use', () => {
    const due = { since: '2026-11-24T00:00:00Z', by: 'ISS-9', matched: ['upsert.ts'] };
    const used = entry({ slug: 'used', metadata: { recheckDue: due } });
    const idle = entry({ slug: 'idle', metadata: { recheckDue: due } });
    const f = freshnessOf([used, idle], [], NOW, new Map([['used', 3]]));
    expect(f.usesWhileStale).toBe(3);
    expect(f.items.filter((i) => i.rule === 'stale_source_used_without_recheck')).toEqual([
      expect.objectContaining({ ref: 'used', usesWhileStale: 3, by: 'ISS-9' }),
    ]);
    expect(freshnessOf([idle], [], NOW, new Map([['idle', 0]])).usesWhileStale).toBe(0);
  });

  it('names a source with no anchor and a lesson with none, without counting them stale', () => {
    const f = freshnessOf(
      [entry({ source: 'the owner said so', recheckWhen: 'when things change' })],
      [
        {
          number: 4,
          status: 'approved',
          anchor: null,
          invalidAt: null,
          invalidBy: null,
          approvedAt: null,
        },
        {
          number: 5,
          status: 'held',
          anchor: 'packages/core/src/x.ts',
          invalidAt: new Date('2026-12-01T00:00:00Z'),
          invalidBy: 'ISS-3 changed packages/core/src/x.ts',
          approvedAt: null,
        },
      ],
      NOW,
    );
    expect(f.withoutAnchor).toBe(2);
    expect(f.stale).toBe(1);
    expect(f.items.map((i) => `${i.ref}:${i.rule}`).sort()).toEqual([
      'L-4:source_without_anchor',
      'L-5:stale_source_owes_recheck',
      'a-guide:source_without_anchor',
    ]);
  });

  it('reads verifiedAt from metadata only when it is a string', () => {
    expect(verifiedAtOf({ verifiedAt: '2026-11-01T00:00:00Z' })).toBe('2026-11-01T00:00:00Z');
    expect(verifiedAtOf({ verifiedAt: 5 })).toBeNull();
    expect(verifiedAtOf(null)).toBeNull();
  });
});
