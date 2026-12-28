/**
 * The BA's product layer over REST: a feedback item says whether work on it is running and when it is
 * done, or why no date is given (`GET …/forecast/feedback/:fb`); a person asks its reporter one
 * clarification where the route takes one (`can.clarify`); a draft not yet filed is compared with the
 * filed items (`POST …/feedback/similar`).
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
  createTestRelease,
  createTestUser,
  makeAgreeReady,
  rows,
  seedIssueStatus,
} from '../helpers/factories.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

type Who = 'owner' | 'member' | 'reporter';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let ownerId = '';

const at = (path: string) => `/api/projects/${projectId}${path}`;
const item = (fb: string, act = '') => at(`/feedback/${fb}${act ? `/${act}` : ''}`);
const progress = async (fb: string): Promise<Doc> =>
  ok(await say('member', 'GET', at(`/forecast/feedback/${fb}`)));

async function file(title: string, by: Who = 'member'): Promise<string> {
  const made = ok(
    await say(by, 'POST', at('/feedback'), { kind: 'bug', title, screen: 'The board' }),
    201,
  );
  return made.feedback.key as string;
}

async function issue(title: string): Promise<{ id: string; key: string }> {
  const made = ok(await say('owner', 'POST', at('/issues'), { title }), 201);
  return { id: made.id, key: made.displayId };
}

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const owner = (await createTestUser({ verified: true })).id;
  ownerId = owner;
  const member = (await createTestUser({ verified: true })).id;
  const reporter = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  await addProjectMember(projectId, member, 'member');
  await addProjectMember(projectId, reporter, 'member');
  say = requester(app, {
    owner: await signUserToken(owner),
    member: await signUserToken(member),
    reporter: await signUserToken(reporter),
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a feedback item always says whether work runs and when it is done', () => {
  let fb = '';

  beforeAll(async () => {
    fb = await file('Saving the board loses every card');
  });

  it('reads an untriaged item as untriaged, with no date and who triages it', async () => {
    const p = await progress(fb);
    expect(p.label).toBe('forecast');
    expect(p.key).toBe(fb);
    expect(p.work).toMatchObject({ state: 'untriaged', running: 0, total: 0, issues: [] });
    expect(p.estimate.kind).toBe('none');
    expect(p.estimate.reason).toBe('untriaged');
    expect(p.estimate.waits?.who).toBeDefined();
  });

  it('reads running, naming each issue with its status, once one carrier is in progress', async () => {
    const a = await issue('Save the cards');
    const b = await issue('Save the columns');
    ok(
      await say('owner', 'POST', item(fb, 'triage'), {
        answers: TRIAGE_ANSWERS,
        route: 'issue',
        issue: [a.key, b.key],
      }),
    );
    await seedIssueStatus(a.id, 'in_progress');
    await seedIssueStatus(b.id, 'open');
    const p = await progress(fb);
    expect(p.work).toMatchObject({ state: 'running', running: 1, total: 2 });
    expect(p.work.issues).toEqual([
      { key: a.key, title: 'Save the cards', status: 'in_progress' },
      { key: b.key, title: 'Save the columns', status: 'open' },
    ]);
    // the estimate is either dated or names why not: never absent
    expect(['dated', 'none']).toContain(p.estimate.kind);
    if (p.estimate.kind === 'none') expect(p.estimate.reason).toBeTruthy();
  });

  it('reads shipped once every carrier is closed and a release holds it, and landed before', async () => {
    const p0 = await progress(fb);
    const carriers: string[] = [];
    for (const i of p0.work.issues as Doc[]) {
      const [row] = await rows<{ id: string }>(
        sql`SELECT id FROM issues WHERE project_id = ${projectId} AND iss_seq = ${Number(String(i.key).split('-')[1])}`,
      );
      await rows(sql`UPDATE issues SET merged_at = now() WHERE id = ${row?.id}`);
      // a seeded close records no in-scope close: the shape of a close made before ISS-1062
      await seedIssueStatus(row?.id as string, 'closed');
      carriers.push(row?.id as string);
    }
    // closed, no release holds it: whether work is live is the release record's to say (ISS-1062),
    // so the item and its estimate both read it landed, never shipped
    const landed = await progress(fb);
    expect(landed.work.state, 'closed with no release holding it is landed').toBe('landed');
    expect(landed.estimate.kind).not.toBe('shipped');

    await createTestRelease(projectId, '9.9.9', carriers, new Date());
    const p = await progress(fb);
    expect(p.work.state).toBe('shipped');
    expect(p.estimate).toMatchObject({ kind: 'shipped', version: '9.9.9' });
  });

  it('reads the work of the requirement a new-requirement route opened', async () => {
    const other = await file('The filters forget their order');
    ok(
      await say('owner', 'POST', item(other, 'triage'), {
        answers: TRIAGE_ANSWERS,
        route: 'new_requirement',
        title: 'Filters keep their order',
      }),
    );
    const p = await progress(other);
    expect(p.work.requirement).toMatchObject({ title: 'Filters keep their order' });
    expect(p.work.state).toBe('no_issues');
    expect(p.estimate).toMatchObject({ kind: 'none', reason: 'no_issues' });
  });

  // ISS-2096 c8: once the requirement is agreed, the issue cut for it links to it, and the
  // requester's item shows that requirement and the issue cut for it
  it('shows the issue cut for the agreed requirement it routed to, linked to that requirement', async () => {
    const other = await file('The board forgets which column was sorted');
    const req = ok(
      await say('owner', 'POST', at('/requirements'), {
        title: 'The board keeps its sort',
        reason: 'a person sorts once',
        criteria: [{ body: 'A reload keeps the column the board was sorted by.' }],
      }),
      201,
    ).key as string;
    ok(
      await say('owner', 'POST', item(other, 'triage'), {
        answers: TRIAGE_ANSWERS,
        route: 'new_requirement',
        requirement: req,
      }),
    );
    await makeAgreeReady(projectId, Number(req.slice(4)), ownerId);
    ok(await say('owner', 'POST', at(`/requirements/${req}/revisions/1/propose`), {}));
    ok(await say('owner', 'POST', at(`/requirements/${req}/revisions/1/accept`), { reason: 'ok' }));
    ok(await say('owner', 'POST', at(`/requirements/${req}/agree`), { revision: 1, reason: 'ok' }));
    const cut = await issue('Keep the board sort across reloads');
    ok(await say('owner', 'POST', at(`/requirements/${req}/issues`), { issue: cut.key }));

    expect(ok(await say('owner', 'GET', `/api/issues/${cut.id}`)).requirement).toMatchObject({
      key: req,
    });
    const p = await progress(other);
    expect(p.work.requirement).toMatchObject({ key: req, status: 'agreed' });
    expect(p.work.issues).toEqual([expect.objectContaining({ key: cut.key })]);
  });

  it('reads a declined item as no work, with that reason', async () => {
    const other = await file('Make the board purple');
    ok(await say('owner', 'POST', item(other, 'triage'), { route: 'decline', note: 'Not ours.' }));
    const p = await progress(other);
    expect(p.work.state).toBe('no_work');
    expect(p.estimate).toMatchObject({ kind: 'none', reason: 'no_work' });
  });

  it('refuses an item the project does not hold, by name', async () => {
    const r = await say('member', 'GET', at('/forecast/feedback/FB-99999'));
    expect(r.status).toBe(404);
  });
});

describe('a clarification is asked where the route takes one', () => {
  it('offers it on a new item, takes one, and takes a second beside it (ISS-904)', async () => {
    const fb = await file('The board scrolls by itself');
    expect(ok(await say('member', 'GET', item(fb))).feedback.can.clarify).toBe(true);
    const asked = ok(
      await say('member', 'POST', item(fb, 'clarification'), {
        prompt: 'Which browser shows it?',
        needed: 'The browser and its version',
        recommended: 'The default answer',
      }),
    );
    expect(asked.feedback.clarification).toMatchObject({
      status: 'open',
      prompt: 'Which browser shows it?',
    });
    expect(asked.feedback.can.clarify).toBe(true);
    const again = ok(
      await say('member', 'POST', item(fb, 'clarification'), {
        prompt: 'And which device?',
        needed: 'The device',
        recommended: 'The default answer',
      }),
    );
    // the second stands beside the first; the reporter is shown the oldest still open, and answers
    // one at a time (ISS-695, `told.ts:shownClarification`)
    expect(again.feedback.clarification).toMatchObject({
      status: 'open',
      prompt: 'Which browser shows it?',
    });
    expect(
      (again.feedback.questions as Doc[])
        .filter((q) => q.kind === 'clarification' && q.status === 'open')
        .map((q) => q.prompt)
        .sort(),
    ).toEqual(['And which device?', 'Which browser shows it?']);
  });

  it('reads every question about the item on the item, open and then answered, and no other item’s', async () => {
    const fb = await file('The board loses its filter', 'owner');
    const other = await file('The board forgets its sort', 'reporter');
    const asked = ok(
      await say('member', 'POST', item(fb, 'clarification'), {
        prompt: 'Which filter was set?',
        needed: 'The filter and its value',
        recommended: 'The default answer',
      }),
    );
    ok(
      await say('member', 'POST', item(other, 'clarification'), {
        prompt: 'Which sort was set?',
        needed: 'The sort',
        recommended: 'The default answer',
      }),
    );
    const open = asked.feedback.questions;
    expect(open).toEqual([
      expect.objectContaining({
        id: asked.feedback.clarification.id,
        kind: 'clarification',
        status: 'open',
        prompt: 'Which filter was set?',
        answer: null,
        answeredAt: null,
      }),
    ]);
    ok(
      await say('member', 'POST', `/api/questions/${asked.feedback.clarification.id}/answer`, {
        round: 1,
        text: 'Status is open',
      }),
    );
    const read = ok(await say('member', 'GET', item(fb))).feedback.questions;
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({
      status: 'answered',
      prompt: 'Which filter was set?',
      answer: 'Status is open',
    });
    expect(read[0].answeredAt).toEqual(expect.any(String));
  });

  it('refuses a prompt shorter than the floor, naming the field', async () => {
    const fb = await file('The board jumps');
    const r = await say('member', 'POST', item(fb, 'clarification'), {
      prompt: 'Why',
      needed: 'x',
      recommended: 'The default answer',
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.json)).toMatch(/prompt/);
  });
});

describe('a draft is compared with the filed items before it is sent', () => {
  it('answers why nothing was compared where no provider can embed, never an empty match', async () => {
    const r = ok(
      await say('member', 'POST', at('/feedback/similar'), {
        title: 'Saving the board loses the cards',
        body: 'Every card is gone after a save.',
      }),
    );
    expect(r.status).not.toBe('ok');
    expect(['provider_not_configured', 'withheld_by_policy', 'failed']).toContain(r.status);
    expect(r.message).toBeTruthy();
    expect(r.hits).toEqual([]);
  });

  it('refuses a draft with no title, and a field the shape does not name', async () => {
    expect((await say('member', 'POST', at('/feedback/similar'), { body: 'x' })).status).toBe(400);
    const extra = await say('member', 'POST', at('/feedback/similar'), {
      title: 'A title',
      kind: 'bug',
    });
    expect(extra.status).toBe(400);
  });
});

// forge-dev 2026-11-09: FB-1..FB-90 answered 500 on their progress, the item read finding no line in
// the list's newest 500. An item named by key is read past that window (REQ-47 BC-3).
describe('an item older than the list window still reads its progress', () => {
  it('answers the oldest item once 500 newer ones fill the list', async () => {
    const old = await file('The oldest report on the board');
    ok(await say('owner', 'POST', item(old, 'triage'), { route: 'decline', note: 'Not ours.' }));
    await rows(sql`
      INSERT INTO feedback (project_id, fb_seq, kind, title, reporter_agency, reported_by, where_seen, created_at)
      SELECT ${projectId}, 100000 + g, 'bug', 'A newer report ' || g, 'human',
             (SELECT reported_by FROM feedback WHERE project_id = ${projectId} LIMIT 1), 'The board',
             now() + make_interval(secs => g)
        FROM generate_series(1, 500) g`);
    const listed = ok(await say('member', 'GET', at('/feedback')));
    expect((listed.feedback as Array<{ key: string }>).some((f) => f.key === old)).toBe(false);

    const p = await progress(old);
    expect(p.key).toBe(old);
    expect(p.work.state).toBe('no_work');
  });
});
