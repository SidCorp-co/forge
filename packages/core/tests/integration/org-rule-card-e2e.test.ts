/**
 * ISS-2286 (ISS-1563 c4, c5): a ruling of the organization keeps its own spec card, a project write
 * carrying a card never copies the ruling into the project, and every write answers the card it left.
 * Against real Postgres.
 *
 * @direct-test-of packages/core/src/knowledge/rule-ledger.ts
 * @direct-test-of packages/core/src/knowledge/org-knowledge.ts
 * @direct-test-of packages/core/src/knowledge/upsert.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { readLedgerRules, readRuleLedgerCheck } from '../../src/knowledge/index.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const w = { projectId: '', orgId: '', admin: '' };
const RULING = 'zz-org-ruling';
const orgDoor = () => `/api/orgs/${w.orgId}/knowledge/${RULING}`;
const own = (slug: string) => `/api/projects/${w.projectId}/knowledge/${slug}`;
const SOURCED = { source: 'ISS-1563', scope: 'every project', recheckWhen: 'the ledger changes' };
const TEXT = { title: 'An org ruling', body: 'Nothing holds this ruling but this line.' };
const CARD = {
  violation: 'A release cut closes an issue whose live criterion failed',
  sensor: 'the close transition',
  level: 'refuse',
  threshold: 'one failed live criterion',
  redTest: 'close-live-criterion-e2e',
  owner: 'delivery master',
};
const unheld = async () => (await readRuleLedgerCheck(w.projectId)).unheld.map((r) => r.slug);

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  const project = await createTestProject(admin.id);
  w.projectId = project.id;
  await addProjectMember(w.projectId, admin.id, 'owner');
  w.admin = await userToken(admin.id);
  const rows = (await db.execute(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}`,
  )) as unknown as { org_id: string }[];
  w.orgId = rows[0]?.org_id ?? '';
});

describe('a spec card on an organization ruling', () => {
  it('refuses a project card over the ruling, naming the organization door, and copies nothing', async () => {
    const written = await api(w.admin, 'PUT', orgDoor(), { ...TEXT, ...SOURCED });
    expect(written.status, JSON.stringify(written.body)).toBe(200);
    const put = await api(w.admin, 'PUT', own(RULING), {
      kind: 'rule',
      ...TEXT,
      ...SOURCED,
      ruleCard: CARD,
    });
    expect(put.status).toBe(422);
    expect(JSON.stringify(put.body)).toContain(`PUT /api/orgs/${w.orgId}/knowledge/${RULING}`);
    const served = await api(w.admin, 'GET', own(RULING));
    expect((served.body as { origin: string }).origin).toBe('org');
    expect(await unheld()).toContain(RULING);
  });

  it('keeps the card on the ruling: the write answers it and both reads carry it', async () => {
    const put = await api(w.admin, 'PUT', orgDoor(), {
      ...TEXT,
      ...SOURCED,
      ruleCard: CARD,
      ruleCardWhy: 'the owner asked',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ ruleCard: CARD, ruleCardLog: [{ change: 'card set' }] });
    const served = await api(w.admin, 'GET', own(RULING));
    expect(served.body).toMatchObject({ origin: 'org', metadata: { ruleCard: CARD } });
    expect(await unheld()).not.toContain(RULING);
    const listed = (await readLedgerRules(w.projectId)).find((r) => r.slug === RULING);
    expect(listed).toMatchObject({ origin: 'org', owner: 'delivery master' });

    const rewrite = await api(w.admin, 'PUT', orgDoor(), {
      ...TEXT,
      ...SOURCED,
      body: 'Rewritten.',
    });
    expect(rewrite.body).toMatchObject({ ruleCard: CARD, ruleCardLog: [{ change: 'card set' }] });
  });

  it('answers the card a project write left, so its writer can tell it landed', async () => {
    const put = await api(w.admin, 'PUT', own('zz-own-rule'), {
      kind: 'rule',
      title: 'Own',
      body: 'A rule of this project alone.',
      ...SOURCED,
      ruleCard: CARD,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ ruleCard: CARD, ruleCardLog: [{ change: 'card set' }] });
  });
});
