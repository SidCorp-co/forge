import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { peopleOf } from '../../src/lib/people.js';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import {
  ago,
  issue,
  requirement,
  servingMaster,
  type World,
  world,
} from '../helpers/forecast-world.js';
import { declareControls } from '../helpers/project-controls.js';
import { seedProductionDeployTrigger } from '../helpers/release-world.js';

// ISS-461 round 3 (REQ-35 BC-5): a requirement's standing names whom it actually waits on, read
// through the requirement route a page reads: the person owing the release cut once every issue has
// landed, the release linked; what a parked issue waits on, the issue linked; its issues only while
// one is worked. The page's strip reads nothing else. REQ-48 BC-9 rolls an issue stuck by its own
// standing up first: here a master serves and every running issue holds a run, so none is stuck and
// each rule below is the one that answers (the roll-up is `standing-stuck.test.ts`'s).
// @direct-test-of packages/core/src/requirements/standing-work.ts
// @direct-test-of packages/core/src/lib/standing-times.ts

/** An agreed requirement at r1 with an owner, moved inside the kernel's own transaction, so the turn reaches its issues. */
async function agreed(w: World, title: string): Promise<{ id: string; key: string }> {
  const r = await requirement(w, title);
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
    await tx.execute(sql`
      INSERT INTO requirement_revisions (requirement_id, revision, state, spec, reason, author_id, author_agency, decided_by, decided_at)
      VALUES (${r.id}, 1, 'current', ${JSON.stringify({ goal: title })}::jsonb, 'seed', ${w.userId}, 'human', ${w.userId}, now())
    `);
    await tx.execute(sql`
      UPDATE requirements SET status = 'agreed', current_revision = 1, owner_id = ${w.userId}
       WHERE id = ${r.id}`);
  });
  return r;
}

/** An issue a run is moving right now: a running pipeline run on it. */
async function running(w: World, issueId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status, started_at)
    VALUES (${randomUUID()}, ${w.projectId}, ${issueId}, 'issue', 'running', now())
  `);
}

async function waitOf(w: World, token: string, key: string): Promise<Body> {
  const res = await api(token, 'GET', `/api/projects/${w.projectId}/requirements/${key}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.standing as Body).waitingOn as Body;
}

describe('whom a requirement waits on once its issues exist', () => {
  let w: World;
  let memberToken = '';
  let adminName = '';
  const req = { landed: '', parked: '', running: '', queued: '' };
  let parkedKey = '';

  beforeAll(async () => {
    w = await world();
    await servingMaster(w);
    // a release is cut by hand: the master cuts it, or the admin (project.admin) where the project is strict
    await seedProductionDeployTrigger(w.projectId, w.userId, 'on-request');
    const member = await createTestUser({ verified: true });
    await addProjectMember(w.projectId, member.id, 'member');
    memberToken = await userToken(member.id);
    adminName = (await peopleOf([w.userId])).get(w.userId)?.name ?? '';

    const landed = await agreed(w, 'The board loads fast');
    for (const at of [5, 4]) {
      await issue(w, {
        status: 'awaiting_release',
        createdAt: ago(at),
        mergedAt: ago(at - 1),
        requirementId: landed.id,
      });
    }
    await issue(w, {
      status: 'closed',
      createdAt: ago(9),
      mergedAt: ago(8),
      requirementId: landed.id,
    });
    req.landed = landed.key;

    const parked = await agreed(w, 'The board exports its cards');
    parkedKey = (
      await issue(w, {
        status: 'needs_info',
        waitingKind: 'needs_decision',
        createdAt: ago(3),
        requirementId: parked.id,
      })
    ).key;
    await running(
      w,
      (await issue(w, { status: 'in_progress', createdAt: ago(2), requirementId: parked.id })).id,
    );
    req.parked = parked.key;

    const moving = await agreed(w, 'The board keeps its cards');
    await running(
      w,
      (await issue(w, { status: 'in_progress', createdAt: ago(2), requirementId: moving.id })).id,
    );
    await issue(w, {
      status: 'awaiting_release',
      createdAt: ago(3),
      mergedAt: ago(1),
      requirementId: moving.id,
    });
    req.running = moving.key;

    const queued = await agreed(w, 'The board prints its cards');
    await issue(w, { status: 'open', createdAt: ago(2), requirementId: queued.id });
    await issue(w, {
      status: 'awaiting_release',
      createdAt: ago(3),
      mergedAt: ago(1),
      requirementId: queued.id,
    });
    req.queued = queued.key;
  }, 120_000);

  // ISS-1058: the cut is routine, so the project's master owes it, whoever reads (`who-owes.ts`)
  it('names the master who owes the cut, and the version, once every issue not shipped has landed', async () => {
    for (const token of [memberToken, w.token]) {
      const wait = await waitOf(w, token, req.landed);
      expect(wait).toMatchObject({ kind: 'agent', who: "The project's master", refers: 'release' });
      expect(wait.act).toMatch(/^cut \d+\.\d+\.\d+/);
      expect(wait.ref).toBe((wait.act as string).replace(/^cut /, ''));
    }
  });

  it('names what a parked issue waits on, its key linked, while another issue runs', async () => {
    const wait = await waitOf(w, memberToken, req.parked);
    // ISS-2283: a park nobody was asked is the master's to ask or record, the requirement says on which issue
    expect(wait).toMatchObject({
      kind: 'agent',
      who: 'Master',
      refers: 'issue',
      ref: parkedKey,
      // the act names the issue by its title, its key the ref a reader links (ISS-1184)
      act: expect.stringMatching(
        /^ask the person, or record whom it waits on and until when on “.+”$/,
      ),
    });
    expect(wait.who).not.toBe('Issues');
  });

  it('says its issues only while one of them is worked', async () => {
    expect(await waitOf(w, memberToken, req.running)).toMatchObject({
      kind: 'issue',
      who: 'Issues',
      act: 'Running 1 of 2',
    });
  });

  it('waits on the master to take a queued issue, never on its issues', async () => {
    const wait = await waitOf(w, memberToken, req.queued);
    expect(wait).toMatchObject({ kind: 'agent', who: 'Master' });
    expect(wait.act).toMatch(/^take “.+” next$/);
    expect(wait.act, 'a key is no name (ISS-1184)').not.toMatch(/[A-Z]+-\d+/);
  });
  // last: the project turns strict, so the cut is the admin's again
  it('names the admin who owes the cut on a strict project, as You to that admin', async () => {
    await declareControls(w.projectId, w.userId, { gates: { profile: 'strict' } });
    const asMember = await waitOf(w, memberToken, req.landed);
    expect(asMember).toMatchObject({ kind: 'person', who: adminName, refers: 'release' });
    expect(asMember.who).not.toBe('Issues');
    expect(await waitOf(w, w.token, req.landed)).toMatchObject({
      kind: 'you',
      who: 'You',
      refers: 'release',
    });
  });
});
