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
 * @direct-test-of packages/core/src/support/rule-findings.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  projectsHoldingRules,
  readLedgerRules,
  readRuleLedgerCheck,
} from '../../src/knowledge/index.js';
import { ruleFindingsOwed } from '../../src/support/index.js';
import { runDailyBars } from '../../src/support/reply-bars-daily.js';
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
  return res.body as {
    unheldRules?: {
      count: number;
      detail: string;
      rules: { slug: string; level: string; owner: string }[];
    };
  };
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
    // ISS-2286 c6: the line names the guide that teaches the card, and sends an org rule's card to
    // the org door, never to a project entry the knowledge door refuses
    const detail = read.unheldRules?.detail ?? '';
    expect(detail).toContain('/api/guides/memory-and-knowledge.md');
    expect(detail).toContain('PUT /api/orgs/<orgId>/knowledge/<slug>');
    expect(detail).not.toMatch(/takes its card from a project entry/);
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

  it('holds an org ruling in the ledger and on the unheld list, owned by the org, until the org ruling is carded (ISS-1539, ISS-1563)', async () => {
    await db.execute(sql`
      INSERT INTO org_knowledge_entries (org_id, slug, title, body, injection)
      SELECT org_id, v.slug, v.title, 'An owner ruling.', 'always'
        FROM projects, (VALUES ('zz-org-bare', 'Org bare'), ('zz-org-carded', 'Org carded'), ('zz-org-guide', 'Org guide')) AS v(slug, title)
       WHERE projects.id = ${w.projectId}::uuid`);
    await db.execute(sql`
      UPDATE org_knowledge_entries SET injection = 'on_demand' WHERE slug = 'zz-org-guide'`);
    const before = (await status()).unheldRules as {
      rules: { slug: string; origin?: string }[];
    };
    expect(before.rules.find((r) => r.slug === 'zz-org-bare')).toMatchObject({ origin: 'org' });
    expect(before.rules.map((r) => r.slug)).toContain('zz-org-carded');
    expect(before.rules.map((r) => r.slug)).not.toContain('zz-org-guide');

    const [held] = (await db.execute(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    )) as unknown as { org_id: string }[];
    const put = await api(w.admin, 'PUT', `/api/orgs/${held?.org_id}/knowledge/zz-org-carded`, {
      title: 'Org carded',
      body: 'An owner ruling.',
      ...SOURCED,
      ruleCard: CARD,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const after = (await status()).unheldRules as { rules: { slug: string }[] };
    expect(after.rules.map((r) => r.slug)).toContain('zz-org-bare');
    expect(after.rules.map((r) => r.slug)).not.toContain('zz-org-carded');

    const ledger = await readLedgerRules(w.projectId);
    expect(ledger.find((r) => r.slug === 'zz-org-bare')).toMatchObject({
      origin: 'org',
      owner: 'the org',
      log: [],
    });
    expect(ledger.find((r) => r.slug === 'zz-org-carded')).toMatchObject({
      origin: 'org',
      owner: 'delivery master',
    });
  });

  it('serves the ledger with the level, owner and log: no card reads level none, an org ruling edited twice logs two edits (ISS-1539 c3)', async () => {
    await db.execute(sql`
      INSERT INTO org_knowledge_entries (org_id, slug, title, body, injection)
      SELECT org_id, 'zz-org-edited', 'Org edited', 'First text.', 'always'
        FROM projects WHERE projects.id = ${w.projectId}::uuid`);
    await db.execute(
      sql`UPDATE org_knowledge_entries SET body = 'Second text.' WHERE slug = 'zz-org-edited'`,
    );
    await db.execute(
      sql`UPDATE org_knowledge_entries SET body = 'Third text.' WHERE slug = 'zz-org-edited'`,
    );

    const res = await api(w.admin, 'GET', `/api/projects/${w.projectId}/rule-ledger`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const read = res.body as {
      total: number;
      unheld: number;
      rules: {
        slug: string;
        origin: string;
        level: string;
        owner: string;
        log: unknown[];
        logNote: string | null;
      }[];
    };
    const bySlug = (slug: string) => read.rules.find((r) => r.slug === slug);
    // a rule with no card: level named `none`, an owner, never omitted
    expect(bySlug('zz-many-00')).toMatchObject({
      origin: 'project',
      level: 'none',
      owner: 'the project',
    });
    expect(bySlug('zz-many-00')?.logNote).toContain('never kept');
    // a carded rule: the card's own level and owner
    expect(bySlug('zz-org-carded')).toMatchObject({ level: 'refuse', owner: 'delivery master' });
    // an org ruling edited twice: two log entries, and the log says what it does not hold
    const edited = bySlug('zz-org-edited');
    expect(edited).toMatchObject({ origin: 'org', level: 'none', owner: 'the org' });
    expect(edited?.log).toHaveLength(2);
    expect(edited?.logNote).toContain('never kept');
    expect(read.unheld).toBe(read.rules.filter((r) => r.level === 'none').length);
    // the unheld list on the status names level and owner too
    const unheld = (await status()).unheldRules?.rules ?? [];
    expect(unheld.find((r) => r.slug === 'zz-many-00')).toMatchObject({
      level: 'none',
      owner: 'the project',
    });
  });
});

describe('the rules ledger log', () => {
  it('serves a project rule edited twice with two text edits and its card change, and says what the log cannot hold (ISS-1539 c3, third round)', async () => {
    const put = (body: string, extra: Record<string, unknown> = {}) =>
      api(w.admin, 'PUT', own('zz-edited-twice'), {
        kind: 'rule',
        title: 'Edited twice',
        body,
        ...SOURCED,
        ...extra,
      });
    expect((await put('First text.')).status).toBe(200);
    expect((await put('Second text.', { ruleCard: CARD })).status).toBe(200);
    expect((await put('Third text.')).status).toBe(200);
    const res = await api(w.admin, 'GET', `/api/projects/${w.projectId}/rule-ledger`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rules = (
      res.body as {
        rules: { slug: string; log: { change: string; by: string }[]; logNote: string | null }[];
      }
    ).rules;
    const edited = rules.find((r) => r.slug === 'zz-edited-twice');
    expect(edited?.log.map((e) => e.change).sort()).toEqual(
      ['card set', 'text changed', 'text changed'].sort(),
    );
    expect(
      edited?.log.filter((e) => e.change === 'text changed').every((e) => e.by === 'unknown'),
    ).toBe(true);
    expect(edited?.logNote).toContain('never kept');
  });
});

describe('the daily check over the ledger (ISS-1539 criterion 2)', () => {
  const checked = async () =>
    (await status()).unheldRules as unknown as {
      checked: {
        check: string;
        lastFoundAt: string | null;
        red: { slug: string; firstSeen: string | null }[];
      };
    };
  const daily = () =>
    runDailyBars({
      now: () => new Date(Date.UTC(2026, 11, 3, 12)),
      projects: async () => [w.projectId],
      rooms: async () => [],
      cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
      records: async () => [],
      ideas: async () => [],
      handIdeas: async () => 0,
      debt: async () => ({
        feedbackOpen: 0,
        feedbackUnlinked: 0,
        issuesOpen: 0,
        issuesUnlinked: 0,
        requirementsDraft: 0,
        requirementsAgreed: 0,
        workflowsNotUpdated: 0,
        total: 0,
        sharePercent: 100,
      }),
    });
  const mine = (b: { projectId: string; room: string; rule: string }) =>
    b.projectId === w.projectId && b.rule === 'rule_without_card' && b.room === 'zz-daily-planted';

  it('a planted rule with no card is red naming its slug, first seen once the daily run records it, once a day', async () => {
    const put = await api(w.admin, 'PUT', own('zz-daily-planted'), {
      kind: 'rule',
      title: 'Daily planted',
      body: 'No card.',
      ...SOURCED,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await checked()).checked.red).toContainEqual({
      slug: 'zz-daily-planted',
      firstSeen: null,
    });
    expect((await readRuleLedgerCheck(w.projectId)).ok).toBe(false);
    expect(await ruleFindingsOwed(w.projectId, await readRuleLedgerCheck(w.projectId))).toEqual([]);

    const first = await daily();
    expect(first.breaches.filter(mine)).toEqual([
      expect.objectContaining({ stage: 'observed', reopened: [] }),
    ]);
    const read = await checked();
    expect(read.checked.check).toBe('rule_without_card');
    expect(read.checked.lastFoundAt).not.toBeNull();
    expect(read.checked.red).toContainEqual({ slug: 'zz-daily-planted', firstSeen: '2026-12-03' });
    expect(
      await ruleFindingsOwed(w.projectId, await readRuleLedgerCheck(w.projectId)),
    ).toContainEqual({ slug: 'zz-daily-planted', firstSeen: '2026-12-03' });

    expect((await daily()).breaches.filter(mine)).toEqual([]);
  });

  it('a card written takes the rule off the red list and out of what the master is owed', async () => {
    const put = await api(w.admin, 'PUT', own('zz-daily-planted'), {
      kind: 'rule',
      title: 'Daily planted',
      body: 'No card.',
      ...SOURCED,
      ruleCard: CARD,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await checked()).checked.red.map((r) => r.slug)).not.toContain('zz-daily-planted');
    expect(
      (await ruleFindingsOwed(w.projectId, await readRuleLedgerCheck(w.projectId))).map(
        (r) => r.slug,
      ),
    ).not.toContain('zz-daily-planted');
  });
});

// The run was handed its own project list in every test above, so none exercised the visit itself: the
// forge project holds one `operations` room, `projectsOf` never listed it, and no run recorded a rule.
describe('the daily rule check visits the projects that hold rules (ISS-1539 criterion 2, judge k217)', () => {
  it('a project with no user room and a card-less rule is visited and red naming the slug; one with no rules is not', async () => {
    const owner = await createTestUser({ verified: true });
    const bare = await createTestProject(owner.id);
    const ruled = await createTestProject(owner.id);
    await addProjectMember(ruled.id, owner.id, 'owner');
    const token = await userToken(owner.id);
    const put = await api(token, 'PUT', `/api/projects/${ruled.id}/knowledge/zz-unvisited-rule`, {
      kind: 'rule',
      title: 'Unvisited',
      body: 'No card, and no user room in this project.',
      ...SOURCED,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);

    const held = await projectsHoldingRules();
    expect(held).toContain(ruled.id);
    expect(held).not.toContain(bare.id);

    const visited: string[] = [];
    const out = await runDailyBars({
      now: () => new Date(Date.UTC(2026, 11, 4, 12)),
      rooms: async () => [],
      cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
      records: async () => [],
      ideas: async () => [],
      handIdeas: async () => 0,
      blocked: async () => [],
      debt: async () => ({
        feedbackOpen: 0,
        feedbackUnlinked: 0,
        issuesOpen: 0,
        issuesUnlinked: 0,
        requirementsDraft: 0,
        requirementsAgreed: 0,
        workflowsNotUpdated: 0,
        total: 0,
        sharePercent: 100,
      }),
      ruleCheck: async (projectId) => {
        visited.push(projectId);
        return readRuleLedgerCheck(projectId);
      },
    });
    expect(visited).toContain(ruled.id);
    expect(visited).not.toContain(bare.id);
    expect(
      out.breaches.filter((b) => b.projectId === ruled.id && b.rule === 'rule_without_card'),
    ).toEqual([
      expect.objectContaining({ room: 'zz-unvisited-rule', stage: 'observed', reopened: [] }),
    ]);
  });
});
