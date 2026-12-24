// ISS-1977 criterion 3: (a) a master post naming a question thread core does not know is refused
// SUPPORT_THREAD_UNKNOWN naming the way on, and the call that refusal advises answers the question;
// (b) an open product question delivered by direct message is put once to the venue its project names later.
// @direct-test-of packages/core/src/support/venue-redelivery.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/rules.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeWorld,
  type Doc,
  type EcosystemWorld,
  formEcosystem,
  ok,
  openWorld,
  type Reply,
  requester,
  writeInterfaces,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const chat = vi.hoisted(() => ({
  on: false,
  namespace: 'chat.test',
  readers: null as Set<string> | null,
  dm: { ok: true } as { ok: true } | { ok: false; reason: string },
  posts: [] as { to: { kind: string; rid?: string }; text: string }[],
  opened: [] as string[],
  handed: [] as { projectId: string; note: string }[],
}));
const room = { id: 'room-1', rid: 'rid-shared' };

vi.mock('../../src/support/rooms.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/rooms.js')>()),
  heldRoomsOfProject: async (projectId: string) =>
    chat.on
      ? [room]
      : (await orig<typeof import('../../src/support/rooms.js')>()).heldRoomsOfProject(projectId),
}));
vi.mock('../../src/support/technical-channel.js', async (orig) => {
  const real = await orig<typeof import('../../src/support/technical-channel.js')>();
  return {
    ...real,
    sharedThreadOf: async (projectId: string, path: string) =>
      chat.on
        ? { ok: true, value: { kind: 'thread', room, thread: 'thread-1' } }
        : real.sharedThreadOf(projectId, path),
    technicalChannelOf: async (projectId: string, path: string) =>
      chat.on ? { ok: true, value: { kind: 'thread' } } : real.technicalChannelOf(projectId, path),
    postTo: async (r: unknown, to: { kind: string; rid?: string }, text: string) => {
      if (!chat.on) return real.postTo(r as never, to as never, text);
      chat.posts.push({ to, text });
      return { ok: true, value: {} };
    },
  };
});
vi.mock('../../src/support/thread.js', async (orig) => {
  const real = await orig<typeof import('../../src/support/thread.js')>();
  return {
    ...real,
    roomAuth: async (r: never) =>
      chat.on ? { auth: {}, namespace: chat.namespace } : real.roomAuth(r),
    threadConversationOf: async (...a: never[]) =>
      chat.on ? { id: 'conv-1' } : (real.threadConversationOf as (...x: never[]) => unknown)(...a),
  };
});
vi.mock('../../src/support/case-events.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/case-events.js')>()),
  recordCaseEvent: async (e: { projectId: string; input: { note: string } }) => {
    chat.handed.push({ projectId: e.projectId, note: e.input.note });
    return { id: randomUUID() };
  },
}));
vi.mock('../../src/support/dispatch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/dispatch.js')>()),
  deliverWaiting: async () => undefined,
}));
vi.mock('../../src/lib/web-base-url.js', () => ({ webBaseUrl: () => 'https://forge.test' }));
vi.mock('../../src/support/wait-reminder-reach.js', async (orig) => {
  const real = await orig<typeof import('../../src/support/wait-reminder-reach.js')>();
  return {
    ...real,
    roomReaders: async (r: never) => (chat.on ? chat.readers : real.roomReaders(r)),
  };
});
vi.mock('../../src/integrations/rocketchat/index.js', async (orig) => {
  const real = await orig<typeof import('../../src/integrations/rocketchat/index.js')>();
  return {
    ...real,
    directRoomFor: async (auth: never, id: string | null) => {
      if (!chat.on) return real.directRoomFor(auth, id);
      chat.opened.push(id as string);
      return chat.dm.ok ? { ok: true, rid: `dm-${id}` } : chat.dm;
    },
  };
});

vi.mock('../../src/support/master-post-root.js', () => ({
  rootOf: async () => ({ kind: 'unknown' }),
}));
vi.mock('../../src/support/thread-conversation.js', () => ({
  threadConversation: async () => null,
}));
vi.mock('../../src/support/question-task.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/question-task.js')>()),
  roomHandedQuestion: async () => null,
}));

let w: EcosystemWorld;
let projectId: string;
let otherProjectId: string;
let issueId = '';
let decider = '';
let colleague = '';
let _outsider = '';
let say: (
  who: 'owner' | 'master' | 'decider' | 'colleague',
  method: string,
  path: string,
  body?: Doc,
) => Promise<Reply>;

beforeAll(async () => {
  w = await openWorld();
  await formEcosystem(w);
  await writeInterfaces(w);
  projectId = w.project.forge;
  otherProjectId = w.project.internal;
  const { mintPat } = await import('../../src/credentials/pat.js');
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agent, 'member');
  const { userToken } = await import('../helpers/api.js');
  await seedProjectDocument(projectId, agent, { environments: {} });
  issueId = randomUUID();
  const { db } = await import('../../src/db/client.js');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`
      INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
      VALUES (${issueId}, ${projectId}, 11980, 'planted', 'in_progress', ${agent})
    `),
  );
  await seedProjectDocument(otherProjectId, agent, { environments: {} });
  decider = (await createTestUser({ verified: true })).id;
  colleague = (await createTestUser({ verified: true })).id;
  _outsider = (await createTestUser({ verified: true })).id;
  await addProjectMember(projectId, decider, 'member');
  await addProjectMember(projectId, colleague, 'member');
  say = requester(w.app, {
    decider: await userToken(decider),
    colleague: await userToken(colleague),
    owner: w.token.platform,
    master: (
      await mintPat({ permissions: ['*'], userId: agent, name: 'master', projectIds: [projectId] })
    ).plaintext,
  });
}, 180_000);

afterAll(async () => {
  await closeWorld();
});

async function nameDecider(project: string, userId: string | null): Promise<Reply> {
  const held = ok(await say('owner', 'GET', `/api/projects/${project}/config`)) as {
    revision: number;
    document: Doc;
  };
  const { productDecider: _gone, ...rest } = held.document;
  return say('owner', 'PUT', `/api/projects/${project}/config`, {
    baseRevision: held.revision,
    document: userId ? { ...rest, productDecider: { userId } } : rest,
  });
}

const askBody = (extra: Doc = {}): Doc => ({
  projectId,
  issueId,
  prompt: `Should the export carry the draft rows? ${randomUUID()}`,
  options: [
    {
      id: 'yes',
      label: 'Yes',
      authority: 'writer',
      bindsTo: 'this_call',
      executedBy: 'agent',
      fingerprint: 'x',
    },
    { id: 'no', label: 'No', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
  ],
  recommendedOptionId: 'no',
  ...extra,
});

describe('a master post to an unknown question thread names the way on (ISS-1977 c3)', () => {
  it('the refusal names the answer door and the question id, and the call it advises answers the question', async () => {
    ok(await nameDecider(projectId, decider));
    const asked = ok(
      await say('master', 'POST', '/api/questions', askBody({ product: true })),
      201,
    ) as Doc;
    const qid = asked.id as string;
    const thread = `question-${qid}-1`;
    const { roomOfThread } = await import('../../src/support/master-post.js');
    const rooms = [
      { room: { id: 'room-x', rid: 'rid-x', connectionId: 'c1' }, team: true },
    ] as never;
    const refused = await roomOfThread(rooms, undefined, thread);
    expect(refused.ok).toBe(false);
    const detail = refused.ok ? '' : (refused.refusals[0]?.detail ?? '');
    expect(refused.ok ? '' : refused.refusals[0]?.code).toBe('SUPPORT_THREAD_UNKNOWN');
    expect(detail).toContain(`POST /api/questions/${qid}/answer`);
    expect(detail).toContain('Nothing was posted.');
    // follow the advice as written: the route the refusal names, the body its shape names
    const route = /POST (\/api\/questions\/[0-9a-f-]{36}\/answer)/.exec(detail)?.[1] as string;
    const step = (asked as { steps?: { round?: number }[] }).steps?.at(-1);
    const answered = await say('master', 'POST', route, {
      round: step?.round ?? 1,
      optionId: 'no',
      note: 'advised by the refusal',
    });
    expect(answered.status, JSON.stringify(answered.json)).toBe(200);
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM agent_questions WHERE id = ${qid}`,
    );
    expect(row?.status).toBe('answered');
  });
});

describe('an open question delivered elsewhere is put once to the venue set later (ISS-1977 c3)', () => {
  const chatId = 'chat-u-decider-redeliver';
  const thread = { kind: 'thread', rid: 'rid-shared', tmid: 'tmid-late' };

  async function setVenue(venue: Doc | null): Promise<void> {
    const held = ok(await say('owner', 'GET', `/api/projects/${projectId}/config`)) as {
      revision: number;
      document: Doc;
    };
    const { decisionVenue: _gone, ...rest } = held.document;
    ok(
      await say('owner', 'PUT', `/api/projects/${projectId}/config`, {
        baseRevision: held.revision,
        document: venue ? { ...rest, decisionVenue: venue } : rest,
      }),
    );
  }
  const sweep = async () =>
    (await import('../../src/support/venue-redelivery.js')).redeliverToNamedVenues();
  const where = async (id: string) =>
    (
      await rows<{ dm: string | null; tmid: string | null; status: string }>(
        sql`SELECT decider_dm_rid AS dm, decider_thread_tmid AS tmid, status FROM agent_questions WHERE id = ${id}`,
      )
    )[0];
  const put = async (prompt: string) =>
    (
      ok(
        await say('master', 'POST', '/api/questions', askBody({ product: true, prompt })),
        201,
      ) as Doc
    ).id as string;

  beforeAll(async () => {
    chat.on = true;
    const open = await rows<{ id: string }>(
      sql`SELECT id FROM agent_questions WHERE project_id = ${projectId} AND status = 'open'`,
    );
    for (const q of open)
      ok(await say('master', 'POST', `/api/questions/${q.id}/void`, { reason: 'clean' }));
    ok(await nameDecider(projectId, decider));
    await rows(sql`DELETE FROM assistant_speaker_links WHERE user_id = ${decider}`);
    await rows(sql`INSERT INTO assistant_speaker_links
      (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${chat.namespace}, ${chatId}, 'tung', ${decider}, 'channel_email_match')`);
  });
  beforeEach(() => {
    Object.assign(chat, {
      on: true,
      readers: new Set([chatId]),
      dm: { ok: true },
      posts: [],
      opened: [],
    });
  });
  afterAll(async () => {
    chat.on = false;
    await setVenue(null);
  });

  it('red on dev before the job: the venue set after a DM put moves nothing; green with it, once', async () => {
    await setVenue({ kind: 'dm' });
    const answered = await put('Answered before the venue: drafts in the export?');
    const q = await put('Redeliver: drafts in the export?');
    expect(await where(q)).toMatchObject({ dm: `dm-${chatId}`, tmid: null });
    ok(
      await say('master', 'POST', `/api/questions/${answered}/answer`, {
        round: 1,
        optionId: 'yes',
        note: 'clean',
      }),
    );
    chat.posts = [];
    await setVenue(thread);
    // nothing has put it there yet: this is what dev did
    expect(await where(q)).toMatchObject({ dm: `dm-${chatId}`, tmid: null });
    expect(chat.posts).toEqual([]);

    const first = await sweep();
    expect(first).toMatchObject({ put: 1, failed: 0 });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'thread', thread: 'tmid-late' });
    expect(await where(q)).toMatchObject({ dm: null, tmid: 'tmid-late' });
    expect(await where(answered)).toMatchObject({ status: 'answered' });

    const again = await sweep();
    expect(again.put).toBe(0);
    expect(chat.posts).toHaveLength(1);
    const [rec] = await rows<{ reached: boolean; attempts: number }>(
      sql`SELECT reached, attempts FROM question_venue_redeliveries WHERE question_id = ${q}`,
    );
    expect(rec).toMatchObject({ reached: true, attempts: 1 });
  });

  it('a venue changed back puts it once more, and a venue no room holds is recorded, not retried at once', async () => {
    await setVenue({ kind: 'dm' });
    expect((await sweep()).put).toBe(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'dm' });
    expect((await sweep()).put).toBe(0);

    await setVenue({ kind: 'thread', rid: 'rid-not-ours', tmid: 'tmid-x' });
    const failed = await sweep();
    expect(failed).toMatchObject({ put: 0, failed: 1 });
    const [rec] = await rows<{ reached: boolean; outcome: { cause: string } }>(
      sql`SELECT reached, outcome FROM question_venue_redeliveries WHERE venue_key = 'thread:rid-not-ours:tmid-x'`,
    );
    expect(rec?.reached).toBe(false);
    expect(rec?.outcome.cause).toContain('rid-not-ours');
    expect((await sweep()).failed).toBe(0);
  });
  it('a decision park that was written and never delivered is put once to the named thread (ISS-2112 c5/c7)', async () => {
    await setVenue(thread);
    // the shape a park mints: open, human, asked of the decider, holding no delivery
    const q = await put('Parked for a decision: ship the export?');
    await rows(sql`DELETE FROM question_venue_redeliveries WHERE question_id = ${q}`);
    await rows(sql`UPDATE agent_questions SET decider_dm_rid = NULL, decider_thread_rid = NULL,
      decider_thread_tmid = NULL, created_at = now() - interval '10 minutes' WHERE id = ${q}`);
    chat.posts = [];
    expect(await where(q)).toMatchObject({ dm: null, tmid: null });

    expect(await sweep()).toMatchObject({ put: 1, failed: 0 });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'thread', thread: 'tmid-late' });
    expect(chat.opened).toEqual([]);
    expect(await where(q)).toMatchObject({ dm: null, tmid: 'tmid-late' });
    expect((await sweep()).put).toBe(0);
    expect(chat.posts).toHaveLength(1);
  });

  it('a question younger than two minutes is left to the door that asked it', async () => {
    await setVenue(thread);
    const q = await put('Just asked: ship the export?');
    await rows(sql`DELETE FROM question_venue_redeliveries WHERE question_id = ${q}`);
    await rows(sql`UPDATE agent_questions SET decider_dm_rid = NULL, decider_thread_rid = NULL,
      decider_thread_tmid = NULL WHERE id = ${q}`);
    chat.posts = [];
    await sweep();
    expect(chat.posts).toEqual([]);
  });
});
