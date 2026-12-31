/**
 * A park's question is owed by what the park waits on (ISS-1127). epod ISS-63 was parked at
 * `needs_resource` on forge ISS-1125's production monitor, and its question opened as `human`, so it
 * sat in the owner's Needs you though no person owed an act. A resource, or another issue the park's
 * `needs` names, is the master's (`master_or_peer`); the issue's own merge mark answers its question
 * (`machine`); an answer or a decision a person owes stays `human` and stays in Needs you.
 */

// @direct-test-of packages/core/src/issues/park-owed.ts
// @direct-test-of packages/core/src/issues/park-question.ts
// @direct-test-of packages/core/src/questions/write.ts
// @direct-test-of packages/core/src/questions/needs-you-read.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeWorld,
  type Doc,
  type EcosystemWorld,
  formEcosystem,
  ok,
  openWorld,
  type Reply,
  requester,
  settleOutbox,
  writeInterfaces,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';

let w: EcosystemWorld;
let projectId: string;
let ownerId: string;
let askedMember = '';
let otherMember = '';
let outsider = '';
let say: (
  who: 'owner' | 'master' | 'asked' | 'other',
  method: string,
  path: string,
  body?: Doc,
) => Promise<Reply>;

beforeAll(async () => {
  w = await openWorld();
  await formEcosystem(w);
  await writeInterfaces(w);
  projectId = w.project.forge;
  ownerId = w.user.platform;
  const { mintPat } = await import('../../src/credentials/pat.js');
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agent, 'member');
  const { userToken } = await import('../helpers/api.js');
  askedMember = (await createTestUser({ verified: true })).id;
  otherMember = (await createTestUser({ verified: true })).id;
  await addProjectMember(projectId, askedMember, 'member');
  await addProjectMember(projectId, otherMember, 'member');
  outsider = (await createTestUser({ verified: true })).id;
  say = requester(w.app, {
    asked: await userToken(askedMember),
    other: await userToken(otherMember),
    owner: w.token.platform,
    master: (
      await mintPat({ permissions: ['*'], userId: agent, name: 'master', projectIds: [projectId] })
    ).plaintext,
  });
}, 180_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
});

let seq = 11270;
/** An issue planted at `in_progress`, the status its park returns to, or at another with its mark. */
async function plantIssue(
  status = 'in_progress',
  merged = false,
): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  seq += 1;
  const { db } = await import('../../src/db/client.js');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`
      INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at)
      VALUES (${id}, ${projectId}, ${seq}, ${`planted ${seq}`}, ${status}, ${ownerId},
              ${merged ? sql`now()` : null})
    `),
  );
  return { id, key: `ISS-${seq}` };
}

type Asked = { id: string; blocker_kind: string; answer: Doc };
const park = async (issueId: string, body: Doc): Promise<Asked> => {
  const answer = ok(
    await say('master', 'POST', `/api/issues/${issueId}/transition`, {
      toStatus: 'needs_info',
      ...body,
    }),
  );
  await settleOutbox();
  const [q] = await rows<{ id: string; blocker_kind: string }>(sql`
    SELECT id, blocker_kind FROM agent_questions
     WHERE issue_id = ${issueId} AND status = 'open' ORDER BY created_at DESC, id DESC LIMIT 1
  `);
  expect(q, 'the park asked no question').toBeDefined();
  return { ...(q as { id: string; blocker_kind: string }), answer };
};

/** Every word the owner's Needs you serves: its decisions and its rows. */
const ownersNeedsYou = async () =>
  JSON.stringify([
    ok(await say('owner', 'GET', `/api/projects/${projectId}/needs-you/decisions`)),
    ok(await say('owner', 'GET', `/api/projects/${projectId}/needs-you`)),
  ]);

describe('a park on a resource or another issue is no person’s (ISS-1127)', () => {
  it('a park at needs_resource whose needs names another issue is the master’s, never in Needs you', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The production monitor this check reads is not deployed yet.',
      waitingKind: 'needs_resource',
      needs: 'forge ISS-1125, the production monitor, deployed',
    });
    expect(q.blocker_kind).toBe('master_or_peer');
    expect(await ownersNeedsYou()).not.toContain(q.id);
    const { questionsOwedToAgents } = await import('../../src/questions/index.js');
    expect((await questionsOwedToAgents(projectId)).map((o) => o.id)).toContain(q.id);
    // the issue still reads what it waits on, and that its park asks it
    const parkView = ok(await say('owner', 'GET', `/api/issues/${issue.id}/park`)).park as Doc;
    expect(parkView.owes).toBe('resource');
    expect(parkView.openQuestionIds).toEqual([q.id]);
  });

  it('a decision park whose needs names another issue waits on that delivery, the master’s', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The export reads the format the other issue settles.',
      waitingKind: 'needs_decision',
      needs: 'ISS-9001 landed, which fixes the export format',
    });
    expect(q.blocker_kind).toBe('master_or_peer');
    expect(await ownersNeedsYou()).not.toContain(q.id);
  });

  it('a decision park naming an issue still open waits on its delivery, and its answer says so (ISS-1292)', async () => {
    const other = await plantIssue();
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The export reads the format the other issue settles.',
      waitingKind: 'needs_decision',
      needs: `${other.key} landed, which fixes the export format`,
    });
    expect(q.blocker_kind).toBe('master_or_peer');
    expect(q.answer.parkQuestion).toMatchObject({ id: q.id, owedBy: 'master_or_peer' });
    expect(q.answer.parkQuestion.because).toContain(other.key);
  });

  it('a decision park naming a landed, closed or dropped issue as a reference is a person’s (ISS-1292)', async () => {
    for (const [status, merged] of [
      ['closed', true],
      ['dropped', false],
      ['awaiting_release', true],
    ] as const) {
      const shipped = await plantIssue(status, merged);
      const issue = await plantIssue();
      const q = await park(issue.id, {
        reason: 'Upgrading the box runner is the owner’s act.',
        waitingKind: 'needs_decision',
        needs: `Upgrade forge-runner on the box to a build at or after ${shipped.key}`,
        serious: true,
      });
      expect(q.blocker_kind, status).toBe('human');
      expect(q.answer.parkQuestion, status).toMatchObject({ id: q.id, owedBy: 'human' });
      expect(q.answer.parkQuestion.because, status).toContain(
        'the park gave no party, so the owner is asked',
      );
      expect(await ownersNeedsYou(), status).toContain(q.id);
    }
  });

  it('a park on its own merge mark is answered by the mark, no person’s', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'Waits on its own landing.',
      waitingKind: 'needs_answer',
      awaitsMerge: { issueId: issue.id },
    });
    expect(q.blocker_kind).toBe('machine');
    expect(await ownersNeedsYou()).not.toContain(q.id);
  });

  it('a decision a person owes stays theirs, even where its needs names the parked issue itself', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'Which GitLab group does the mirror read from?',
      waitingKind: 'needs_decision',
      needs: `the group ${issue.key} mirrors, and who decided`,
      serious: true,
    });
    expect(q.blocker_kind).toBe('human');
    // the read the planted parks were in: a person's park question is there
    expect(await ownersNeedsYou()).toContain(q.id);
  });
});

describe('a park names the one member it is asked of (ISS-1863, FB-1160)', () => {
  const needsYouOf = async (who: 'owner' | 'asked' | 'other') =>
    JSON.stringify(ok(await say(who, 'GET', `/api/projects/${projectId}/needs-you/decisions`)));

  it('stands in the named member’s Needs you alone and says whom it asks', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'Does the read-only production role go ahead?',
      waitingKind: 'needs_answer',
      needs: 'a yes or no on the production role',
      askedOf: askedMember,
      serious: true,
    });
    expect(q.blocker_kind).toBe('human');
    const [row] = await rows<{ asked_of_user_id: string | null }>(
      sql`SELECT asked_of_user_id FROM agent_questions WHERE id = ${q.id}`,
    );
    expect(row?.asked_of_user_id).toBe(askedMember);
    expect(await needsYouOf('asked')).toContain(q.id);
    expect(await needsYouOf('other')).not.toContain(q.id);
    expect(await needsYouOf('owner')).not.toContain(q.id);
  });

  it('the waits list and the owner-wait hand-over name only that member', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'Does the read-only production role go ahead?',
      waitingKind: 'needs_answer',
      needs: 'a yes or no on the production role',
      askedOf: askedMember,
      serious: true,
    });
    const { projectWaits } = await import('../../src/support/wait-reminder-waits.js');
    const waits = await projectWaits(projectId, 'forge', null, new Date());
    const wait = waits.find((x) => x.id.includes(q.id) || x.link.includes(issue.id));
    expect(wait, 'the park is in the waits list').toBeDefined();
    expect(wait?.owes.map((o) => o.userId)).toEqual([askedMember]);
  });

  it('a park naming nobody is asked of the owner alone, never every writer (ISS-1936)', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'Which of the two?',
      waitingKind: 'needs_answer',
      needs: 'which of the two',
      serious: true,
    });
    expect(await needsYouOf('owner')).toContain(q.id);
    expect(await needsYouOf('asked')).not.toContain(q.id);
    expect(await needsYouOf('other')).not.toContain(q.id);
  });

  it('an account that is no member of the project is refused by name, writing nothing', async () => {
    const issue = await plantIssue();
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'Does the read-only production role go ahead?',
      waitingKind: 'needs_answer',
      needs: 'a yes or no',
      askedOf: outsider,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('QUESTION_ASKED_OF_NOT_MEMBER');
    const [now] = await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE id = ${issue.id}`,
    );
    expect(now?.status).toBe('in_progress');
  });

  it('askedOf beside a merge mark is refused: the mark answers, no member is asked', async () => {
    const issue = await plantIssue();
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'Waiting on my own merge.',
      waitingKind: 'needs_answer',
      awaitsMerge: { issueId: issue.id },
      askedOf: askedMember,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('askedOf');
  });
});

describe('a park states whom it waits on, and its words are only a reported fallback (ISS-1865)', () => {
  const judged: Array<[string, string, string]> = [
    ['ba', 'The BA confirms the wording; the owner does not need to answer this.', 'ba'],
    ['person', 'The designer supplies the icon set for the toolbar.', 'person'],
    ['person', 'The customer sends the logo files.', 'person'],
    ['person', 'Tuyen confirms the store opening hours.', 'person'],
  ];

  it.each(judged)(
    'waitsOn %s: "%s" is the master’s or a peer’s and never in the owner’s Needs you',
    async (waitsOn, needs) => {
      const issue = await plantIssue();
      const q = await park(issue.id, {
        reason: 'Waiting on a party that is not the owner.',
        waitingKind: 'needs_answer',
        needs,
        waitsOn,
        who: 'Tuyen',
      });
      expect(q.blocker_kind).toBe('master_or_peer');
      expect(JSON.stringify(q.answer)).toContain('so no owner is asked');
      expect(await ownersNeedsYou()).not.toContain(q.id);
    },
  );

  it('waitsOn owner reaches the owner', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The owner picks the plan.',
      waitingKind: 'needs_decision',
      needs: 'Which pricing plan ships first?',
      waitsOn: 'owner',
      serious: true,
    });
    expect(q.blocker_kind).toBe('human');
    expect(await ownersNeedsYou()).toContain(q.id);
  });

  it('no party stated: the words are read, and the question says so with the word it matched', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The BA must confirm.',
      waitingKind: 'needs_answer',
      needs: 'The BA confirms the wording.',
    });
    expect(q.blocker_kind).toBe('master_or_peer');
    expect(JSON.stringify(q.answer)).toContain('guessed from \\"BA\\" in needs');
    // the boundary: nothing names a party, nothing is stated, and a person still owes it
    const plain = await park((await plantIssue()).id, {
      reason: 'Needs a go-live time.',
      waitingKind: 'needs_answer',
      needs: 'The pricing page goes live at 5 pm.',
      serious: true,
    });
    expect(plain.blocker_kind).toBe('human');
    expect(plain.answer.parkQuestion.because).toContain('the park gave no party');
    // the judge's FB-1162 phrasing: the owner is named only to say he is not asked (ISS-1936, L-364),
    // so the BA it names is read as the party and no owner is asked
    const owner = await park((await plantIssue()).id, {
      reason: 'The BA must confirm.',
      waitingKind: 'needs_answer',
      needs: 'The BA confirms the wording; the owner does not need to answer this.',
    });
    expect(owner.blocker_kind).toBe('master_or_peer');
    expect(JSON.stringify(owner.answer)).toContain('guessed from \\"BA\\" in needs');
  });

  it('a party that is not one of the five is refused by name with the valid ones, writing nothing', async () => {
    const issue = await plantIssue();
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'x',
      waitingKind: 'needs_answer',
      needs: 'x',
      waitsOn: 'designer',
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.json)).toContain('waitsOn is one of owner, ba, master, peer, person');
    const [now] = await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE id = ${issue.id}`,
    );
    expect(now?.status).toBe('in_progress');
  });

  it('who without waitsOn is refused naming waitsOn', async () => {
    const issue = await plantIssue();
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'x',
      waitingKind: 'needs_answer',
      needs: 'x',
      who: 'Tuyen',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('waitsOn');
  });
});

describe('a park asks a person only what only a person owns (ISS-2401 c1, REQ-133 BC-4)', () => {
  const routine = {
    toStatus: 'needs_info',
    reason: 'Should the button read Save or Store?',
    waitingKind: 'needs_decision',
    needs: 'Save or Store on the toolbar button',
  };

  it('a routine choice parked on a person is refused QUESTION_AGENT_DECIDES, writing nothing', async () => {
    const issue = await plantIssue();
    for (const extra of [{}, { waitsOn: 'owner' }, { askedOf: askedMember }]) {
      const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
        ...routine,
        ...extra,
      });
      expect(res.status, JSON.stringify(extra)).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(res.json)).toContain('QUESTION_AGENT_DECIDES');
    }
    const [now] = await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE id = ${issue.id}`,
    );
    expect(now?.status).toBe('in_progress');
    const asked = await rows(sql`SELECT id FROM agent_questions WHERE issue_id = ${issue.id}`);
    expect(asked).toHaveLength(0);
    const said = await rows(sql`SELECT id FROM comments WHERE issue_id = ${issue.id}`);
    expect(said).toHaveLength(0);
  });

  it('a park on what only a person owns, marked serious, reaches them and keeps the mark', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, {
      reason: 'The monitor plan costs 400 USD a month; does it go ahead?',
      waitingKind: 'needs_decision',
      needs: 'a yes or no on spending 400 USD a month',
      serious: true,
    });
    expect(q.blocker_kind).toBe('human');
    const [row] = await rows<{ serious: boolean }>(
      sql`SELECT serious FROM agent_questions WHERE id = ${q.id}`,
    );
    expect(row?.serious).toBe(true);
    expect(await ownersNeedsYou()).toContain(q.id);
  });

  it('a routine park on a party that is no person-owner, the master, is accepted', async () => {
    const issue = await plantIssue();
    const q = await park(issue.id, { ...routine, waitsOn: 'master' });
    expect(q.blocker_kind).toBe('master_or_peer');
  });

  it('serious on a move that asks no person is refused by name', async () => {
    const issue = await plantIssue();
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'on_hold',
      reason: 'Paused for the batch.',
      serious: true,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('`serious`');
  });
});
