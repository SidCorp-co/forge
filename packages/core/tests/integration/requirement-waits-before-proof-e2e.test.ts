// @direct-test-of packages/core/src/requirements/standing-read.ts
// @direct-test-of packages/core/src/requirements/list-rows.ts
// @direct-test-of packages/core/src/standing/routes.ts
// @direct-test-of packages/core/src/standing/read.ts
// @direct-test-of packages/core/src/requirements/read.ts
// @direct-test-of packages/core/src/requirements/standing-share.ts
// @direct-test-of packages/core/src/requirements/wait-list-read.ts
// @direct-test-of packages/core/src/development/needs-you.ts
// ISS-2304: `/standings` and Needs you read no proof of an ended requirement, and list each one as the
// full read does; a release still reads an ended requirement's coverage whole.

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { currentQueryTiming, newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { requirements } from '../../src/db/schema-requirements.js';
import { closeWorld, type Doc, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

type Unsafe = (...args: unknown[]) => PromiseLike<unknown>;

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
let ownerId: string;
let projectId: string;
let endedIssues: string[];
let provenIssues: string[];
/** Closed issues of ended requirements: in Needs you only a release weighing one reads their criteria. */
let endedClosed: string[];

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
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
    SELECT i.id::text AS id, r.status IN ('accepted', 'dropped', 'refused', 'deferred') AS ended,
           i.status = 'closed' AS closed
      FROM issues i JOIN requirements r ON r.id = i.requirement_id
     WHERE r.project_id = ${projectId}`)) as unknown as {
    id: string;
    ended: boolean;
    closed: boolean;
  }[];
  endedIssues = rows.filter((r) => r.ended).map((r) => r.id);
  endedClosed = rows.filter((r) => r.ended && r.closed).map((r) => r.id);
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
    expect(endedClosed.length).toBeGreaterThan(4);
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

const viewer = () => ({ userId: ownerId, agency: 'human' as const });

describe('Needs you over requirements in every state', () => {
  it('its requirement read asks no ended requirement’s proof, and the rest’s', async () => {
    const { listRequirementWaitsAs } = await import('../../src/requirements/wait-list-read.js');
    const sent: string[] = [];
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    client.unsafe = (...args: unknown[]) => {
      sent.push(`${String(args[0])} ${JSON.stringify(args[1] ?? [])}`);
      return unsafe(...args);
    };
    try {
      await withQueryTiming(newQueryTiming(), () =>
        withReadMemo(() => listRequirementWaitsAs(viewer(), projectId)),
      );
    } finally {
      client.unsafe = unsafe;
    }
    expect(criteriaAskedOf(sent, endedIssues)).toEqual([]);
    expect(criteriaAskedOf(sent, provenIssues).length).toBeGreaterThan(0);
  });

  it('asks an ended requirement’s proof only where a release in play weighs it', async () => {
    const { sent } = await read(`/api/projects/${projectId}/needs-you`);
    expect(criteriaAskedOf(sent, endedClosed).length).toBeLessThan(endedClosed.length);
  });

  it('reads each requirement’s wait as the full standing read derives it', async () => {
    const { listRequirementsAs } = await import('../../src/requirements/read.js');
    const { listRequirementWaitsAs } = await import('../../src/requirements/wait-list-read.js');
    const { TURN_BEFORE_PROOF } = await import('../../src/requirements/standing.js');
    const full = await withReadMemo(() => listRequirementsAs(viewer(), projectId));
    const waits = await withReadMemo(() => listRequirementWaitsAs(viewer(), projectId));
    const expected = full.map((r) => {
      const { state, attentionGroup, waitingOn, times, touchedAt, facts } = r.standing;
      const passing = TURN_BEFORE_PROOF.has(r.status) ? null : facts.passing;
      return {
        ...{ id: r.id, key: r.key, title: r.title, currentRevision: r.currentRevision },
        latestRevision: r.latestRevision,
        standing: { state, attentionGroup, waitingOn, times, touchedAt },
        facts: { proposedRevision: facts.proposedRevision, criteria: facts.criteria, passing },
      };
    });
    const shown = waits.map(({ standing: { facts, ...standing }, ...r }) => ({
      ...r,
      standing,
      facts,
    }));
    expect(JSON.parse(JSON.stringify(shown))).toEqual(JSON.parse(JSON.stringify(expected)));
    expect(waits.some((w) => w.standing.facts.passing === null)).toBe(true);
    const { body } = await read(`/api/projects/${projectId}/needs-you`);
    expect(body.requirementsInDelivery).toBe(
      full.filter((r) => r.standing.state === 'in_delivery').length,
    );
  });

  it('a release beside it reads an ended requirement’s state and coverage whole', async () => {
    const { listRequirementWaitsAs } = await import('../../src/requirements/wait-list-read.js');
    const { completionStandingsOf } = await import('../../src/requirements/standing-share.js');
    const { standingsOf } = await import('../../src/requirements/standing-read.js');
    const { TURN_BEFORE_PROOF } = await import('../../src/requirements/standing.js');
    const rows = await db
      .select({
        id: requirements.id,
        projectId: requirements.projectId,
        status: requirements.status,
        currentRevision: requirements.currentRevision,
        ownerId: requirements.ownerId,
        updatedAt: requirements.updatedAt,
      })
      .from(requirements)
      .where(eq(requirements.projectId, projectId));
    const full = await standingsOf(projectId, rows, null);
    const judged = rows.filter(
      (r) =>
        TURN_BEFORE_PROOF.has(r.status) &&
        full.get(r.id)?.coverage.some((c) => c.issues.length > 0),
    );
    expect(judged.length).toBeGreaterThan(0);
    const held = await withReadMemo(async () => {
      await listRequirementWaitsAs(viewer(), projectId);
      return completionStandingsOf(projectId, rows);
    });
    const whole = (m: ReadonlyMap<string, { state: string; coverage: unknown }>) =>
      JSON.parse(
        JSON.stringify(rows.map((r) => [r.id, m.get(r.id)?.state, m.get(r.id)?.coverage])),
      );
    expect(whole(held)).toEqual(whole(full));
  });
});
