/**
 * ISS-1539 (REQ-117 BC-1): the rules of a project are one ledger, the knowledge entries of kind
 * `rule`, and a rule with no spec card is UNHELD: shown on the project status, never refused. A card
 * written moves it out of the list, a rewrite sending none keeps it, a malformed one is refused by
 * name, and the card's changes are logged. Against real Postgres.
 *
 * @direct-test-of packages/core/src/knowledge/rule-ledger.ts
 * @direct-test-of packages/core/src/knowledge/upsert.ts
 * @direct-test-of packages/core/src/project-status/unheld-rules.ts
 * @direct-test-of packages/core/src/project-status/optional-sections.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const w = { projectId: '', admin: '' };
const own = (slug: string) => `/api/projects/${w.projectId}/knowledge/${slug}`;
const SOURCED = {
  source: 'ISS-1539, REQ-117 BC-1',
  scope: 'this project',
  recheckWhen: 'the rule ledger changes',
};
const CARD = {
  violation: 'A release cut closes an issue whose live criterion failed',
  sensor: 'the close transition',
  level: 'refuse',
  threshold: 'one failed live criterion',
  redTest: 'close-live-criterion-e2e',
  owner: 'delivery master',
};
const status = async () => {
  const res = await api(w.admin, 'GET', `/api/projects/${w.projectId}/status?days=7`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { unheldRules?: { count: number; rules: { slug: string }[] } };
};
const metadata = async (slug: string) => {
  const rows = (await db.execute(
    sql`SELECT metadata FROM knowledge_entries WHERE project_id = ${w.projectId} AND slug = ${slug}`,
  )) as unknown as { metadata: Record<string, unknown> }[];
  return rows[0]?.metadata ?? {};
};

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  const project = await createTestProject(admin.id);
  w.projectId = project.id;
  await addProjectMember(w.projectId, admin.id, 'owner');
  w.admin = await userToken(admin.id);
});

describe('the rules ledger', () => {
  it('lists a rule written with no card as unheld, and writes it (observe, never refuse)', async () => {
    const put = await api(w.admin, 'PUT', own('zz-planted-no-card'), {
      kind: 'rule',
      title: 'A planted rule',
      body: 'Nothing holds this rule but this line.',
      ...SOURCED,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const read = await status();
    expect(read.unheldRules?.rules.map((r) => r.slug)).toContain('zz-planted-no-card');
  });

  it('moves the rule out of the list once its card is written, and logs who, when and why', async () => {
    const put = await api(w.admin, 'PUT', own('zz-planted-no-card'), {
      kind: 'rule',
      title: 'A planted rule',
      body: 'Nothing holds this rule but this line.',
      ...SOURCED,
      ruleCard: CARD,
      ruleCardWhy: 'the owner asked for a harness home',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await status()).unheldRules).toBeUndefined();
    const meta = await metadata('zz-planted-no-card');
    const log = meta.ruleCardLog as { change: string; why: string; at: string; by: string }[];
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ change: 'card set', why: 'the owner asked for a harness home' });
  });

  it('keeps the card through a rewrite that sends none, and logs a changed card once', async () => {
    const rewrite = await api(w.admin, 'PUT', own('zz-planted-no-card'), {
      kind: 'rule',
      title: 'A planted rule',
      body: 'Rewritten text.',
      ...SOURCED,
    });
    expect(rewrite.status, JSON.stringify(rewrite.body)).toBe(200);
    expect((await metadata('zz-planted-no-card')).ruleCard).toMatchObject({ level: 'refuse' });
    const changed = await api(w.admin, 'PUT', own('zz-planted-no-card'), {
      kind: 'rule',
      title: 'A planted rule',
      body: 'Rewritten text.',
      ...SOURCED,
      ruleCard: { ...CARD, level: 'reopen' },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const log = (await metadata('zz-planted-no-card')).ruleCardLog as { change: string }[];
    expect(log.map((e) => e.change)).toEqual(['card set', 'card changed']);
  });

  it('refuses a malformed card by name and path, and a card on a guide', async () => {
    const bad = await api(w.admin, 'PUT', own('zz-bad-card'), {
      kind: 'rule',
      title: 'Bad card',
      body: 'x',
      ...SOURCED,
      ruleCard: { ...CARD, level: 'block' },
    });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('ruleCard/level');
    const guide = await api(w.admin, 'PUT', own('zz-guide-card'), {
      kind: 'guide',
      title: 'A guide',
      body: 'x',
      ...SOURCED,
      ruleCard: CARD,
    });
    expect(guide.status).toBe(422);
    expect(JSON.stringify(guide.body)).toContain('only a rule holds a spec card');
  });

  it('names every unheld rule, past the 25 a list row cap would cut (ISS-1539)', async () => {
    const slugs = Array.from({ length: 30 }, (_, n) => `zz-many-${String(n).padStart(2, '0')}`);
    for (const slug of slugs) {
      const put = await api(w.admin, 'PUT', own(slug), {
        kind: 'rule',
        title: `Planted ${slug}`,
        body: 'No card.',
        ...SOURCED,
      });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
    }
    const read = (await status()).unheldRules;
    expect(read?.count).toBeGreaterThanOrEqual(30);
    expect(read?.rules).toHaveLength(read?.count ?? -1);
    const named = new Set(read?.rules.map((r) => r.slug));
    for (const slug of slugs) expect(named.has(slug), slug).toBe(true);
  });
});
