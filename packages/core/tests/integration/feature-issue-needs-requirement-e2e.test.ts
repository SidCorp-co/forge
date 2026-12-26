/**
 * REQ-133 BC-8: a feature never starts as an issue an agent filed. The create door refuses an
 * agent's `category: feature` by name and names the path (Feedback, then a requirement, then the
 * issue); a person's own filing and an agent's non-feature issue stay allowed.
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

let say: (
  who: 'person' | 'checkout',
  method: string,
  path: string,
  body?: unknown,
) => Promise<Reply>;
let projectId = '';
const at = (path: string) => `/api/projects/${projectId}${path}`;

const issueCount = async (): Promise<number> =>
  Number(
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM issues WHERE project_id = ${projectId}`,
      )
    )[0]?.n,
  );

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const { workspaceTokenNameFor } = await import('../../src/credentials/pat-format.js');
  const owner = (await createTestUser({ verified: true })).id;
  const project = await createTestProject(owner);
  projectId = project.id;
  await addProjectMember(projectId, owner, 'owner');
  const deviceId = await createTestDevice(owner);
  const checkout = await mintPat({
    permissions: ['*'],
    userId: owner,
    name: workspaceTokenNameFor(deviceId, projectId),
    projectIds: [projectId],
    boundProjectId: projectId,
    deviceId,
  });
  say = requester(app, { person: await signUserToken(owner), checkout: checkout.plaintext });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const body = (category: string) => ({
  title: `Reorder button on the order page (${category})`,
  description: 'Let a nurse place a past order again.',
  status: 'draft',
  category,
});

describe('an agent files no feature issue', () => {
  it('refuses a feature by name, with the path, and files nothing', async () => {
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), body('feature'));
    expect(r.status, JSON.stringify(r.json)).toBe(403);
    const [first] = r.json?.error?.refusals ?? [];
    expect(first.code).toBe('FEATURE_ISSUE_NEEDS_REQUIREMENT');
    expect(first.detail).toContain('/feedback');
    expect(first.detail).toContain('no requirement and no Feedback');
    // ISS-2197 (ISS-2286 c16-c18): the breakdown suggestion files an agreed requirement's issues,
    // and the requirement's issues route is named as the link of one that exists, never as a filing
    expect(first.detail).toContain(
      "an agreed requirement's issues are filed by its breakdown suggestion (`POST /api/projects/:id/suggestions` with kind breakdown, then accept it)",
    );
    expect(first.detail).toContain(
      '`POST /api/projects/:id/requirements/REQ-n/issues` only links an issue that already exists',
    );
    expect(first.detail).not.toContain('a requirement breakdown files its own');
    expect(await issueCount()).toBe(before);
  });

  it('refuses a feature naming a Feedback item that is not triaged to issues, filing nothing', async () => {
    const fb = ok(
      await say('person', 'POST', at('/feedback'), {
        kind: 'idea',
        title: 'Reorder button',
        screen: '/projects/forge/issues',
      }),
      201,
    ).feedback.key as string;
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), { ...body('feature'), feedback: fb });
    expect(r.status, JSON.stringify(r.json)).toBe(403);
    expect(r.json?.error?.refusals?.[0]?.detail).toContain('not a Feedback item of this project');
    expect(await issueCount()).toBe(before);
  });

  it('files a feature that names a Feedback item triaged to issues, and links it', async () => {
    const fb = ok(
      await say('person', 'POST', at('/feedback'), {
        kind: 'idea',
        title: 'Reorder button 2',
        screen: '/projects/forge/issues',
      }),
      201,
    ).feedback.key as string;
    ok(
      await say('person', 'POST', at(`/feedback/${fb}/triage`), {
        answers: TRIAGE_ANSWERS,
        route: 'issue',
        createIssue: { complexity: 's' },
      }),
    );
    const made = ok(
      await say('checkout', 'POST', at('/issues'), { ...body('feature'), feedback: fb }),
      201,
    );
    const linked = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM feedback_route_issues WHERE issue_id = ${made.id}`,
    );
    expect(linked[0]?.n).toBe(1);
  });

  it('keeps an agent’s non-feature issue', async () => {
    ok(await say('checkout', 'POST', at('/issues'), body('bug')), 201);
  });

  it('keeps a person’s own feature filing', async () => {
    ok(await say('person', 'POST', at('/issues'), body('feature')), 201);
  });
});
