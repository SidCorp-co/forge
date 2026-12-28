/**
 * ISS-1818: sid-growth FB-54 read verified, nothing owed, with only the spec ISS-103 linked; the build
 * rounds filed from it (ISS-105/108/109) never linked back. A request whose only closed delivery is a
 * spec reads triaged and owes a triage again, and a round filed with an edge to that spec joins the
 * item's carriers.
 *
 * @direct-test-of packages/core/src/feedback/standing-carrier.ts
 * @direct-test-of packages/core/src/feedback/owed-triage.ts
 * @direct-test-of packages/core/src/issues/round-feedback-link.ts
 * @direct-test-of packages/core/src/issues/create-service.ts
 * @direct-test-of packages/core/src/issues/dependency-service.ts
 * @direct-test-of packages/core/src/lib/spec-issue.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
} from '../helpers/factories.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

type Who = 'owner' | 'member';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
type Issue = { id: string; key: string };

const at = (path: string) => `/api/projects/${projectId}${path}`;
const item = (fb: string, act = '') => at(`/feedback/${fb}${act ? `/${act}` : ''}`);

const read = async (fb: string): Promise<Doc> => ok(await say('owner', 'GET', item(fb))).feedback;

async function listed(fb: string): Promise<Doc> {
  const list = ok(await say('member', 'GET', at('/feedback')));
  return list.feedback.find((f: Doc) => f.key === fb);
}

/** A draft carrier taken on: nothing takes a draft on by itself (issue-lifecycle `draft`). */
const admit = (issueId: string) => seedIssueStatus(issueId, 'open');

/** A carrier that shipped: `closed` follows a merge mark (ISS-1108), so both are seeded. */
async function ship(issueId: string): Promise<void> {
  await rows(sql`UPDATE issues SET merged_at = now() WHERE id = ${issueId}`);
  await seedIssueStatus(issueId, 'closed');
}

const triage = (fb: string, body: Doc) => say('owner', 'POST', item(fb, 'triage'), body);

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const owner = (await createTestUser({ verified: true })).id;
  const member = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  await addProjectMember(projectId, member, 'member');
  say = requester(app, { owner: await signUserToken(owner), member: await signUserToken(member) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function filed(title: string, category?: string): Promise<Issue> {
  const made = ok(await say('owner', 'POST', at('/issues'), { title, category }), 201);
  return { id: made.id, key: made.displayId };
}

describe('a change request delivered only by a spec is not delivered (ISS-1818)', () => {
  let fb = '';
  let spec: Issue;

  beforeAll(async () => {
    fb = (
      ok(
        await say('member', 'POST', at('/feedback'), {
          kind: 'change_request',
          title: 'Rebuild the workbench',
          screen: 'The workbench',
        }),
        201,
      ).feedback as Doc
    ).key;
    spec = await filed('Spec the workbench rebuild', 'spec');
    ok(await triage(fb, { answers: TRIAGE_ANSWERS, route: 'issue', issue: spec.key }));
    await admit(spec.id);
    await ship(spec.id);
  });

  it('reads triaged, owing a triage again, with its spec closed and released', async () => {
    const row = await listed(fb);
    expect(row.phase).toBe('triaged');
    expect(row.waitingOn.rule).toContain(spec.key);
  });

  it('refuses its verify, so it cannot read verified, nothing owed', async () => {
    const out = await say('owner', 'POST', item(fb, 'verify'), {});
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect((await read(fb)).status).not.toBe('verified');
  });

  it('lists it among the triages owed, as one whose carrier is gone', async () => {
    const { owedTriages } = await import('../../src/feedback/owed-triage.js');
    const owed = await owedTriages(projectId);
    expect(owed.map((o) => o.key)).toContain(fb);
  });

  it('links a round filed with an edge to the spec, and reads planned on it', async () => {
    const round = ok(
      await say('owner', 'POST', at('/issues'), {
        title: 'Workbench round 1',
        relations: [{ kind: 'relates', dependsOnId: spec.id }],
      }),
      201,
    );
    await admit(round.id);
    const routed = await read(fb);
    expect(routed.route.carriers.map((c: Doc) => c.key)).toContain(round.displayId);
    expect(routed.phase).toBe('planned');
  });

  it('links a round whose edge to the spec is added after filing, by the dependencies door', async () => {
    const late = await filed('Workbench round 2');
    expect((await read(fb)).route.carriers.map((c: Doc) => c.key)).not.toContain(late.key);
    ok(
      await say('owner', 'POST', `/api/issues/${late.id}/dependencies`, {
        dependsOnId: spec.id,
        kind: 'blocks',
      }),
      201,
    );
    expect((await read(fb)).route.carriers.map((c: Doc) => c.key)).toContain(late.key);
  });

  it('does not link a round that names the spec only in its words (ISS-2096 c15)', async () => {
    const made = ok(
      await say('owner', 'POST', at('/issues'), {
        title: `Workbench round for ${spec.key}`,
        description: `Builds part of ${spec.key}; see ${spec.key} for the plan.`,
      }),
      201,
    );
    expect((await read(fb)).route.carriers.map((c: Doc) => c.key)).not.toContain(made.displayId);
  });

  it('does not link the spec side of a blocks edge that runs from the round to the spec', async () => {
    const early = await filed('Not a round: it blocks the spec');
    ok(
      await say('owner', 'POST', `/api/issues/${spec.id}/dependencies`, {
        dependsOnId: early.id,
        kind: 'blocks',
      }),
      201,
    );
    expect((await read(fb)).route.carriers.map((c: Doc) => c.key)).not.toContain(early.key);
  });

  it('links nothing for an edge to an issue that is not a spec', async () => {
    const plain = await filed('A plain carrier');
    const other = ok(
      await say('member', 'POST', at('/feedback'), {
        kind: 'bug',
        title: 'Another',
        screen: 'The board',
      }),
      201,
    ).feedback.key as string;
    ok(await triage(other, { answers: TRIAGE_ANSWERS, route: 'issue', issue: plain.key }));
    const round = ok(
      await say('owner', 'POST', at('/issues'), {
        title: 'Unrelated round',
        relations: [{ kind: 'relates', dependsOnId: plain.id }],
      }),
      201,
    );
    const routed = await read(other);
    expect(routed.route.carriers.map((c: Doc) => c.key)).not.toContain(round.displayId);
  });
});
