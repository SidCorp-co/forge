// @direct-test-of packages/core/src/requirements/standing-read.ts
// @direct-test-of packages/core/src/requirements/list-rows.ts
// @direct-test-of packages/core/src/standing/routes.ts
// @direct-test-of packages/core/src/standing/read.ts
// ISS-2304: `/standings` reads no proof of an ended requirement, and lists each one as the full read does.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { currentQueryTiming } from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { closeWorld, type Doc, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

type Unsafe = (...args: unknown[]) => PromiseLike<unknown>;

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
let projectId: string;
let endedIssues: string[];
let provenIssues: string[];

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 12,
    criteriaPerRequirement: 3,
    issues: 72,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 2,
    releases: 6,
    feedback: 12,
    activityPerIssue: 1,
    open: 24,
    live: true,
    states: true,
  });
  const rows = (await db.execute(sql`
    SELECT i.id::text AS id, r.status IN ('accepted', 'dropped', 'refused', 'deferred') AS ended
      FROM issues i JOIN requirements r ON r.id = i.requirement_id
     WHERE r.project_id = ${projectId}`)) as unknown as { id: string; ended: boolean }[];
  endedIssues = rows.filter((r) => r.ended).map((r) => r.id);
  provenIssues = rows.filter((r) => !r.ended).map((r) => r.id);
}, 300_000);

afterAll(closeWorld);

async function read(path: string): Promise<{ body: Doc; sent: string[] }> {
  const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
  const unsafe = client.unsafe;
  const sent: string[] = [];
  client.unsafe = (...args: unknown[]) => {
    if (currentQueryTiming()) sent.push(`${String(args[0])} ${JSON.stringify(args[1] ?? [])}`);
    return unsafe(...args);
  };
  try {
    const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json()) as Doc;
    expect(res.status, JSON.stringify(body).slice(0, 300)).toBe(200);
    return { body, sent };
  } finally {
    client.unsafe = unsafe;
  }
}

const criteriaAskedOf = (sent: readonly string[], among: readonly string[]) =>
  among.filter((id) => sent.some((s) => s.includes('issue_criteria_facts f') && s.includes(id)));

describe('the one standing read over requirements in every state', () => {
  it('the seed holds ended requirements and others, each with issues', () => {
    expect(endedIssues.length).toBeGreaterThan(0);
    expect(provenIssues.length).toBeGreaterThan(0);
  });

  it('reads no ended requirement’s proof, and the rest’s', async () => {
    const { sent } = await read(`/api/projects/${projectId}/standings`);
    expect(criteriaAskedOf(sent, endedIssues)).toEqual([]);
    expect(criteriaAskedOf(sent, provenIssues).length).toBeGreaterThan(0);
  });

  it('lists each requirement as the full standing read derives it', async () => {
    const { requirementStandingsOf } = await import('../../src/requirements/index.js');
    const full = await withReadMemo(() => requirementStandingsOf(projectId));
    const { body } = await read(`/api/projects/${projectId}/standings`);
    const listed = (body.standings as Doc[]).filter((i) => i.subject.kind === 'requirement');
    const expected = full
      .filter((r) => r.standing.attentionGroup !== 'done')
      .map((r) => ({
        subject: { kind: 'requirement', id: r.id, key: r.key },
        title: r.title,
        group: r.standing.attentionGroup,
        waitingOn: r.standing.waitingOn,
        ...r.standing.times,
      }));
    const shown = listed.map(({ note: _note, ...i }) => i);
    const byId = (a: Doc, b: Doc) => String(a.subject.id).localeCompare(String(b.subject.id));
    expect(JSON.parse(JSON.stringify(shown)).sort(byId)).toEqual(
      JSON.parse(JSON.stringify(expected)).sort(byId),
    );
    expect(listed.some((i) => i.group === 'dropped')).toBe(true);
  });
});
