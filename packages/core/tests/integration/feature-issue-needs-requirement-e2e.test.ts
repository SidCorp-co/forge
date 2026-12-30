/**
 * REQ-133 BC-8: a feature never starts as an issue an agent filed. The create door refuses an
 * agent's `category: feature` naming neither a requirement nor a Feedback item, and names the
 * requirement way first; a person's own filing and an agent's non-feature issue stay allowed.
 * ISS-2289 c93, c94: an agent files an agreed requirement's issue in one create naming
 * `requirement`, linked in the same act, and one the link would refuse leaves no issue.
 */

import { randomUUID } from 'node:crypto';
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
import { agreedRequirement } from '../helpers/loop-close.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

let say: (
  who: 'person' | 'checkout',
  method: string,
  path: string,
  body?: unknown,
) => Promise<Reply>;
let projectId = '';
let ownerId = '';
let personToken = '';
let otherProjectId = '';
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
  ownerId = owner;
  const project = await createTestProject(owner);
  projectId = project.id;
  otherProjectId = (await createTestProject(owner)).id;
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
  personToken = await signUserToken(owner);
  say = requester(app, { person: personToken, checkout: checkout.plaintext });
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
    // the requirement way comes first, inside the first 200 characters, before the Feedback way
    const head = String(first.detail).slice(0, 200);
    expect(head).toContain('`requirement: "REQ-n"`');
    expect(head).toContain('breakdown suggestion');
    expect(first.detail.indexOf('`requirement: "REQ-n"`')).toBeLessThan(
      first.detail.indexOf('`feedback: "FB-n"`'),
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

describe('an agent files an agreed requirement’s issue in one create (ISS-2289 c93, c94)', () => {
  let req = '';
  let fb = '';
  const featureFor = (extra: Record<string, unknown>) => ({ ...body('feature'), ...extra });

  beforeAll(async () => {
    req = await agreedRequirement(personToken, projectId, ownerId);
    fb = ok(
      await say('person', 'POST', at('/feedback'), {
        kind: 'idea',
        title: 'Keep the board filter',
        screen: '/projects/forge/issues',
      }),
      201,
    ).feedback.key as string;
    ok(
      await say('person', 'POST', at(`/feedback/${fb}/triage`), {
        answers: TRIAGE_ANSWERS,
        route: 'new_requirement',
        requirement: req,
      }),
    );
  }, 120_000);

  it('takes `requirement`, links the issue to it with traced criteria, and changes no Feedback', async () => {
    const feedbackBefore = await rows(sql`SELECT * FROM feedback WHERE project_id = ${projectId}`);
    const made = ok(
      await say(
        'checkout',
        'POST',
        at('/issues'),
        featureFor({
          requirement: req,
          acceptanceCriteria: `1. (${req} BC-1) A reload keeps the filter.\n2. (${req} BC-2) A shared link carries it.`,
        }),
      ),
      201,
    );
    expect(made.category).toBe('feature');
    const listed = ok(await say('checkout', 'GET', at(`/requirements/${req}`)));
    expect(JSON.stringify(listed)).toContain(made.id);
    const [linked] = await rows<{ key: string }>(sql`
      SELECT 'REQ-' || r.req_seq AS key FROM issues i JOIN requirements r ON r.id = i.requirement_id
       WHERE i.id = ${made.id}`);
    expect(linked?.key).toBe(req);
    const traced = await rows<{ n: number; code: string }>(sql`
      SELECT c.n, rc.code FROM issue_criteria c
        JOIN requirement_criteria rc ON rc.id = c.requirement_criterion_id
       WHERE c.issue_id = ${made.id} ORDER BY c.n`);
    expect(traced).toEqual([
      { n: 1, code: 'BC-1' },
      { n: 2, code: 'BC-2' },
    ]);
    expect(await rows(sql`SELECT * FROM feedback WHERE project_id = ${projectId}`)).toEqual(
      feedbackBefore,
    );
    const carried = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM feedback_route_issues WHERE issue_id = ${made.id}`,
    );
    expect(carried[0]?.n).toBe(0);
  });

  it('names the requirement a Feedback item was routed to, and the same call with it', async () => {
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), featureFor({ feedback: fb }));
    expect(r.status, JSON.stringify(r.json)).toBe(403);
    const [first] = r.json?.error?.refusals ?? [];
    expect(first.code).toBe('FEATURE_ISSUE_NEEDS_REQUIREMENT');
    expect(first.detail).toContain(`${fb} was routed to ${req}`);
    expect(first.detail).toContain(`\`requirement: "${req}"\``);
    expect(await issueCount()).toBe(before);
  });

  it('refuses an unknown requirement by name and files nothing', async () => {
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), featureFor({ requirement: 'REQ-9999' }));
    expect(r.status, JSON.stringify(r.json)).toBe(404);
    expect(r.json?.error?.refusals?.[0]).toMatchObject({
      code: 'ISSUE_REQUIREMENT_UNKNOWN',
      path: '/requirement',
    });
    expect(await issueCount()).toBe(before);
  });

  it("refuses another project's requirement by name and files nothing", async () => {
    await rows(sql`
      INSERT INTO requirements (id, project_id, req_seq, title, status)
      VALUES (${randomUUID()}, ${otherProjectId}, 777, 'Somewhere else', 'draft')`);
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), featureFor({ requirement: 'REQ-777' }));
    expect(r.status, JSON.stringify(r.json)).toBe(404);
    expect(r.json?.error?.refusals?.[0]?.code).toBe('ISSUE_REQUIREMENT_UNKNOWN');
    expect(await issueCount()).toBe(before);
  });

  it('refuses a requirement the link call would refuse, and files nothing', async () => {
    await rows(sql`
      INSERT INTO requirements (id, project_id, req_seq, title, status)
      VALUES (${randomUUID()}, ${projectId}, 778, 'Dropped', 'dropped')`);
    const before = await issueCount();
    const r = await say('checkout', 'POST', at('/issues'), featureFor({ requirement: 'REQ-778' }));
    expect(r.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(400);
    expect(r.json?.error?.refusals?.[0]).toMatchObject({
      code: 'REQUIREMENT_NOT_AGREED',
      path: '/requirement',
    });
    expect(await issueCount()).toBe(before);
  });

  it('refuses a person’s create naming a requirement, as the link door does', async () => {
    const before = await issueCount();
    const r = await say('person', 'POST', at('/issues'), featureFor({ requirement: req }));
    expect(r.json?.error?.refusals?.[0]?.code).toBe('REQUIREMENT_ISSUE_ACT_FORBIDDEN');
    expect(await issueCount()).toBe(before);
  });
});
