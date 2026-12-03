/**
 * A decision is settled by a recorded act, not only by its date (ISS-1538), through the app's own
 * routes and a real database. Under `qa: independent`, over an issue whose only criterion has passed:
 *
 * - a decision holding on a CONDITION `until` holds the close, by a release and a direct close, until
 *   its author, a project admin or the judge who recorded a verdict settles it (or withdraws it);
 * - a caller who is none of them is refused `DECISION_SETTLE_NOT_ALLOWED`, a second settle
 *   `DECISION_ALREADY_SETTLED`, a record that is no decision on the issue `DECISION_NOT_FOUND`, and a
 *   verdict the issue does not hold `DECISION_SETTLE_REF_UNKNOWN`; nothing is written by a refusal;
 * - a decision whose `until` is a date lapses by itself, and a date still to come holds;
 * - the standings read lists every pending condition decision with when it was recorded, and drops it
 *   once it is settled; a date-only one is never listed.
 *
 * @direct-test-of packages/core/src/issues/record-events/settle.ts
 * @direct-test-of packages/core/src/issues/record-events/routes.ts
 * @direct-test-of packages/core/src/issues/close-live-unmet.ts
 * @direct-test-of packages/core/src/standing/pending-conditions.ts
 * @direct-test-of packages/core/src/standing/routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { openStandings, pendingConditionsOf } from '../../src/standing/index.js';
import { userToken } from '../helpers/api.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const LIVE = {
  live: {
    tier: 'production' as const,
    deployment: { mode: 'external' as const, target: 'adminhub-deploy' },
  },
};
const SHA = 'cd34'.repeat(10);
const NOTE = JSON.stringify({
  section: 'Changed',
  title: 'Orders list the store',
  userFacing: 'Orders now list the store they came from.',
});
const CONDITION = 'the owner has looked at the live build';

let projectId = '';
let ownerId = '';
let authorId = '';
let judgeId = '';
let call: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  authorId = (await createTestUser({ verified: true })).id;
  judgeId = (await createTestUser({ verified: true })).id;
  const strangerId = (await createTestUser({ verified: true })).id;
  projectId = (
    await createTestProject(ownerId, { policy: { ...DEFAULT_POLICY, qa: 'independent' } })
  ).id;
  for (const id of [authorId, judgeId, strangerId]) await addProjectMember(projectId, id, 'member');
  await seedProjectDocument(projectId, ownerId, { environments: LIVE, defaultBranch: 'main' });
  call = requester(app, {
    owner: await userToken(ownerId),
    author: await userToken(authorId),
    judge: await userToken(judgeId),
    stranger: await userToken(strangerId),
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 700;
/** An issue at `awaiting_release` whose one criterion has a pass, so only a pending decision can hold its close. */
async function landed(): Promise<string> {
  seq += 1;
  const id = randomUUID();
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at, merged_commit_sha, release_notes)
    VALUES (${id}, ${projectId}, ${seq}, ${`work ${seq}`}, 'awaiting_release', ${ownerId}, now(), ${SHA}, ${NOTE}::jsonb)`);
  await rows(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position)
    VALUES (${id}, 1, 'orders list the store', 0)`);
  await rows(sql`
    INSERT INTO issue_designs (issue_id, project_id, revision, modules, contracts, recorded_by)
    VALUES (${id}, ${projectId}, 1, '{}', '{}', ${ownerId})`);
  await rows(sql`
    INSERT INTO issue_design_criteria (criterion_id, issue_id, criterion_class, proof)
    SELECT id, issue_id, 'observable', 'seen on the running build' FROM issue_criteria WHERE issue_id = ${id}`);
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, 'pass', 'pass on the build', 'agent', 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${id} AND n = 1 AND retired_at IS NULL`);
  return id;
}

/** A verdict the judge wrote on the issue, whose id a settle can cite. */
async function judged(issueId: string): Promise<string> {
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, author_user_id, identity_kind, commit_sha)
    SELECT id, issue_id, 'pass', 'the owner looked', 'human', ${judgeId}, 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = 1 AND retired_at IS NULL
    RETURNING id`);
  return String(row?.id);
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

const close = (id: string) =>
  call('owner', 'POST', `/api/issues/${id}/transition`, { toStatus: 'closed' });

let version = 80;
const release = async (id: string) => {
  version += 1;
  return ok(
    await call('owner', 'POST', `/api/projects/${projectId}/release-records`, {
      issueIds: [id],
      version: `0.${version}.0`,
      account: 'deployed by its own pipeline; read live at /health.',
    }),
    201,
  ) as { closed: string[]; failed: Array<{ id: string; reason: string }> };
};

/** A decision by `who`, holding on `until`; returns its record id. */
async function decide(issueId: string, until: string, who = 'author'): Promise<string> {
  const res = await call(who, 'POST', `/api/issues/${issueId}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'hold the close for a look at the live build' },
      { key: 'why', value: 'the owner wants it seen live' },
      { key: 'until', value: until },
    ],
  });
  return String(ok(res, 201).id);
}

const settle = (who: string, issueId: string, eventId: string, body: unknown) =>
  call(who, 'POST', `/api/issues/${issueId}/events/${eventId}/settle`, body);

const codeOf = (res: Reply) => String((res.json as { code?: unknown }).code);

/** The one hold, twice: a direct close and a release both refuse while it stands. */
async function heldBoth(issueId: string, releaseIssueId: string): Promise<void> {
  const refused = await close(issueId);
  expect(refused.status).toBe(422);
  expect(JSON.stringify(refused.json)).toContain('pending on the whole issue');
  expect(JSON.stringify(refused.json)).toContain('/settle');
  expect(await statusOf(issueId)).toBe('awaiting_release');
  const r = await release(releaseIssueId);
  expect(r.closed).toEqual([]);
  expect(r.failed.map((f) => f.id)).toEqual([releaseIssueId]);
}

describe('a condition decision holds a close until it is settled', () => {
  it('holds a direct close and a release; the author settles it, and both then close', async () => {
    const direct = await landed();
    const viaRelease = await landed();
    const decisions = [await decide(direct, CONDITION), await decide(viaRelease, CONDITION)];
    await heldBoth(direct, viaRelease);

    const verdict = await judged(direct);
    const res = await settle('author', direct, decisions[0] as string, {
      why: 'the owner looked at the live build',
      metBy: { verdict },
    });
    expect(res.status).toBe(201);
    expect(res.json.kind).toBe('withdrawal');
    expect(res.json.fields).toEqual(
      expect.arrayContaining([
        { key: 'outcome', value: 'settled' },
        { key: 'met-by-verdict', value: verdict },
        { key: 'withdraws', value: decisions[0] },
      ]),
    );
    expect(JSON.stringify((await close(direct)).json)).not.toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(await statusOf(direct)).toBe('closed');

    ok(await settle('author', viaRelease, decisions[1] as string, { why: 'looked' }), 201);
    expect((await release(viaRelease)).closed).toEqual([viaRelease]);

    // never deleted: the log keeps the decision
    const kept = ok(
      await call('owner', 'GET', `/api/issues/${direct}/events?kind=decision&withdrawn=include`),
      200,
    ) as { items: unknown[] };
    expect(kept.items).toHaveLength(1);
  });

  it('a withdrawn one frees both closes the same, by an admin who is not its author', async () => {
    const direct = await landed();
    const viaRelease = await landed();
    const decisions = [await decide(direct, CONDITION), await decide(viaRelease, CONDITION)];
    await heldBoth(direct, viaRelease);
    for (const [i, id] of [direct, viaRelease].entries()) {
      const res = await settle('owner', id, decisions[i] as string, {
        outcome: 'withdrawn',
        why: 'the hold no longer stands',
      });
      expect(res.status).toBe(201);
      expect(res.json.fields).toEqual(
        expect.arrayContaining([{ key: 'outcome', value: 'withdrawn' }]),
      );
    }
    expect(JSON.stringify((await close(direct)).json)).not.toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect((await release(viaRelease)).closed).toEqual([viaRelease]);
  });

  it('the judge who recorded a verdict on the issue may settle it', async () => {
    const id = await landed();
    const decision = await decide(id, CONDITION);
    expect((await settle('judge', id, decision, { why: 'x' })).status).toBe(403);
    await judged(id);
    expect((await settle('judge', id, decision, { why: 'judged on the live build' })).status).toBe(
      201,
    );
  });
});

describe('a settle is refused by name, and writes nothing', () => {
  it('a caller who is no author, admin or judge: DECISION_SETTLE_NOT_ALLOWED, and the hold stands', async () => {
    const id = await landed();
    const decision = await decide(id, CONDITION);
    const res = await settle('stranger', id, decision, { why: 'not mine to settle' });
    expect(res.status).toBe(403);
    expect(codeOf(res)).toBe('DECISION_SETTLE_NOT_ALLOWED');
    expect((await close(id)).status).toBe(422);
  });

  it('a second settle: DECISION_ALREADY_SETTLED', async () => {
    const id = await landed();
    const decision = await decide(id, CONDITION);
    ok(await settle('author', id, decision, { why: 'met' }), 201);
    const again = await settle('owner', id, decision, { why: 'met again' });
    expect(again.status).toBe(409);
    expect(codeOf(again)).toBe('DECISION_ALREADY_SETTLED');
  });

  it('a record that is no decision on this issue: DECISION_NOT_FOUND', async () => {
    const id = await landed();
    const other = await landed();
    const finding = ok(
      await call('author', 'POST', `/api/issues/${id}/events`, {
        kind: 'finding',
        contract: 1,
        fields: [{ key: 'note', value: 'x' }],
      }),
      201,
    );
    const elsewhere = await decide(other, CONDITION);
    for (const eventId of [String(finding.id), elsewhere, randomUUID()]) {
      const res = await settle('author', id, eventId, { why: 'met' });
      expect(res.status).toBe(404);
      expect(codeOf(res)).toBe('DECISION_NOT_FOUND');
    }
  });

  it('a verdict this issue does not hold: DECISION_SETTLE_REF_UNKNOWN; a body off the shape is refused', async () => {
    const id = await landed();
    const decision = await decide(id, CONDITION);
    const res = await settle('author', id, decision, {
      why: 'met',
      metBy: { verdict: randomUUID() },
    });
    expect(codeOf(res)).toBe('DECISION_SETTLE_REF_UNKNOWN');
    expect((await settle('author', id, decision, { outcome: 'closed', why: 'x' })).status).toBe(
      400,
    );
    expect((await settle('author', id, decision, {})).status).toBe(400);
    expect((await close(id)).status).toBe(422);
  });
});

describe('a date lapses by itself; a condition is listed with its age until it is settled', () => {
  it('a past date holds nothing and a date to come holds, with no settle either way', async () => {
    const lapsed = await landed();
    await decide(lapsed, '2020-01-01');
    expect(JSON.stringify((await close(lapsed)).json)).not.toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(await statusOf(lapsed)).toBe('closed');
    const ahead = await landed();
    await decide(ahead, '2099-01-01');
    expect((await close(ahead)).status).toBe(422);
  });

  it('the standing read lists the pending condition decision with when it was recorded, and drops it once settled', async () => {
    const id = await landed();
    const decision = await decide(id, CONDITION);
    await rows(
      sql`UPDATE activity_log SET created_at = now() - interval '9 days' WHERE id = ${decision}`,
    );
    const read = async () => pendingConditionsOf(await openStandings(projectId));
    const listed = (await read()).find((p) => p.eventId === decision);
    expect(listed).toMatchObject({ issueId: id, condition: CONDITION });
    const ageDays = (Date.now() - Date.parse(String(listed?.since))) / 86_400_000;
    expect(Math.round(ageDays)).toBe(9);

    const route = ok(await call('owner', 'GET', `/api/projects/${projectId}/standings`), 200) as {
      pendingConditions: { eventId: string }[];
    };
    expect(route.pendingConditions.map((p) => p.eventId)).toContain(decision);

    ok(await settle('author', id, decision, { why: 'met' }), 201);
    expect((await read()).find((p) => p.eventId === decision)).toBeUndefined();
  });

  it('a date-only decision is never listed: it lapses by itself', async () => {
    const id = await landed();
    const decision = await decide(id, '2099-01-01');
    const listed = await pendingConditionsOf(await openStandings(projectId));
    expect(listed.find((p) => p.eventId === decision)).toBeUndefined();
  });
});
