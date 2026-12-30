// @direct-test-of packages/core/src/workflows/health-read.ts
// ISS-2304: a design's health parsed every stored revision's document on each read, where its rules read one or two.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const parsed = vi.hoisted(() => ({ n: 0 }));
vi.mock('./schema.js', async (real) => {
  const mod = await real<typeof import('./schema.js')>();
  return {
    ...mod,
    readStoredWorkflow: (raw: unknown) => {
      parsed.n++;
      return mod.readStoredWorkflow(raw);
    },
  };
});

const { revisionOf } = await import('./health-read.js');

const document = JSON.parse(
  readFileSync(
    new URL('../../tests/fixtures/workflows/post-discharge.design.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;

describe('a stored design revision as its health reads it', () => {
  it('parses its document only when a rule reads it, and then once', () => {
    parsed.n = 0;
    const r = revisionOf({
      revision: 3,
      document,
      decision: 'approved',
      decided_at: '2026-12-01T00:00:00.000Z',
      proposed_at: '2026-11-30T00:00:00.000Z',
    });
    expect(r.revision).toBe(3);
    expect(r.decidedAt?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(parsed.n).toBe(0);
    expect(r.document?.steps.length).toBeGreaterThan(0);
    expect(r.document).toBe(r.document);
    expect(parsed.n).toBe(1);
  });

  it('reads an unparseable document as none, once', () => {
    parsed.n = 0;
    const r = revisionOf({
      revision: 1,
      document: { nope: true },
      decision: null,
      decided_at: null,
      proposed_at: '2026-11-30T00:00:00.000Z',
    });
    expect(r.document).toBeNull();
    expect(r.document).toBeNull();
    expect(r.decidedAt).toBeNull();
    expect(parsed.n).toBe(1);
  });
});
