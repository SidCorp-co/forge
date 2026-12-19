/**
 * ISS-1880 (FB-1175, FB-1176): on a project with no production environment, recording the landing of
 * an `awaiting_release` issue that holds no criteria closed nothing (CLOSE_NO_CRITERIA), yet cut a
 * version for the record each time, so a new draft opened after every attempt and the standing door
 * advised declaring production. The record is refused by name before it cuts anything, naming the
 * issue and the one door that ends it (the one criteria add after landing), and the draft's standing
 * refusal names the same issue and door. Over REST, real Postgres.
 *
 * @direct-test-of packages/core/src/release-batch/record-no-criteria.ts
 * @direct-test-of packages/core/src/release-batch/recorded-landing.ts
 * @direct-test-of packages/core/src/release-batch/release-standing.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import {
  F4,
  judgedAll,
  landedIssue,
  record,
  refusalsOf,
  seedLandedWorld,
  statusOf,
  verdict,
  world,
} from '../helpers/landed-world.js';

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => {
  const { reader } = await import('../helpers/landed-history.js');
  return {
    ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
    ancestrySourceFor: async () => ({ kind: 'box', why: 'the planted box', reader }),
  };
});

beforeEach(async () => {
  await seedLandedWorld({ verdictsRequired: true });
});

const runsOf = async (): Promise<number> => {
  const [row] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${world.projectId} AND release_version IS NOT NULL`,
  )) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
};

const draftsOf = async () => {
  const r = await api(world.token, 'GET', `/api/projects/${world.projectId}/releases`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.releases as Array<{ version: string; state: string }>).filter(
    (x) => x.state === 'draft',
  );
};

describe('a landing record over an issue with no criteria, no production declared (ISS-1880)', () => {
  it('refuses the record by name, cuts no version, and names the issue and the one door, however often it is sent', async () => {
    const issue = await landedIssue(7, F4, []);
    const before = await runsOf();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await record([issue], F4);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      const [refusal] = refusalsOf(res.body);
      expect(refusal?.code).toBe('RELEASE_RECORD_NO_CRITERIA');
      expect(refusal?.detail).toContain('ISS-7');
      expect(refusal?.detail).toContain(`PUT /api/issues/${issue}/criteria`);
      expect(refusal?.detail).toContain('once');
    }

    expect(await runsOf(), 'no release was cut for a record that could close nothing').toBe(before);
    expect(await statusOf(issue)).toBe('awaiting_release');
  });

  it('records and closes it once criteria are on the record and judged', async () => {
    const issue = await landedIssue(7, F4, []);
    expect((await record([issue], F4)).status).toBe(409);

    // the one add after landing, by the run holding it, is its own door (ISS-1080); here it is seeded
    await db.execute(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position)
      VALUES (${issue}, 1, 'The page reads as written', 0)`);
    await verdict(issue, 1, 'pass', F4);

    const res = await record([issue], F4);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ closed: [issue], failed: [] });
    expect(await statusOf(issue)).toBe('closed');
  });

  it('still records a roster where one issue has criteria and another has none, the second held as residue', async () => {
    const good = await landedIssue(5, F4);
    await judgedAll(good, F4);
    const bare = await landedIssue(7, F4, []);

    const res = await record([good, bare], F4);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ closed: [good] });
    expect(await statusOf(bare)).toBe('awaiting_release');
  });

  it('settles nothing at the draft standing door but names the issue and the door, not production', async () => {
    const issue = await landedIssue(7, F4, []);
    const drafts = await draftsOf();
    expect(drafts, 'the awaiting issue is held by one draft').toHaveLength(1);
    const version = (drafts[0] as { version: string }).version;

    const r = await api(
      world.token,
      'POST',
      `/api/projects/${world.projectId}/releases/${version}/standing`,
      { decision: 'live', why: 'its work is served', evidence: 'curl /version answered it' },
    );
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const [refusal] = refusalsOf(r.body);
    expect(refusal?.code).toBe('RELEASE_LIVE_NO_PRODUCTION');
    expect(refusal?.detail).toContain('ISS-7');
    expect(refusal?.detail).toContain(`PUT /api/issues/${issue}/criteria`);
    expect(await draftsOf(), 'still the one draft').toHaveLength(1);
  });
  it('a mixed roster leaves a draft that names the criteria door on every line, never "record the landing" (ISS-1880 c2)', async () => {
    const good = await landedIssue(5, F4);
    await judgedAll(good, F4);
    const bare = await landedIssue(7, F4, []);

    // the judged one closes under the first release; the bare one is recorded by it but cannot close
    const res = await record([good, bare], F4);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await statusOf(good)).toBe('closed');
    expect(await statusOf(bare)).toBe('awaiting_release');

    const drafts = await draftsOf();
    expect(drafts, 'the unclosed issue opens the next draft').toHaveLength(1);
    const draft = drafts[0] as { version: string; waitingOn: { rule: string; says: { act: { key: string } } } };
    const listed = await api(world.token, 'GET', `/api/projects/${world.projectId}/releases`);
    const shown = JSON.stringify(
      (listed.body.releases as Array<{ version: string }>).find((r) => r.version === draft.version),
    );
    expect(shown, 'the wait names the criteria add, not a record that is now refused').not.toContain(
      'record the landing',
    );
    expect(shown).toContain('add criteria');
    expect(shown).toContain('ISS-7');

    const standing = `/api/projects/${world.projectId}/releases/${draft.version}/standing`;
    const live = await api(world.token, 'POST', standing, {
      decision: 'live',
      why: 'its work is served',
      evidence: 'curl /version answered it',
    });
    expect(live.status, JSON.stringify(live.body)).toBe(409);
    const [liveRefusal] = refusalsOf(live.body);
    expect(liveRefusal?.code).toBe('RELEASE_LIVE_NO_PRODUCTION');
    expect(liveRefusal?.detail, 'says what is true: an earlier release records it').not.toContain(
      'still holds work no release records',
    );
    expect(liveRefusal?.detail).toContain('already records');
    expect(liveRefusal?.detail).toContain(`PUT /api/issues/${bare}/criteria`);
    expect(liveRefusal?.detail).toContain('Way through:');
    expect(liveRefusal?.detail).toContain('PUT /api/issues/:id/criteria');

    const hold = await api(world.token, 'POST', standing, {
      decision: 'hold',
      why: 'waiting',
      condition: 'criteria are added',
    });
    expect(hold.status, JSON.stringify(hold.body)).toBe(409);
    const [holdRefusal] = refusalsOf(hold.body);
    expect(holdRefusal?.code).toBe('RELEASE_STANDING_DRAFT');
    expect(holdRefusal?.detail).toContain(`PUT /api/issues/${bare}/criteria`);

    // the record door's own way through is the criteria door its sentence names
    const again = await record([bare], F4);
    const [norec] = refusalsOf(again.body);
    expect(norec?.code).toBe('RELEASE_RECORD_NO_CRITERIA');
    expect(norec?.detail).toContain('Way through: give each issue');
    expect(norec?.detail).not.toContain('release-batches');
  });
});
