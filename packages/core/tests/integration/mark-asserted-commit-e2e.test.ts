/**
 * The merge mark's commit and its standing-mark refusal, over HTTP.
 *
 * ISS-575 (REQ-71): on a project whose repository core cannot read, an agent's mark naming a commit
 * is refused COMMIT_UNVERIFIED until the work's branch is recorded, and the refusal steered the run
 * to a mark carrying the commit only in its note, which claims none, so the release sweep held the
 * issue SHIPPED_EARLIER_NO_COMMIT. The refusal now names the asserted route: the branch, then the
 * whole sha in `commit`. A sha shorter or longer than the 40 characters the claim reader takes was
 * stamped `merged` and its claim silently dropped; it is refused COMMIT_NOT_WHOLE and marks nothing.
 *
 * ISS-1017: a commit core cannot read is no longer refused at all: the mark records it as the claim,
 * with the repository's answer as its reading, branch recorded or not.
 *
 * ISS-592 (REQ-68): MARK_ALREADY_STANDS said to `unmark` first and named only the UI rail, so an
 * agent guessed a route that does not exist. Every such refusal names `DELETE /api/issues/:id/merge`.
 *
 * ISS-1345 (FB-755): an evidence-free mark (`{}`) kept every later mark carrying the evidence out
 * with MARK_ALREADY_STANDS. The next mark naming a commit, landing or artifacts amends it in place,
 * keeping both records of who said what; a mark whose commit claim stands is written over only by
 * a commit the repository holds as this issue's (ISS-1445).
 *
 * ISS-1340 (FB-750): the guide teaches the route for code that lands in another project.
 *
 * @direct-test-of packages/core/src/issues/mark-writes.ts
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 * @direct-test-of packages/core/src/issues/merge-record.ts
 * @direct-test-of packages/core/src/issues/merge-gate.ts
 * @direct-test-of packages/core/src/issues/mark-detail.ts
 * @direct-test-of packages/core/src/issues/commit-landing.ts
 * @direct-test-of packages/core/src/issues/landing-evidence.ts
 * @direct-test-of packages/core/src/issues/mark-trail.ts
 * @direct-test-of packages/core/src/issues/work-evidence.ts
 * @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { standingArtifactsRefusal } from '../../src/issues/landing-evidence.js';
import { currentMarkClaims } from '../../src/issues/mark-trail.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { createTestDevice, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { boxToken } from '../helpers/preview-world.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const WHOLE = `${'c0ffee'.repeat(6)}abcd`;
const OTHER = 'b'.repeat(40);
const DELETE_ROUTE = 'DELETE /api/issues/:id/merge';
const LIVE = { live: { tier: 'production' as const, deployment: { mode: 'external' as const } } };

let gitProject = '';
let landingProject = '';
let ownerId = '';
let box: (method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  gitProject = (await createTestProject(ownerId)).id;
  await seedProjectDocument(gitProject, ownerId, { environments: LIVE, defaultBranch: 'dev' });
  landingProject = (await createTestProject(ownerId)).id;
  await seedProjectDocument(landingProject, ownerId, {
    environments: LIVE,
    source: { type: 'none' } as never,
  });
  const device = await createTestDevice(ownerId);
  const call = requester(app, { box: await boxToken(ownerId, device) });
  box = (method, path, body) => call('box', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 900;
async function issue(projectId: string, status = 'in_progress'): Promise<string> {
  const id = randomUUID();
  seq += 1;
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
    VALUES (${id}, ${projectId}, ${seq}, ${`mark ${seq}`}, ${status}, ${ownerId})`);
  return id;
}

/** The work's branch on the issue, as a run records it before it marks. */
async function recordBranch(id: string, branch: string): Promise<void> {
  ok(
    await box('PATCH', `/api/issues/${id}`, {
      workState: { step: 'plan', branch, headSha: WHOLE },
    }),
  );
}

async function mergedAt(id: string): Promise<unknown> {
  const [row] = await rows<{ merged_at: unknown }>(sql`
    SELECT merged_at FROM issues WHERE id = ${id}`);
  return row?.merged_at ?? null;
}

/** The one refusal a 422 carries, as code, path and detail. */
function refusalOf(r: Reply): { code: string; path: string; detail: string } {
  expect(r.status, JSON.stringify(r.json)).toBe(422);
  const [first] = r.json.error?.refusals ?? [];
  return { code: first?.code, path: first?.path, detail: first?.detail ?? '' };
}

describe('an asserted mark on a repository core cannot read (ISS-575)', () => {
  it('records the commit as the claim with the unread repository as its reading, never a refusal (ISS-1017)', async () => {
    const id = await issue(gitProject);
    const marked = ok(
      await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: WHOLE }),
    );
    expect(marked.action).toBe('merged');
    expect(marked.mark).toBe('asserted');
    expect(marked.commitReading).toMatchObject({ outcome: 'unread', code: 'COMMIT_UNVERIFIED' });
    expect(await mergedAt(id)).not.toBeNull();
    expect((await currentMarkClaims([id])).get(id)).toBe(WHOLE);
  });

  it('takes a landing with no other evidence on its word, never asking for a commit (ISS-1017)', async () => {
    const id = await issue(landingProject);
    const marked = ok(
      await box('POST', `/api/issues/${id}/merge`, { landing: 'https://shop.example.test/x' }),
    );
    expect(marked.mark).toBe('landed');
    expect(marked.said).toEqual({ landing: 'https://shop.example.test/x' });
  });

  it('records the whole commit as the claim once the branch is recorded, with its target', async () => {
    const id = await issue(gitProject);
    await recordBranch(id, 'fix/mark-asserted');
    const marked = ok(
      await box('POST', `/api/issues/${id}/merge`, {
        target: 'dev',
        commit: WHOLE,
        note: 'landed',
      }),
    );
    expect(marked.action).toBe('merged');
    expect(marked.mark).toBe('asserted');
    expect(await mergedAt(id)).not.toBeNull();
    expect((await currentMarkClaims([id])).get(id)).toBe(WHOLE);
    const [trail] = await rows<{ payload: { target: string; commit: string } }>(sql`
      SELECT payload FROM activity_log WHERE issue_id = ${id} AND action = 'issue.mergeMarked'`);
    expect(trail?.payload).toMatchObject({ target: 'dev', commit: WHOLE });
  });

  it.each([
    ['seven characters', WHOLE.slice(0, 7)],
    ['39 characters', WHOLE.slice(0, 39)],
    ['41 characters', `${WHOLE}a`],
    ['64 characters', 'a'.repeat(64)],
  ])('refuses a commit of %s by name and marks nothing', async (_, commit) => {
    const id = await issue(gitProject);
    await recordBranch(id, 'fix/mark-short');
    const refused = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit }),
    );
    expect(refused.code).toBe('COMMIT_NOT_WHOLE');
    expect(refused.path).toBe('/commit');
    expect(refused.detail).toContain(commit);
    expect(refused.detail).toContain('40');
    expect(await mergedAt(id)).toBeNull();
    expect(await currentMarkClaims([id])).toEqual(new Map());
  });
});

describe('the delivery guide teaches the asserted mark with its commit (ISS-575, ISS-1017)', () => {
  it('directs the whole sha in `commit`, never a commit only in the note, and teaches no refusal for missing evidence', async () => {
    const r = await box('GET', '/api/guides/issue-flow-land.md');
    expect(r.status).toBe(200);
    const guide = String(r.json?.raw ?? '').replace(/\s+/g, ' ');
    const land = guide.slice(guide.indexOf('### 6. Land, mark, move'));
    expect(land).toContain('the commit in `commit`, never only in `note`');
    expect(land).toContain('`COMMIT_NOT_WHOLE`');
    expect(land).toContain('`DELETE /api/issues/:id/merge` clears it');
    expect(land).toContain("is the mark's reading, never a refusal");
    expect(land).toContain('`liveReading`');
    // ISS-1345: an evidence-free mark stands and the next mark naming evidence amends it
    expect(land).toContain('the next mark naming one amends it in place');
    // ISS-1340: the route for code that lands in another project's repository
    expect(land).toContain('A commit the repository answers it does not hold stands too');
    expect(land).toContain(
      "land this project's half too, at least its changelog fragment, and mark at that commit",
    );
    expect(land).not.toMatch(/a `note` naming the commit/);
    for (const gone of [
      'NO_WORK_EVIDENCE',
      'COMMIT_UNVERIFIED',
      'COMMIT_NOT_LANDED',
      'TARGET_REQUIRED',
    ]) {
      expect(land).not.toContain(gone);
    }
  });
});

describe('a re-mark refused MARK_ALREADY_STANDS names the route that clears the mark (ISS-592)', () => {
  it('names it where the landing sent is not the one that stands', async () => {
    const id = await issue(landingProject);
    await recordBranch(id, 'fix/mark-landing');
    ok(await box('POST', `/api/issues/${id}/merge`, { landing: 'https://shop.example.test/a' }));
    const refused = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, { landing: 'https://shop.example.test/b' }),
    );
    expect(refused.code).toBe('MARK_ALREADY_STANDS');
    expect(refused.detail).toContain(DELETE_ROUTE);
    ok(
      await box('DELETE', `/api/issues/${id}/merge`, { reason: 'the mark named the wrong commit' }),
    );
    ok(await box('POST', `/api/issues/${id}/merge`, { landing: 'https://shop.example.test/b' }));
  });

  it('names it where the paths sent were read at another commit than the ones that stand', async () => {
    const id = await issue(gitProject);
    await recordBranch(id, 'fix/mark-paths');
    const paths = (commit: string) => ({
      commit,
      changes: [{ path: 'packages/core/src/a.ts', change: 'changed' }],
    });
    ok(
      await box('POST', `/api/issues/${id}/merge`, {
        target: 'dev',
        commit: WHOLE,
        changedPaths: paths(WHOLE),
      }),
    );
    const refused = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, {
        target: 'dev',
        commit: OTHER,
        changedPaths: paths(OTHER),
      }),
    );
    expect(refused.code).toBe('MARK_ALREADY_STANDS');
    expect(refused.detail).toContain(DELETE_ROUTE);
  });

  it('names the calls that add a follow-up landing at awaiting_release, and those calls record it there', async () => {
    const id = await issue(gitProject, 'awaiting_release');
    await recordBranch(id, 'fix/mark-follow-up');
    const paths = (commit: string) => ({
      commit,
      changes: [{ path: 'src/galewshot/app.py', change: 'changed' }],
    });
    ok(
      await box('POST', `/api/issues/${id}/merge`, {
        target: 'dev',
        commit: WHOLE,
        changedPaths: paths(WHOLE),
      }),
    );
    const followUp = { target: 'dev', commit: OTHER, changedPaths: paths(OTHER) };
    const refused = refusalOf(await box('POST', `/api/issues/${id}/merge`, followUp));
    expect(refused.code).toBe('MARK_ALREADY_STANDS');
    expect(refused.detail).toContain(`follow-up landing ${OTHER}`);
    expect(refused.detail).toContain('`POST /api/issues/:id/merge` with `commit`');
    ok(await box('DELETE', `/api/issues/${id}/merge`, { reason: `follow-up landing ${OTHER}` }));
    expect(ok(await box('POST', `/api/issues/${id}/merge`, followUp)).action).toBe('merged');
    const [row] = await rows<{ status: string; commit: string }>(sql`
      SELECT status, merged_paths ->> 'commit' AS commit FROM issues WHERE id = ${id}`);
    expect(row).toEqual({ status: 'awaiting_release', commit: OTHER });
    expect((await currentMarkClaims([id])).get(id)).toBe(OTHER);
  });

  it('refuses the follow-up named by its commit alone as the with-files form is, naming the same calls (ISS-2367)', async () => {
    const id = await issue(gitProject, 'awaiting_release');
    await recordBranch(id, 'fix/mark-follow-up-bare');
    const paths = (commit: string) => ({
      commit,
      changes: [{ path: 'src/galewshot/app.py', change: 'changed' }],
    });
    ok(
      await box('POST', `/api/issues/${id}/merge`, {
        target: 'dev',
        commit: WHOLE,
        changedPaths: paths(WHOLE),
      }),
    );
    const refused = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: OTHER }),
    );
    expect(refused.code).toBe('MARK_ALREADY_STANDS');
    expect(refused.path).toBe('/commit');
    expect(refused.detail).toContain(`follow-up landing ${OTHER}`);
    expect(refused.detail).toContain(DELETE_ROUTE);
    expect(refused.detail).toContain('`POST /api/issues/:id/merge` with `commit`');
    expect((await currentMarkClaims([id])).get(id)).toBe(WHOLE);
    const same = { target: 'dev', commit: WHOLE };
    expect(ok(await box('POST', `/api/issues/${id}/merge`, same)).action).toBe('already_merged');
    ok(await box('DELETE', `/api/issues/${id}/merge`, { reason: `follow-up landing ${OTHER}` }));
    const followUp = { target: 'dev', commit: OTHER, changedPaths: paths(OTHER) };
    expect(ok(await box('POST', `/api/issues/${id}/merge`, followUp)).action).toBe('merged');
    const [row] = await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`);
    expect(row?.status).toBe('awaiting_release');
    expect((await currentMarkClaims([id])).get(id)).toBe(OTHER);
  });

  it('names it where the artifacts sent are not the ones that stand', () => {
    const held = [{ surface: 'storefront', ref: 'theme/a', change: 'modified' }] as never;
    const sent = [{ surface: 'storefront', ref: 'theme/b', change: 'modified' }] as never;
    const refused = standingArtifactsRefusal({ sent, wrote: false, held });
    expect(refused?.code).toBe('MARK_ALREADY_STANDS');
    expect(refused?.detail).toContain(DELETE_ROUTE);
  });
});

describe('a mark carrying evidence amends an evidence-free one in place (ISS-1345)', () => {
  const LANDED = 'https://shop.example.test/landed';
  const ARTIFACTS = [{ surface: 'ui', ref: 'shop/landed', change: 'added' }];

  async function records(id: string) {
    return rows<{ actor_id: string; payload: { said: Record<string, unknown>; stamped: boolean } }>(
      sql`SELECT actor_id, payload FROM activity_log
           WHERE issue_id = ${id} AND action = 'issue.mergeMarked' ORDER BY created_at ASC`,
    );
  }

  it.each([
    ['a landing', () => landingProject, { landing: LANDED }, 'landed'],
    ['artifacts', () => gitProject, { artifacts: ARTIFACTS }, 'asserted'],
  ])(
    'writes %s over `{}`, keeping its time and both records of who said what',
    async (_, project, body, kind) => {
      const id = await issue(project());
      ok(await box('POST', `/api/issues/${id}/merge`, {}));
      const first = await mergedAt(id);

      const marked = ok(await box('POST', `/api/issues/${id}/merge`, body));

      expect(marked.action).toBe('merged');
      expect(marked.mark).toBe(kind);
      expect(String(marked.detail)).toContain('It amends in place the mark standing since');
      expect(await mergedAt(id)).toEqual(first);
      const trail = await records(id);
      expect(trail.map((t) => [t.payload.said, t.payload.stamped])).toEqual([
        [{}, true],
        [body, true],
      ]);
    },
  );

  it('writes a commit the repository cannot read over `{}` as the claim that stands', async () => {
    const id = await issue(gitProject);
    ok(await box('POST', `/api/issues/${id}/merge`, {}));
    const marked = ok(
      await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: WHOLE }),
    );
    expect(marked.action).toBe('merged');
    expect((await currentMarkClaims([id])).get(id)).toBe(WHOLE);
  });

  it('never writes over a mark whose commit claim stands in its trail', async () => {
    const id = await issue(gitProject);
    ok(await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: WHOLE }));

    const landing = refusalOf(await box('POST', `/api/issues/${id}/merge`, { landing: LANDED }));
    expect(landing.code).toBe('MARK_ALREADY_STANDS');
    const artifacts = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, { artifacts: ARTIFACTS }),
    );
    expect(artifacts.code).toBe('MARK_ALREADY_STANDS');
    const again = refusalOf(
      await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: OTHER }),
    );
    expect(again.code).toBe('MARK_ALREADY_STANDS');
    expect((await currentMarkClaims([id])).get(id)).toBe(WHOLE);
  });
});
