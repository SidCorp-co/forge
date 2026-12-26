/**
 * ISS-1536 phase 1 (REQ-110): the case conversation record over HTTP on a throwaway Postgres. A case
 * is opened, said in, escalated to the owner, shared with another project's master and resolved; each
 * refusal the record owns is planted and answered by name, and the database's own checks refuse a
 * state the service never writes.
 *
 * @direct-test-of packages/core/src/cases/service.ts
 * @direct-test-of packages/core/src/cases/routes.ts
 * @direct-test-of packages/core/src/cases/read.ts
 * @direct-test-of packages/core/src/cases/access.ts
 * @direct-test-of packages/core/src/cases/index.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  closeWorld,
  type Doc,
  refusedByDb,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

type Who = 'owner' | 'member' | 'viewer' | 'outsider' | 'peer';
const token = {} as Record<Who, string>;
let home = '';
let away = '';
let caseId = '';

const say = async (who: Who, method: 'GET' | 'POST', path: string, body?: unknown) => {
  const r = await api(token[who], method, path, body);
  return { status: r.status, body: r.body as Doc };
};
const code = (r: { body: Doc }) => r.body.code as string;
const cases = () => `/api/projects/${home}/cases`;
const inCase = (tail = '') => `/api/cases/${caseId}${tail}`;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const users = {
    owner: await createTestUser({ verified: true }),
    member: await createTestUser({ verified: true }),
    viewer: await createTestUser({ verified: true }),
    outsider: await createTestUser({ verified: true }),
    peer: await createTestUser({ verified: true }),
  };
  for (const who of Object.keys(users) as Who[]) token[who] = await userToken(users[who].id);
  home = (await createTestProject(users.owner.id)).id;
  away = (await createTestProject(users.peer.id)).id;
  await addProjectMember(home, users.member.id, 'member');
  await addProjectMember(home, users.viewer.id, 'viewer');
}, 120_000);

afterAll(closeWorld);

describe('opening a case', () => {
  it('a viewer, who holds no write, cannot open one', async () => {
    const r = await say('viewer', 'POST', cases(), {
      title: 'a need',
      as: 'master',
      message: 'hi',
    });
    expect(r.status).toBe(403);
  });

  it('refuses a seat the caller does not hold, a voiceless asker and a peer opener, each by name', async () => {
    const owner = await say('member', 'POST', cases(), {
      title: 'a need',
      as: 'owner',
      message: 'hi',
    });
    expect([owner.status, code(owner)]).toEqual([403, 'CASE_ROLE_NOT_HELD']);
    const asker = await say('member', 'POST', cases(), {
      title: 'a need',
      as: 'asker',
      message: 'hi',
    });
    expect([asker.status, code(asker)]).toEqual([403, 'CASE_ROLE_CANNOT_SAY']);
    const peer = await say('member', 'POST', cases(), {
      title: 'a need',
      as: 'peer_master',
      message: 'hi',
    });
    expect(code(peer)).toBe('CASE_PEER_PROJECT_INVALID');
    const past = await say('member', 'POST', cases(), {
      title: 'a need',
      as: 'master',
      message: 'hi',
      followUpAt: '2020-01-01T00:00:00Z',
    });
    expect(code(past)).toBe('CASE_FOLLOW_UP_PAST');
    expect((await say('member', 'GET', cases())).body.cases).toEqual([]);
  });

  it('opens with its seats and a first message, and lists it', async () => {
    const r = await say('member', 'POST', cases(), {
      title: 'Why did the preview stop answering',
      as: 'room_agent',
      message: 'The person says the preview shows a blank page.',
      seats: [{ role: 'asker' }, { role: 'master' }],
    });
    expect(r.status).toBe(201);
    caseId = r.body.id as string;
    expect(r.body).toMatchObject({
      state: 'open',
      waitingOn: null,
      openedBy: 'room_agent',
      messages: 1,
    });
    expect(r.body.participants.map((p: Doc) => p.role).sort()).toEqual([
      'asker',
      'master',
      'room_agent',
    ]);
    expect(r.body.log).toMatchObject([{ seq: 1, move: 'say', by: { role: 'room_agent' } }]);
    const list = await say('viewer', 'GET', `${cases()}?state=open`);
    expect(list.body.cases.map((c: Doc) => c.id)).toEqual([caseId]);
  });
});

describe('saying in a case', () => {
  it('refuses a say by a seat the case does not hold, and by the asker', async () => {
    const owner = await say('owner', 'POST', inCase('/messages'), {
      as: 'owner',
      body: 'I decide',
    });
    expect([owner.status, code(owner)]).toEqual([403, 'CASE_SAYER_NOT_PARTICIPANT']);
    const asker = await say('member', 'POST', inCase('/messages'), { as: 'asker', body: 'me' });
    expect(code(asker)).toBe('CASE_ROLE_CANNOT_SAY');
  });

  it('refuses a say as a seat the caller holds no grant for, even when the case is readable', async () => {
    const r = await say('viewer', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'a viewer says',
    });
    expect([r.status, code(r)]).toEqual([403, 'CASE_ROLE_NOT_HELD']);
  });

  it('refuses a body that is not the shape, naming it', async () => {
    const r = await say('member', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'x',
      surprise: 1,
    });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('waitOn?');
  });

  it('the room agent waits on the master, a bystander cannot move it, the master answers', async () => {
    const wait = await say('member', 'POST', inCase('/messages'), {
      as: 'room_agent',
      body: 'Is the preview deploy red?',
      waitOn: { role: 'master' },
      followUpAt: '2099-01-01T00:00:00Z',
    });
    expect(wait.body).toMatchObject({
      state: 'waiting',
      waitingOn: { role: 'master' },
      followUpAt: '2099-01-01T00:00:00.000Z',
      messages: 2,
    });
    // the opener may withdraw it by resolving (ISS-1587); moving its wait or its follow-up time stays the master's
    const blocked = await say('member', 'POST', inCase('/messages'), {
      as: 'room_agent',
      body: 'I move the follow-up time myself',
      followUpAt: '2099-02-01T00:00:00Z',
    });
    expect([blocked.status, code(blocked)]).toEqual([409, 'CASE_NOT_YOURS_TO_MOVE']);
    const note = await say('member', 'POST', inCase('/messages'), {
      as: 'room_agent',
      body: 'still here',
    });
    expect(note.body).toMatchObject({ state: 'waiting', messages: 3 });
    const answer = await say('member', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'Red since the last push; fixing.',
    });
    expect(answer.body).toMatchObject({ state: 'open', waitingOn: null, messages: 4 });
    expect(answer.body.log.map((m: Doc) => [m.seq, m.by.role, m.move])).toEqual([
      [1, 'room_agent', 'say'],
      [2, 'room_agent', 'wait'],
      [3, 'room_agent', 'say'],
      [4, 'master', 'say'],
    ]);
  });

  it('reads only the log past a number', async () => {
    const r = await say('viewer', 'GET', inCase('?after=3'));
    expect(r.body.log.map((m: Doc) => m.seq)).toEqual([4]);
  });
});

describe('escalating to the owner', () => {
  it('needs the owner on the case, then options and a recommendation', async () => {
    const wait = { as: 'master', body: 'Needs a decision', waitOn: { role: 'owner' } };
    const unseated = await say('member', 'POST', inCase('/messages'), wait);
    expect(code(unseated)).toBe('CASE_WAIT_TARGET_INVALID');
    const join = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'owner' },
    });
    expect(join.status).toBe(201);
    const again = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'owner' },
    });
    expect([again.status, code(again)]).toEqual([409, 'CASE_SEAT_TAKEN']);
    const bare = await say('member', 'POST', inCase('/messages'), wait);
    expect(code(bare)).toBe('CASE_ESCALATION_NEEDS_OPTIONS');
    const ok = await say('member', 'POST', inCase('/messages'), {
      ...wait,
      options: [{ label: 'Roll back', detail: 'safe, loses a day' }, { label: 'Fix forward' }],
      recommendation: 'Fix forward',
    });
    expect(ok.body).toMatchObject({ state: 'waiting', waitingOn: { role: 'owner' } });
    const waitingOnOwner = await say('viewer', 'GET', `${cases()}?waitingOn=owner`);
    expect(waitingOnOwner.body.cases.map((c: Doc) => c.id)).toEqual([caseId]);
  });

  it('a member, who holds no admin, cannot answer as the owner; the owner can', async () => {
    const no = await say('member', 'POST', inCase('/messages'), { as: 'owner', body: 'I say fix' });
    expect([no.status, code(no)]).toEqual([403, 'CASE_ROLE_NOT_HELD']);
    const yes = await say('owner', 'POST', inCase('/messages'), {
      as: 'owner',
      body: 'Fix forward.',
    });
    expect(yes.body).toMatchObject({ state: 'open', waitingOn: null });
    expect(yes.body.log.at(-1)).toMatchObject({ by: { role: 'owner' } });
  });
});

describe("another project's master", () => {
  it('is seated by a seat of the case, and names a project that exists and is not the case own', async () => {
    const own = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'peer_master', projectId: home },
    });
    expect(code(own)).toBe('CASE_PEER_PROJECT_INVALID');
    const ghost = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'peer_master', projectId: '00000000-0000-4000-8000-000000000000' },
    });
    expect(code(ghost)).toBe('CASE_PEER_PROJECT_INVALID');
    const r = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'peer_master', projectId: away },
    });
    expect(r.status).toBe(201);
  });

  it('reads the case and says as its own seat, with no grant on the case project', async () => {
    const read = await say('peer', 'GET', inCase());
    expect(read.status).toBe(200);
    const said = await say('peer', 'POST', inCase('/messages'), {
      as: 'peer_master',
      projectId: away,
      body: 'Our side is green.',
    });
    expect(said.body.log.at(-1)).toMatchObject({ by: { role: 'peer_master', projectId: away } });
    const asMaster = await say('peer', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'not mine',
    });
    expect(code(asMaster)).toBe('CASE_ROLE_NOT_HELD');
  });

  it('a caller on no seat reads the case as absent', async () => {
    const r = await say('outsider', 'GET', inCase());
    expect([r.status, code(r)]).toEqual([404, 'CASE_NOT_FOUND']);
    const w = await say('outsider', 'POST', inCase('/messages'), { as: 'master', body: 'hi' });
    expect(code(w)).toBe('CASE_NOT_FOUND');
  });
});

describe('resolving', () => {
  it('needs an outcome, then ends the case: it takes no say and no seat', async () => {
    const bare = await say('member', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'done',
      resolve: {},
    });
    expect(code(bare)).toBe('CASE_OUTCOME_REQUIRED');
    const r = await say('member', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'Fixed in dev.901.',
      resolve: { outcome: 'The preview answers again.' },
    });
    expect(r.body).toMatchObject({
      state: 'resolved',
      outcome: 'The preview answers again.',
      followUpAt: null,
    });
    const after = await say('member', 'POST', inCase('/messages'), {
      as: 'master',
      body: 'one more',
    });
    expect([after.status, code(after)]).toEqual([409, 'CASE_RESOLVED']);
    const join = await say('member', 'POST', inCase('/participants'), {
      as: 'master',
      seat: { role: 'asker' },
    });
    expect([join.status, code(join)]).toEqual([409, 'CASE_RESOLVED']);
    expect((await say('viewer', 'GET', `${cases()}?state=resolved`)).body.cases).toHaveLength(1);
  });
});

describe('withdrawing a nudge (ISS-1587)', () => {
  it('the seat that opened a case waiting on the master resolves it with its outcome', async () => {
    const opened = await say('member', 'POST', cases(), {
      title: "Keep the project's work moving",
      as: 'room_agent',
      message: 'Release 0.391.0 stands still.',
      seats: [{ role: 'master' }],
      waitOn: { role: 'master' },
    });
    expect(opened.body).toMatchObject({ state: 'waiting', waitingOn: { role: 'master' } });
    const withdrawn = await say('member', 'POST', `/api/cases/${opened.body.id}/messages`, {
      as: 'room_agent',
      body: 'Its release shipped.',
      resolve: { outcome: 'the work it nudged for shipped in 0.392.0' },
    });
    expect(withdrawn.body).toMatchObject({
      state: 'resolved',
      outcome: 'the work it nudged for shipped in 0.392.0',
    });
  });
});

// FB-1532: the owner chose (a) and the room agent recorded it in the log, but the case stayed on his seat and
// its master's resolve was refused CASE_NOT_YOURS_TO_MOVE, with no room session left to close it
describe('resolving a case whose log already holds the owner answer (FB-1532)', () => {
  it('the case master resolves it citing that entry; an entry before the wait, of another seat or absent is refused', async () => {
    const opened = await say('member', 'POST', cases(), {
      title: 'Ship 1.34.0 as (a) or (b)',
      as: 'master',
      message: 'Which layout ships in 1.34.0?',
      seats: [{ role: 'owner' }, { role: 'room_agent' }],
      waitOn: { role: 'owner' },
      options: [{ label: 'a' }, { label: 'b' }],
      recommendation: 'a',
    });
    expect(opened.body).toMatchObject({ state: 'waiting', waitingOn: { role: 'owner' } });
    const at = `/api/cases/${opened.body.id}/messages`;
    await say('member', 'POST', at, {
      as: 'room_agent',
      body: 'He chose (a) in BviD1n6F5DLmi4TRO.',
    });
    await say('member', 'POST', at, { as: 'master', body: '1.34.0 is live with (a).' });
    const resolve = (answeredIn?: number) =>
      say('member', 'POST', at, {
        as: 'master',
        body: 'Done as he chose.',
        resolve: { outcome: '1.34.0 shipped with layout (a), as the owner chose' },
        ...(answeredIn ? { answeredIn } : {}),
      });
    const bare = await resolve();
    expect([bare.status, code(bare)]).toEqual([409, 'CASE_NOT_YOURS_TO_MOVE']);
    expect(String(bare.body.detail)).toContain('answeredIn');
    for (const [seq, gap] of [
      [1, 'before his current wait began'],
      [3, 'written as the master'],
      [9, 'holds no entry 9'],
    ] as const) {
      const refused = await resolve(seq);
      expect([refused.status, code(refused)]).toEqual([409, 'CASE_NOT_YOURS_TO_MOVE']);
      expect(String(refused.body.detail)).toContain(gap);
    }
    const done = await resolve(2);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ state: 'resolved', waitingOn: null });
  });
});

describe('what the database refuses', () => {
  it('a waiting case with no seat to wait on, and a resolved case with no outcome', async () => {
    await refusedByDb(
      db.execute(sql`UPDATE cases SET state = 'waiting' WHERE id = ${caseId}::uuid`),
      /cases_waiting_chk|check constraint/i,
    );
    await refusedByDb(
      db.execute(sql`UPDATE cases SET outcome = NULL WHERE id = ${caseId}::uuid`),
      /cases_resolved_chk|check constraint/i,
    );
  });

  it('a second message with the same number', async () => {
    await refusedByDb(
      db.execute(sql`
        INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body)
        VALUES (${caseId}::uuid, 1, 'master', ${home}::uuid, 'say', 'twice')
      `),
      /case_messages_seq_uq|duplicate key/i,
    );
  });
});
