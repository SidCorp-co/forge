// ISS-2282 c4, c36, c54: a pause naming a person is that person's wait, the owner by name included.
// @direct-test-of packages/core/src/issues/park-repoint.ts
// @direct-test-of packages/core/src/issues/park-outsider.ts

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
let ownerHandle = '';
let say: (who: 'owner' | 'master', method: string, path: string, body?: Doc) => Promise<Reply>;

beforeAll(async () => {
  w = await openWorld();
  await formEcosystem(w);
  await writeInterfaces(w);
  projectId = w.project.forge;
  ownerId = w.user.platform;
  const [owner] = await rows<{ email: string }>(sql`SELECT email FROM users WHERE id = ${ownerId}`);
  ownerHandle = owner?.email.split('@')[0] ?? '';
  const { mintPat } = await import('../../src/credentials/pat.js');
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agent, 'member');
  say = requester(w.app, {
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

let seq = 22820;
async function plantIssue(): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  seq += 1;
  const { db } = await import('../../src/db/client.js');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`
      INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
      VALUES (${id}, ${projectId}, ${seq}, ${`planted ${seq}`}, 'in_progress', ${ownerId})
    `),
  );
  return { id, key: `ISS-${seq}` };
}

type Row = {
  id: string;
  blocker_kind: string;
  asked_of_user_id: string | null;
  waits_on_name: string | null;
  created_at: Date;
};
const questionOf = async (issueId: string): Promise<Row> => {
  const [q] = await rows<Row>(sql`
    SELECT id, blocker_kind, asked_of_user_id, waits_on_name, created_at FROM agent_questions
     WHERE issue_id = ${issueId} AND status = 'open' ORDER BY created_at DESC LIMIT 1
  `);
  expect(q, 'the park asked no question').toBeDefined();
  return q as Row;
};
const park = async (issueId: string, body: Doc) => {
  const answer = ok(
    await say('master', 'POST', `/api/issues/${issueId}/transition`, {
      toStatus: 'needs_info',
      ...body,
    }),
  );
  await settleOutbox();
  return { q: await questionOf(issueId), answer };
};
const ownersNeedsYou = async () =>
  JSON.stringify(ok(await say('owner', 'GET', `/api/projects/${projectId}/needs-you/decisions`)));
const remindedTo = async (questionId: string, issueId: string) => {
  const { projectWaits, dueWaits } = await import('../../src/support/wait-reminder-waits.js');
  const later = new Date(Date.now() + 14 * 3_600_000);
  const due = dueWaits(await projectWaits(projectId, 'forge', null, later), later);
  const wait = due.find((x) => x.id.includes(questionId) || x.link.includes(issueId));
  return wait?.owes.map((o) => o.userId) ?? [];
};
const owedToAgents = async () => {
  const { questionsOwedToAgents } = await import('../../src/questions/index.js');
  return questionsOwedToAgents(projectId);
};

describe('a pause names the owner by name, the orvio ISS-328 shape (c54 a)', () => {
  it('a resource pause naming the owner in what it needs stands in his Needs you and the morning reminder', async () => {
    const issue = await plantIssue();
    const { q } = await park(issue.id, {
      reason: 'The camera scan needs a person at the device.',
      waitingKind: 'needs_resource',
      needs: `${ownerHandle} scans the camera once at the device`,
      serious: true,
    });
    expect(q).toMatchObject({ blocker_kind: 'human', asked_of_user_id: ownerId });
    expect(await ownersNeedsYou()).toContain(q.id);
    expect(await remindedTo(q.id, issue.id)).toEqual([ownerId]);
  });

  it('a resource pause naming nobody stays the master’s, with no name', async () => {
    const { q } = await park((await plantIssue()).id, {
      reason: 'The bucket is not provisioned yet.',
      waitingKind: 'needs_resource',
      needs: 'a storage bucket provisioned',
    });
    expect(q).toMatchObject({ blocker_kind: 'master_or_peer', waits_on_name: null });
    expect(await ownersNeedsYou()).not.toContain(q.id);
  });
});

describe('a pause already standing is told whom it waits on (c54 b)', () => {
  it('naming the owner puts its own question to him, kind, status and age kept, and the answer says so', async () => {
    const issue = await plantIssue();
    const { q: before } = await park(issue.id, {
      reason: 'The camera scan needs a person at the device.',
      waitingKind: 'needs_resource',
      needs: 'one camera scan at the device',
    });
    expect(before.blocker_kind).toBe('master_or_peer');
    const answer = ok(
      await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
        toStatus: 'needs_info',
        reason: 'Only the owner can stand at the device.',
        waitsOn: 'person',
        who: ownerHandle,
        serious: true,
      }),
    );
    expect(answer.parkQuestion).toMatchObject({ id: before.id, owedBy: 'human' });
    const after = await questionOf(issue.id);
    expect(after).toMatchObject({
      id: before.id,
      blocker_kind: 'human',
      asked_of_user_id: ownerId,
    });
    expect(after.created_at).toEqual(before.created_at);
    const [now] = await rows<{ status: string; waiting_kind: string }>(
      sql`SELECT status, waiting_kind FROM issues WHERE id = ${issue.id}`,
    );
    expect(now).toEqual({ status: 'needs_info', waiting_kind: 'needs_resource' });
    expect(await ownersNeedsYou()).toContain(before.id);
    expect(await remindedTo(before.id, issue.id)).toEqual([ownerId]);
    const again = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'Same again.',
      waitsOn: 'person',
      who: ownerHandle,
    });
    expect(JSON.stringify(again.json)).toContain('NO_OP');
  });

  it('a park waiting on its merge mark has no question to put to a person, refused by name', async () => {
    const issue = await plantIssue();
    await park(issue.id, {
      reason: 'Waits on its landing.',
      waitingKind: 'needs_answer',
      awaitsMerge: { issueId: issue.id },
    });
    const res = await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'The owner checks it.',
      waitsOn: 'owner',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('NEEDS_NOT_APPLICABLE');
  });
});

describe('a named person who is no member waits on them, never the master’s to decide (c4, c36)', () => {
  it('the sidcorp-mail ISS-62 shape: thanhnh is said back as no member, and the owner named beside is asked', async () => {
    const issue = await plantIssue();
    const { q, answer } = await park(issue.id, {
      reason: 'The node change waits on an OK.',
      waitingKind: 'needs_decision',
      needs: 'the OK of thanhnh on the node change',
      waitsOn: 'person',
      who: 'thanhnh',
    });
    expect(q).toMatchObject({ blocker_kind: 'master_or_peer', waits_on_name: 'thanhnh' });
    expect(answer.parkQuestion).toMatchObject({ waitsOn: 'thanhnh' });
    expect(answer.parkQuestion.because).toContain('no project member');
    expect((await owedToAgents()).find((o) => o.id === q.id)?.waitsOn).toBe('thanhnh');
    const { q: both } = await park((await plantIssue()).id, {
      reason: 'The node change waits on an OK.',
      waitingKind: 'needs_decision',
      needs: `the OK of thanhnh or ${ownerHandle}`,
      serious: true,
    });
    expect(both).toMatchObject({ blocker_kind: 'human', asked_of_user_id: ownerId });
  });

  it('the sid-sso ISS-21 shape names the admin, and the master’s brief lists it as theirs', async () => {
    const { q } = await park((await plantIssue()).id, {
      reason: 'Login needs a real account.',
      waitingKind: 'needs_resource',
      needs: 'An admin sends a real SID invite; the invitee sets a password.',
    });
    expect(q).toMatchObject({ blocker_kind: 'master_or_peer', waits_on_name: 'the admin' });
    expect(await ownersNeedsYou()).not.toContain(q.id);
    expect((await owedToAgents()).find((o) => o.id === q.id)?.waitsOn).toBe('the admin');
  });
});

describe('a non-member named only in the words is theirs, said back, and the issue waits on them (ISS-2395 c6, c11)', () => {
  const standingOf = async (key: string) => {
    const all = ok(await say('owner', 'GET', `/api/projects/${projectId}/standings`)).standings;
    return all.find((s: Doc) => s.subject.key === key)?.waitingOn;
  };

  it('a resource scan and a decision OK by thanhnh, and a stated thanhnh, never read as the master’s', async () => {
    for (const body of [
      { waitingKind: 'needs_resource', needs: 'thanhnh scans one camera code at the device' },
      { waitingKind: 'needs_decision', needs: 'the OK of thanhnh on the node change' },
      {
        waitingKind: 'needs_decision',
        needs: 'an OK on the node',
        waitsOn: 'person',
        who: 'thanhnh',
      },
    ]) {
      const issue = await plantIssue();
      const { q, answer } = await park(issue.id, { reason: 'It waits on thanhnh.', ...body });
      expect(q, body.needs).toMatchObject({
        blocker_kind: 'master_or_peer',
        waits_on_name: 'thanhnh',
      });
      expect(answer.parkQuestion, body.needs).toMatchObject({ waitsOn: 'thanhnh' });
      expect(answer.parkQuestion.because, body.needs).toContain('thanhnh, no project member');
      expect(await ownersNeedsYou()).not.toContain(q.id);
      expect((await owedToAgents()).find((o) => o.id === q.id)?.waitsOn).toBe('thanhnh');
      const wait = await standingOf(issue.key);
      expect(wait, body.needs).toMatchObject({ kind: 'person', who: 'thanhnh' });
      expect(wait.rule).toContain('no member of this project');
    }
  });

  it('an account of the organisation outside the project, named in the words, is said back by name', async () => {
    const outsider = await createTestUser();
    await rows(sql`UPDATE users SET display_name = 'Thanh Nguyen' WHERE id = ${outsider.id}`);
    await rows(sql`
      INSERT INTO organization_members (org_id, user_id, role)
      SELECT org_id, ${outsider.id}, 'member' FROM projects WHERE id = ${projectId}`);
    const issue = await plantIssue();
    const { q, answer } = await park(issue.id, {
      reason: 'The DPA needs a signature.',
      waitingKind: 'needs_resource',
      needs: 'a DPA signed by Thanh Nguyen',
    });
    expect(q).toMatchObject({ blocker_kind: 'master_or_peer', waits_on_name: 'Thanh Nguyen' });
    expect(answer.parkQuestion.because).toContain('an account of the organisation');
    expect(await standingOf(issue.key)).toMatchObject({ kind: 'person', who: 'Thanh Nguyen' });
  });

  it('the boundary: a resource naming nobody stays the master’s supply, its standing unchanged', async () => {
    const issue = await plantIssue();
    await park(issue.id, {
      reason: 'The bucket is not provisioned yet.',
      waitingKind: 'needs_resource',
      needs: 'staging must be up again',
    });
    expect(await standingOf(issue.key)).toMatchObject({ kind: 'answer', who: 'A resource' });
  });
});
