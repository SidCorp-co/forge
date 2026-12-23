// @direct-test-of packages/core/src/knowledge/teaching.ts
// @direct-test-of packages/core/src/knowledge/teaching-routes.ts
// @direct-test-of packages/core/src/knowledge/teaching-rules.ts
// @direct-test-of packages/core/src/guides/registry.ts
// @direct-test-of packages/core/src/guides/routes.ts
// @direct-test-of packages/core/drizzle/migrations/0756_what_teaches_an_agent_is_a_validated_snapshot_and_five_guides_move_into_it.sql
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const OPERATOR = 'operator@teaching.test';
vi.hoisted(() => {
  process.env.ADMIN_EMAILS = 'operator@teaching.test';
});

import { TEACHING_TEXT_MAX_BYTES } from '@forge/contracts/teaching';
import { db } from '../../src/db/client.js';
import {
  contract,
  issueKeys,
  pluginCommands,
  unmountedRoutes,
} from '../../src/guides/guide-lints.fixture.js';
import { TAUGHT_GUIDES } from '../../src/knowledge/index.js';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const w = { orgId: '', p1: '', p2: '', admin: '', member: '', operator: '' };
const SLUG = 'guide-monitoring';
const org = (rest: string) => `/api/orgs/${w.orgId}/teaching${rest}`;
const project = (id: string, rest: string) => `/api/projects/${id}/teaching${rest}`;
const platform = (rest: string) => `/api/admin/teaching${rest}`;
const served = async (token: string | null, path: string) => (await api(token, 'GET', path)).body;
const monitoringAt = async (id: string) =>
  String((await served(w.admin, `/api/projects/${id}/guides/monitoring.md`)).text);
const codeOf = (body: Body) => JSON.stringify(body).match(/TEACHING_[A-Z_]+/)?.[0];
const write = (path: string, text: string, extra: Body = {}) =>
  api(path.startsWith('/api/admin') ? w.operator : w.admin, 'PUT', path, {
    title: 'Monitoring',
    body: text,
    reason: 'a conversation settled this wording',
    ...extra,
  });
const activate = (path: string, id: string, token = w.admin) =>
  api(token, 'POST', `${path}-snapshots/${id}/activate`);
const idOf = (r: { body: Body }) => String(r.body.id);

beforeAll(async () => {
  const admin = await createTestUser({ verified: true });
  const member = await createTestUser({ verified: true });
  const operator = await createTestUser({ verified: true, email: OPERATOR });
  const first = await createTestProject(admin.id);
  w.orgId = first.orgId;
  w.p1 = first.id;
  w.p2 = (await createTestProject(admin.id, { orgId: w.orgId })).id;
  await addProjectMember(w.p1, admin.id, 'owner');
  await addProjectMember(w.p2, admin.id, 'owner');
  await db.execute(sql`
    INSERT INTO organization_members (org_id, user_id, role) VALUES (${w.orgId}, ${member.id}, 'member')`);
  w.admin = await userToken(admin.id);
  w.member = await userToken(member.id);
  w.operator = await userToken(operator.id);
});

describe('what the migration seeded', () => {
  it('serves each guide core no longer carries from the platform snapshot, with no credential', async () => {
    for (const slug of TAUGHT_GUIDES) {
      const got = await api(null, 'GET', `/api/guides/${slug}.md`);
      expect(got.status, slug).toBe(200);
      expect(String(got.body.text).length, slug).toBeGreaterThan(800);
    }
  });

  it('refuses a text no tier holds by name and never answers from a default in core', async () => {
    const got = await api(w.admin, 'GET', org('/guide-no-such-text'));
    expect(got.status).toBe(404);
    expect(codeOf(got.body)).toBe('TEACHING_TEXT_MISSING');
  });

  it('refuses a member who is not an org admin, and writes nothing', async () => {
    const got = await api(w.member, 'PUT', org(`/${SLUG}`), { title: 't', body: 'b', reason: 'r' });
    expect(got.status).toBe(403);
  });
});

describe('a write is a candidate until it is activated', () => {
  it('changes nothing for a reader until activation, then only for the tier it names', async () => {
    const seeded = await monitoringAt(w.p1);
    const candidate = await write(project(w.p1, `/${SLUG}`), 'PROJECT-ONE reading of monitoring');
    expect(candidate.status, JSON.stringify(candidate.body)).toBe(200);
    expect(candidate.body).toMatchObject({ state: 'candidate', scope: 'project' });
    expect(await monitoringAt(w.p1)).toBe(seeded);
    const live = await activate(project(w.p1, ''), idOf(candidate));
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect(live.body).toMatchObject({ state: 'active', activatedBy: expect.any(String) });
    expect(await monitoringAt(w.p1)).toContain('PROJECT-ONE');
    expect(await monitoringAt(w.p2)).toBe(seeded);
    expect(String((await api(null, 'GET', '/api/guides/monitoring.md')).body.text)).toBe(seeded);
  });

  it('lets a project override its org, and an org override its platform', async () => {
    const candidate = await write(org(`/${SLUG}`), 'ORG reading of monitoring');
    await activate(org(''), idOf(candidate));
    expect(await monitoringAt(w.p2)).toContain('ORG reading');
    expect(await monitoringAt(w.p1)).toContain('PROJECT-ONE');
    expect(String((await api(null, 'GET', '/api/guides/monitoring.md')).body.text)).not.toContain(
      'ORG',
    );
  });

  it('shows a person who changed what, when and why', async () => {
    const got = await api(w.admin, 'GET', project(w.p1, ''));
    const snapshots = got.body.snapshots as { state: string; reason: string; createdBy: string }[];
    expect(snapshots[0]).toMatchObject({
      state: 'active',
      reason: 'a conversation settled this wording',
    });
    expect(snapshots[0]?.createdBy).toEqual(expect.any(String));
    expect(got.body.effective).toEqual(
      expect.arrayContaining([expect.objectContaining({ slug: SLUG, from: 'project' })]),
    );
  });
});

describe('a candidate that would break what agents read is refused by name and the active set stays', () => {
  it('refuses a text over the session budget', async () => {
    const before = await monitoringAt(w.p1);
    const got = await write(project(w.p1, `/${SLUG}`), 'x'.repeat(TEACHING_TEXT_MAX_BYTES + 1));
    expect(got.status).toBe(422);
    expect(codeOf(got.body)).toBe('TEACHING_TEXT_OVER_BUDGET');
    expect(await monitoringAt(w.p1)).toBe(before);
  });

  it('refuses a text teaching a door this build does not serve', async () => {
    const got = await write(project(w.p1, `/${SLUG}`), 'ok', { doors: ['no.such.door'] });
    expect(got.status).toBe(422);
    expect(codeOf(got.body)).toBe('TEACHING_DOOR_UNKNOWN');
    expect(JSON.stringify(got.body)).toContain('no.such.door');
  });

  it('refuses a project override of a slug a lower tier locked', async () => {
    const locked = await write(org(`/${SLUG}`), 'ORG LOCKED reading', { locked: true });
    await activate(org(''), idOf(locked));
    const got = await write(project(w.p2, `/${SLUG}`), 'mine');
    expect(got.status).toBe(409);
    expect(codeOf(got.body)).toBe('TEACHING_LOCKED');
    const unlocked = await write(org(`/${SLUG}`), 'ORG reading again', { locked: false });
    await activate(org(''), idOf(unlocked));
  });

  it('refuses to activate a snapshot this tier does not hold', async () => {
    const got = await activate(project(w.p1, ''), '00000000-0000-4000-8000-000000000001');
    expect(got.status).toBe(404);
    expect(codeOf(got.body)).toBe('TEACHING_SNAPSHOT_UNKNOWN');
  });
});

describe('activation is atomic and one step back', () => {
  it('lets exactly one of two candidates built on the same set become active', async () => {
    const a = await write(project(w.p2, `/${SLUG}`), 'RACE A');
    const b = await write(project(w.p2, `/${SLUG}`), 'RACE B');
    const [x, y] = await Promise.all([
      activate(project(w.p2, ''), idOf(a)),
      activate(project(w.p2, ''), idOf(b)),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect(codeOf(x.status === 409 ? x.body : y.body)).toBe('TEACHING_CANDIDATE_STALE');
    const active = await db.execute(sql`
      SELECT count(*)::int AS n FROM teaching_snapshots
       WHERE project_id = ${w.p2} AND state = 'active'`);
    expect((active as unknown as { n: number }[])[0]?.n).toBe(1);
    expect(await monitoringAt(w.p2)).toMatch(/RACE [AB]/);
  });

  it('puts the previous valid set back in one call, and refuses a second step back', async () => {
    const first = await write(project(w.p1, `/${SLUG}`), 'FIRST of two');
    await activate(project(w.p1, ''), idOf(first));
    const second = await write(project(w.p1, `/${SLUG}`), 'SECOND of two');
    await activate(project(w.p1, ''), idOf(second));
    expect(await monitoringAt(w.p1)).toContain('SECOND');
    const back = await api(w.admin, 'POST', project(w.p1, '-snapshots/rollback'), {
      reason: 'the second wording confused a room',
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await monitoringAt(w.p1)).toContain('FIRST');
    const stale = await activate(project(w.p1, ''), idOf(second));
    expect(codeOf(stale.body)).toBe('TEACHING_CANDIDATE_STALE');
  });

  it('refuses a rollback where nothing earlier is held', async () => {
    const fresh = await createTestProject((await createTestUser({ verified: true })).id);
    const owner = await db.execute(
      sql`SELECT created_by FROM organizations WHERE id = ${fresh.orgId}`,
    );
    const token = await userToken(
      String((owner as unknown as { created_by: string }[])[0]?.created_by),
    );
    const got = await api(token, 'POST', project(fresh.id, '-snapshots/rollback'), { reason: 'x' });
    expect(got.status).toBe(409);
    expect(codeOf(got.body)).toBe('TEACHING_NO_PREVIOUS');
  });
});

describe('a first set, and what a set holds, can be read and undone', () => {
  it('returns a project to its org’s texts when its first set is rolled back, and reads any set back', async () => {
    const fresh = await createTestProject((await createTestUser({ verified: true })).id, {
      orgId: w.orgId,
    });
    const inherited = await monitoringAt(fresh.id);
    const first = await write(project(fresh.id, `/${SLUG}`), 'FIRST of this project');
    await activate(project(fresh.id, ''), idOf(first));
    expect(await monitoringAt(fresh.id)).toContain('FIRST of this project');
    const back = await api(w.admin, 'POST', project(fresh.id, '-snapshots/rollback'), {
      reason: 'the org wording was right',
    });
    expect(back.body, JSON.stringify(back.body)).toMatchObject({ state: 'rolled_back' });
    expect(await monitoringAt(fresh.id)).toBe(inherited);
    const read = await api(w.admin, 'GET', project(fresh.id, `-snapshots/${idOf(first)}`));
    expect(read.body).toMatchObject({
      state: 'rolled_back',
      baseId: null,
      createdByName: expect.any(String),
      entries: [{ slug: SLUG, body: 'FIRST of this project' }],
    });
    const other = await api(w.admin, 'GET', project(w.p2, `-snapshots/${idOf(first)}`));
    expect(codeOf(other.body)).toBe('TEACHING_SNAPSHOT_UNKNOWN');
  });
});

describe('the platform tier', () => {
  it('is written by an instance admin alone, and a rollback returns the seeded text', async () => {
    const refused = await api(w.admin, 'PUT', platform(`/${SLUG}`), {
      title: 't',
      body: 'b',
      reason: 'r',
    });
    expect(refused.status).toBe(403);
    const seeded = String((await api(null, 'GET', '/api/guides/monitoring.md')).body.text);
    const candidate = await write(platform(`/${SLUG}`), 'PLATFORM reading of monitoring');
    expect(candidate.status, JSON.stringify(candidate.body)).toBe(200);
    await activate('/api/admin/teaching', idOf(candidate), w.operator);
    expect(String((await api(null, 'GET', '/api/guides/monitoring.md')).body.text)).toContain(
      'PLATFORM',
    );
    const back = await api(w.operator, 'POST', '/api/admin/teaching-snapshots/rollback', {
      reason: 'test',
    });
    expect(back.status).toBe(200);
    expect(String((await api(null, 'GET', '/api/guides/monitoring.md')).body.text)).toBe(seeded);
  });
});

describe('the guides taught from knowledge read as the ones in code do', () => {
  it.each(TAUGHT_GUIDES)('%s cites only routes core mounts and no issue key', async (slug) => {
    const body = String((await api(null, 'GET', `/api/guides/${slug}.md`)).body.text);
    expect(unmountedRoutes(body, contract.paths)).toEqual([]);
    // the guide's own text; the cards of its doors rendered beneath it are the catalog's, read by their own checks
    expect(issueKeys(body.split('\n## The doors this guide acts through')[0] ?? '')).toEqual([]);
  });

  it('serves the cleanup audit method with no plugin command, and lists it in the index', async () => {
    const body = String((await api(null, 'GET', '/api/guides/cleanup-audit.md')).body.text);
    expect(pluginCommands(body)).toEqual([]);
    const listed = (await api(null, 'GET', '/api/guides')).body.guides as { slug: string }[];
    expect(listed.map((g) => g.slug)).toContain('cleanup-audit');
  });
});
