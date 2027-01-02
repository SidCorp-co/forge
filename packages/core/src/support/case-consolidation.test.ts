// @direct-test-of packages/core/src/support/case-consolidation.ts
// @direct-test-of packages/core/src/timer-registry.ts
// ISS-1535 c4: the duplicate kept cases reach the cleanup run weekly, through a timer core runs.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({
  records: [] as { projectId: string; slug: string; title: string; scope: string | null }[],
  off: new Set<string>(),
  debts: [] as { projectId: string; item: { kind: string; check: string; detail: string } }[],
}));

vi.mock('../knowledge/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../knowledge/index.js')>()),
  selectCaseRecordsFromKnowledge: async () => held.records,
  taughtBody: async (slug: string) => `<${slug}>`,
}));
vi.mock('../cleanup/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../cleanup/index.js')>()),
  recordForgeDebt: async (debt: (typeof held.debts)[number]) => {
    held.debts.push(debt);
    return true;
  },
}));
vi.mock('../steward/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../steward/index.js')>()),
  stewardStanceOf: async (projectId: string) => ({ enabled: !held.off.has(projectId) }),
}));

const { coreTimers } = await import('../timer-registry.js');

const rec = (projectId: string, slug: string, title: string, scope: string | null = null) => ({
  projectId,
  slug,
  title,
  scope,
});

beforeEach(() => {
  held.debts.length = 0;
  held.off.clear();
  held.records = [
    rec('p-twins', 'case-a', 'CSV export drops the size column', 'AdminHub export'),
    rec('p-twins', 'case-b', 'Export drops size column in CSV', 'AdminHub export'),
    rec('p-twins', 'case-c', 'Label print needs the printer profile'),
    rec('p-single', 'case-d', 'CSV export drops the size column', 'AdminHub export'),
    rec('p-off', 'case-e', 'Order sync stalls at midnight'),
    rec('p-off', 'case-f', 'Order sync stalls at midnight again'),
  ];
});

const timer = () => coreTimers().find((t) => t.name === 'case-consolidation');

describe('the weekly case consolidation (ISS-1535 c4)', () => {
  it('is a cluster timer core runs once a week', () => {
    const t = timer();
    expect(t?.kind).toBe('cluster');
    expect(t && 'cron' in t ? t.cron : null).toMatch(/^\d+ \d+ \* \* [0-6]$/);
  });

  it('opens one debt carrying the brief and the twins for a project holding them', async () => {
    held.off.add('p-off');
    await timer()?.run();
    expect(held.debts.map((d) => d.projectId)).toEqual(['p-twins']);
    const [debt] = held.debts;
    expect(debt?.item).toMatchObject({ kind: 'simplify', check: 'case-duplicates' });
    expect(debt?.item.detail).toContain('<case-consolidation-brief>');
    expect(debt?.item.detail).toMatch(/Groups that read alike: \(1\) case-a \+ case-b\.$/);
  });

  it('opens nothing where no two records read alike, or the steward is off (negative)', async () => {
    held.records = held.records.filter((r) => r.projectId !== 'p-twins');
    held.off.add('p-off');
    await timer()?.run();
    expect(held.debts).toEqual([]);
  });
});
