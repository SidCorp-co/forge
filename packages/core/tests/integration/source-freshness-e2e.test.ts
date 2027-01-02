/**
 * ISS-1543 (REQ-117 BC-8): a landing that touches what a stored source rests on marks it stale, the
 * per-project read names the rule and the age, a rewrite is the re-check and sets verifiedAt, and an
 * unanchored write is warned about. Against real Postgres.
 *
 * @direct-test-of packages/core/src/knowledge/freshness.ts
 * @direct-test-of packages/core/src/knowledge/upsert.ts
 * @direct-test-of packages/core/src/knowledge/routes.ts
 * @direct-test-of packages/core/src/run-context/read.ts
 */
import type { SourceFreshness } from '@forge/contracts/knowledge';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { flagKnowledgeForChange } from '../../src/knowledge/recheck.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestRunSession,
  createTestUser,
  rows,
} from '../helpers/factories.js';

const w = { projectId: '', admin: '', adminId: '' };
const own = (slug: string) => `/api/projects/${w.projectId}/knowledge/${slug}`;
const fresh = async () =>
  (await api(w.admin, 'GET', `/api/projects/${w.projectId}/source-freshness`))
    .body as unknown as SourceFreshness;
const ANCHORED = {
  kind: 'reference',
  title: 'Anchored',
  body: 'The upsert door writes one entry per slug.',
  source: 'packages/core/src/knowledge/upsert.ts:upsertKnowledgeEntries',
  scope: 'every knowledge write',
  recheckWhen: 'upsert.ts moves',
  type: 'fact',
};

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  const project = await createTestProject(admin.id);
  w.projectId = project.id;
  await addProjectMember(w.projectId, admin.id, 'owner');
  w.admin = await userToken(admin.id);
  w.adminId = admin.id;
});

describe('source freshness', () => {
  it('a write sets verifiedAt, and a change to its anchor marks it stale naming the rule', async () => {
    const put = await api(w.admin, 'PUT', own('zz-anchored'), ANCHORED);
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).not.toHaveProperty('warnings');
    const read = (await api(w.admin, 'GET', own('zz-anchored'))).body as {
      metadata: { verifiedAt?: string };
    };
    expect(read.metadata.verifiedAt).toBeTruthy();
    expect((await fresh()).stale).toBe(0);

    await flagKnowledgeForChange(w.projectId, {
      by: 'ISS-1',
      paths: ['packages/core/src/knowledge/upsert.ts'],
      text: '',
      rules: [],
    });
    const f = await fresh();
    expect(f.stale).toBe(1);
    expect(f.items[0]).toMatchObject({
      ref: 'zz-anchored',
      rule: 'stale_source_owes_recheck',
      by: 'ISS-1',
    });
  });

  it('a run reaching it while stale is a finding counted per use, never a person or an earlier reach', async () => {
    const device = await createTestDevice(w.adminId);
    const run = await createTestRunSession(w.projectId, device, new Date(), null);
    const [session] = await rows<{ id: string }>(
      sql`SELECT id FROM agent_sessions WHERE pipeline_run_id = ${run}`,
    );
    const reach = (sessionId: string | null, how: string, at: string) =>
      db.execute(sql`INSERT INTO run_context_reaches (project_id, agent_session_id, kind, ref, how, created_at)
        VALUES (${w.projectId}, ${sessionId}, 'knowledge', 'zz-anchored', ${how}, ${at}::timestamptz)`);
    await reach(session?.id ?? null, 'get', '2020-01-01T00:00:00Z');
    await reach(null, 'get', new Date().toISOString());
    expect((await fresh()).usesWhileStale).toBe(0);
    await reach(session?.id ?? null, 'get', new Date().toISOString());
    await reach(session?.id ?? null, 'search', new Date().toISOString());
    const f = await fresh();
    expect(f.usesWhileStale).toBe(2);
    expect(f.items).toContainEqual(
      expect.objectContaining({
        ref: 'zz-anchored',
        rule: 'stale_source_used_without_recheck',
        usesWhileStale: 2,
      }),
    );
  });

  it('a rewrite is the re-check: the mark clears', async () => {
    expect((await api(w.admin, 'PUT', own('zz-anchored'), ANCHORED)).status).toBe(200);
    expect((await fresh()).stale).toBe(0);
  });

  it('a source naming nothing a change can meet is warned and then listed without an anchor', async () => {
    const put = await api(w.admin, 'PUT', own('zz-prose'), {
      ...ANCHORED,
      source: 'the owner said so',
      recheckWhen: 'when things change',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(JSON.stringify(put.body)).toContain('SOURCE_ANCHOR_MISSING');
    const f = await fresh();
    expect(f.items.find((i) => i.ref === 'zz-prose')?.rule).toBe('source_without_anchor');
    expect(f.withoutAnchor).toBe(1);
  });
});
