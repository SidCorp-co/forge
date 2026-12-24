/**
 * ISS-2179 (FB-1298, FB-953): a release written through release-records reads `shipped` on the release
 * page, so the shipped-in door and the roster-corrections door accept its version: they read "shipped"
 * as the page does (`shipped-versions.ts:shippedVersions`), not through the release-batch-only read.
 * ISS-2204: roster-corrections moves an issue off the record that listed it onto the release that
 * carried it, and a draft declared live names what it closed, under which version, and what the roster
 * carried that the caller should read. Over REST, real Postgres.
 *
 * @direct-test-of packages/core/src/release-batch/shipped-in.ts
 * @direct-test-of packages/core/src/release-batch/shipped-versions.ts
 * @direct-test-of packages/core/src/release-batch/roster-correction.ts
 * @direct-test-of packages/core/src/release-batch/release-standing.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import {
  F4,
  judgedAll,
  landedIssue,
  ok,
  record,
  seedLandedWorld,
  statusOf,
  world,
} from '../helpers/landed-world.js';
import { seedProduction } from '../helpers/release-world.js';

let projectId: string;
let token: string;

beforeEach(async () => {
  await seedLandedWorld();
  ({ projectId, token } = world);
  await seedProduction({ projectId, ownerId: world.ownerId, probes: 'none' });
});

async function recorded(
  seq: number,
  version: string,
): Promise<{ runId: string; issue: string }> {
  const issue = await landedIssue(seq, F4);
  await judgedAll(issue, F4);
  const res = await record([issue], F4, { version });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { runId: String(res.body.runId), issue };
}

/** Landed an hour before the record was written, marked only now: the record never claimed it. */
async function lateIssue(seq: number): Promise<string> {
  const id = await landedIssue(seq, F4);
  await db.execute(sql`UPDATE issues SET merged_at = now() - interval '2 hours' WHERE id = ${id}`);
  return id;
}

const shippedIn = (issueId: string, version: string) =>
  api(token, 'POST', `/api/projects/${projectId}/shipped-in-records`, {
    issueId,
    version,
    evidence: `git tag --contains ${F4} answered v${version}`,
  });

const page = async (version: string) =>
  JSON.stringify(await ok(api(token, 'GET', `/api/projects/${projectId}/releases/${version}`)));

describe('a record-written release is shipped for every door that asks (ISS-2179)', () => {
  it('the page reads it shipped and a shipped-in record naming it is accepted', async () => {
    const { runId } = await recorded(1, '0.37.1');
    expect(await page('0.37.1')).toContain('"shipped"');
    const late = await lateIssue(2);

    const res = await shippedIn(late, '0.37.1');

    expect([res.status, JSON.stringify(res.body)]).toEqual([201, expect.stringContaining(runId)]);
    expect(await statusOf(late)).toBe('closed');
    expect(await page('0.37.1')).toContain(late);
  });

  it('a release whose record names no commit (gwork 0.87.0) is accepted too', async () => {
    const first = await landedIssue(30, F4);
    await judgedAll(first, F4);
    const res0 = await api(token, 'POST', `/api/projects/${projectId}/release-records`, {
      issueIds: [first],
      version: '0.87.0',
      account: 'deployed by hand; production answers 0.87.0',
    });
    expect(res0.status, JSON.stringify(res0.body)).toBe(201);
    const late = await lateIssue(3);
    const res = await shippedIn(late, '0.87.0');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('still refuses a version no release wears, naming the shipped ones the page shows', async () => {
    await recorded(1, '0.37.1');
    const late = await lateIssue(2);
    const res = await shippedIn(late, '0.99.0');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('RELEASE_SHIPPED_IN_UNKNOWN');
    expect(JSON.stringify(res.body)).toContain('0.37.1');
  });
});

describe('an issue recorded on the wrong release is moved to the one that carried it (ISS-2204)', () => {
  it('roster-corrections with `from` moves it, keeps the reason in both releases, and refuses without a reason shape', async () => {
    const { issue } = await recorded(1, '1.170.0');
    await recorded(20, '1.171.0');
    expect(await page('1.170.0')).toContain(issue as string);

    const res = await api(
      token,
      'POST',
      `/api/projects/${projectId}/releases/1.171.0/roster-corrections`,
      {
        issueIds: [issue],
        from: '1.170.0',
        reason: 'its code shipped in v1.171.0; the tag and deploy exist',
        evidence: `git tag --contains ${F4} answered v1.171.0`,
      },
    );

    expect([res.status, JSON.stringify(res.body)]).toEqual([
      201,
      expect.stringContaining(issue as string),
    ]);
    expect(res.body).toMatchObject({ version: '1.171.0', settled: [issue], refused: [] });
    expect(await page('1.171.0')).toContain(issue as string);
    expect(await page('1.170.0')).not.toContain(`"issueId":"${issue}","role":"corrected"`);
    expect(await page('1.171.0')).toContain('its code shipped in v1.171.0');
    expect(await statusOf(issue as string)).toBe('closed');
  });

  it('refuses a move from a release that does not list the issue, naming it, and moves nothing', async () => {
    const { issue } = await recorded(1, '1.170.0');
    await recorded(20, '1.171.0');
    const res = await api(
      token,
      'POST',
      `/api/projects/${projectId}/releases/1.171.0/roster-corrections`,
      {
        issueIds: [issue],
        from: '1.169.0',
        reason: 'wrong source release',
        evidence: `git tag --contains ${F4} answered v1.171.0`,
      },
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ settled: [] });
    expect(JSON.stringify(res.body)).toContain('RELEASE_SHIPPED_IN_CORRECTS_MISMATCH');
  });
});

describe('a draft declared live says what it does and what it closed (ISS-2204)', () => {
  const draftOf = async () => {
    const list = await ok(api(token, 'GET', `/api/projects/${projectId}/releases`));
    return (list.releases as Array<{ version: string; state: string }>).find(
      (r) => r.state === 'draft',
    )?.version as string;
  };
  const live = (version: string, extra: Record<string, unknown> = {}) =>
    api(token, 'POST', `/api/projects/${projectId}/releases/${version}/standing`, {
      decision: 'live',
      why: 'to clear a reminder',
      evidence: 'curl /api/version answered it',
      ...extra,
    });

  it('names the hold the roster carried and each issue closed under its version (epod, 2026-12-24)', async () => {
    const held = await landedIssue(7, F4);
    await judgedAll(held, F4);
    await db.execute(sql`
      INSERT INTO release_holds (project_id, issue_id, code, reason, owes, waiting_for)
      VALUES (${projectId}, ${held}, 'RELEASE_SHIPPED_IN_OWED', 'its landing may be in an earlier release', 'agent', 'its agent')`);
    const plain = await landedIssue(8, F4);
    await judgedAll(plain, F4);
    const version = await draftOf();

    const res = await live(version);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const recorded = res.body.recorded as {
      closedUnder: Array<{ issueId: string; version: string }>;
      notes: Array<{ issueId: string; kind: string; says: string }>;
    };
    expect(recorded.closedUnder.map((c) => [c.issueId, c.version]).sort()).toEqual(
      [
        [held, version],
        [plain, version],
      ].sort(),
    );
    expect(recorded.notes).toEqual([
      expect.objectContaining({
        issueId: held,
        kind: 'hold',
        says: expect.stringContaining('RELEASE_SHIPPED_IN_OWED'),
      }),
    ]);
  });

  it('records an issue an earlier release carried under that release, not the draft version', async () => {
    await recorded(21, '0.5.0');
    const carried = await lateIssue(9);
    const own = await landedIssue(10, F4);
    await judgedAll(own, F4);
    await judgedAll(carried, F4);
    const version = await draftOf();

    const res = await live(version, { carried: [{ issueId: carried, version: '0.5.0' }] });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const under = (
      res.body.recorded as { closedUnder: Array<{ issueId: string; version: string }> }
    ).closedUnder;
    expect(under.find((c) => c.issueId === carried)?.version).toBe('0.5.0');
    expect(under.find((c) => c.issueId === own)?.version).toBe(version);
    expect(await page('0.5.0')).toContain(carried);
  });

  it('refuses a carrying version no release wears before it writes anything', async () => {
    const issue = await landedIssue(11, F4);
    await judgedAll(issue, F4);
    const version = await draftOf();
    const res = await live(version, { carried: [{ issueId: issue, version: '9.9.9' }] });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('RELEASE_SHIPPED_IN_UNKNOWN');
    expect(await statusOf(issue)).toBe('awaiting_release');
  });
});
