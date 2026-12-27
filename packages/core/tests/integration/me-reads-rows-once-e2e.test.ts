// ISS-2304: a person's attention read a requirement's issues once a section, and the shipped release
// runs beside the release runs it already held. Each is one read a request now.
// @direct-test-of packages/core/src/db/flat-rows.ts
// @direct-test-of packages/core/src/requirements/issue-projects.ts
// @direct-test-of packages/core/src/feedback/list-requirement.ts
// @direct-test-of packages/core/src/release-batch/release-facts.ts
// @direct-test-of packages/core/src/release-batch/shipped-releases.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { flatRows } from '../../src/db/flat-rows.js';
import { currentQueryTiming } from '../../src/db/query-timing.js';
import { issues } from '../../src/db/schema.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser, seedOrg } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
const sent: string[] = [];

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  const orgId = await seedOrg(ownerId);
  for (let n = 0; n < 2; n++)
    await seedAtScale(
      ownerId,
      {
        requirements: 12,
        criteriaPerRequirement: 3,
        issues: 90,
        criteriaPerIssue: 3,
        verdictsPerCriterion: 2,
        releases: 8,
        feedback: 40,
        activityPerIssue: 2,
        open: 40,
        live: true,
        states: true,
        batches: 3,
      },
      { orgId },
    );
  await db.execute(sql`ANALYZE`);

  const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
  const unsafe = client.unsafe;
  client.unsafe = (...args: unknown[]) => {
    if (currentQueryTiming()) sent.push(String(args[0]).replace(/\s+/g, ' '));
    return unsafe(...args);
  };
  try {
    const res = await app.request('/api/me/attention', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    await res.text();
  } finally {
    client.unsafe = unsafe;
  }
}, 900_000);

afterAll(closeWorld);

const matching = (shape: RegExp) => sent.filter((t) => shape.test(t));

describe("a person's attention reads a requirement's issues and release runs once", () => {
  it("reads the requirements' issues once, for their standings, releases and feedback alike", () => {
    expect(matching(/from "issues" where \(?"issues"\."requirement_id" = ANY/)).toHaveLength(1);
  });

  it('reads the shipped releases out of the release runs it holds', () => {
    expect(matching(/'finish' ->> 'commit', "release_roster"/)).toEqual([]);
    expect(matching(/AS has_job FROM pipeline_runs r/i)).toHaveLength(1);
  });
});

describe('a flat select decoded a column at a time', () => {
  it('answers each row as drizzle answers it, nulls, times, jsonb and expressions included', async () => {
    const fields = {
      id: issues.id,
      seq: issues.issSeq,
      updatedAt: issues.updatedAt,
      mergedAt: issues.mergedAt,
      releaseNotes: issues.releaseNotes,
      landed: sql<boolean>`(${issues.mergedAt} IS NOT NULL)`,
    };
    const query = () => db.select(fields).from(issues).orderBy(issues.id);
    const expected = await query();
    expect(expected.some((r) => r.mergedAt === null)).toBe(true);
    expect(expected.some((r) => r.mergedAt instanceof Date)).toBe(true);
    expect(await flatRows(fields, query())).toEqual(expected);
  });
});
