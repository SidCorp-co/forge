// @direct-test-of packages/core/src/support/decision-venue.ts
// @direct-test-of packages/core/src/support/decider-reply.ts
// @direct-test-of packages/core/src/support/product-decider-delivery.ts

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

const _needsYouOf = async (who: 'owner' | 'decider' | 'colleague') =>
  JSON.stringify(ok(await say(who, 'GET', `/api/projects/${projectId}/needs-you/decisions`)));

const _standingOf = async (): Promise<{ kind: string; who: string }> => {
  const res = ok(
    await say('owner', 'GET', `/api/projects/${projectId}/issues/standing?scope=all`),
  ) as { issues: Array<{ title: string; standing: { waitingOn: { kind: string; who: string } } }> };
  return res.issues.find((r) => r.title === 'planted')?.standing.waitingOn as {
    kind: string;
    who: string;
  };
};

const _deciderName = async (): Promise<string> => {
  const [u] = await rows<{ display_name: string | null; email: string }>(
    sql`SELECT display_name, email FROM users WHERE id = ${decider}`,
  );
  return u?.display_name?.trim() || (u?.email.split('@')[0] as string);
};

describe('a product question goes where the project says (REQ-136, ISS-2112)', () => {
  const chatId = 'chat-u-decider-venue';
  const thread = { kind: 'thread', rid: 'rid-shared', tmid: 'tmid-crm' };

  async function setVenue(project: string, venue: Doc | null | 'raw', raw?: Doc): Promise<Reply> {
    const held = ok(await say('owner', 'GET', `/api/projects/${project}/config`)) as {
      revision: number;
      document: Doc;
    };
    const { decisionVenue: _gone, ...rest } = held.document;
    return say('owner', 'PUT', `/api/projects/${project}/config`, {
      baseRevision: held.revision,
      document:
        venue === 'raw'
          ? { ...rest, decisionVenue: raw }
          : venue
            ? { ...rest, decisionVenue: venue }
            : rest,
    });
  }

  beforeAll(async () => {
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
    ok(await setVenue(projectId, null));
  });

  const ask = async (prompt: string) =>
    ok(
      await say('master', 'POST', '/api/questions', askBody({ product: true, prompt })),
      201,
    ) as Doc;

  it('a project with no venue keeps its route and the ask says it used the default', async () => {
    ok(await setVenue(projectId, null));
    const asked = await ask('Default: may exports carry drafts?');
    expect(asked.delivery).toMatchObject({ reached: true, via: 'room', venue: 'default' });
    expect(String((asked.delivery as Doc).where)).toContain('names no decision venue');
  });

  it('a room thread is named: posted there, no DM opened, and the reply in it answers the question', async () => {
    ok(await setVenue(projectId, thread));
    const asked = await ask('Thread: may exports carry drafts?');
    expect(asked.delivery).toMatchObject({ reached: true, via: 'room', venue: 'named' });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'thread', thread: 'tmid-crm' });
    // ISS-2228: the post is the asker's own words and its options, with no heading of core's
    expect(chat.posts[0]?.text).toMatch(/^Thread: may exports carry drafts\?\n\n- Yes\n- No$/);
    expect(chat.opened).toEqual([]);
    const { takeDeciderReply } = await import('../../src/support/decider-reply.js');
    const reply = (userId: string, text: string, tmid = 'tmid-crm') =>
      ({
        id: randomUUID(),
        rid: 'rid-shared',
        tmid,
        text,
        userId,
        isSystem: false,
        isEdited: false,
        images: [],
      }) as never;
    expect(await takeDeciderReply(reply('chat-someone-else', 'Yes'))).toBe(false);
    expect(await takeDeciderReply(reply(chatId, 'Yes', 'tmid-elsewhere'))).toBe(false);
    const status = async () =>
      (
        await rows<{ status: string }>(
          sql`SELECT status FROM agent_questions WHERE id = ${asked.id as string}`,
        )
      )[0]?.status;
    expect(await status()).toBe('open');
    expect(await takeDeciderReply(reply(chatId, 'Yes'))).toBe(true);
    expect(await status()).toBe('answered');
    const [row] = await rows<{ answered_by: string | null }>(
      sql`SELECT steps->-1->>'answeredBy' AS answered_by FROM agent_questions WHERE id = ${asked.id as string}`,
    );
    expect(row?.answered_by).toBe(decider);
  });

  it('ISS-2112 incident: one post answering four open questions is not met with a refusal, and the receiver is shown all four', async () => {
    ok(await setVenue(projectId, thread));
    const asked: string[] = [];
    for (const topic of [
      'ISS-145 Mã',
      'Beta 317/280/320/518',
      'D-661..D-850',
      'ISS-118 hai lựa chọn',
    ]) {
      asked.push(((await ask(`Four: ${topic}?`)) as Doc).id as string);
    }
    const posted = chat.posts.length;
    const { takeDeciderReply } = await import('../../src/support/decider-reply.js');
    const { deciderOpenNote } = await import('../../src/support/decider-open-note.js');
    const post = {
      id: randomUUID(),
      rid: 'rid-shared',
      tmid: 'tmid-crm',
      userId: chatId,
      isSystem: false,
      isEdited: false,
      images: [],
      text: [
        'A. ISS-145: lấy Mã theo cột B, đúng như đề xuất.',
        'B. Beta 317, 280, 320 làm trước; 518 để sau.',
        'C. D-661..D-850: gộp thành một đợt, không tách.',
        'D. ISS-118: chọn phương án 2 cho cả hai lựa chọn.',
        'E. ISS-155 bước 1: chạy ngay hôm nay.',
      ].join('\n'),
    } as never;
    expect(await takeDeciderReply(post)).toBe(false);
    expect(chat.posts).toHaveLength(posted);
    const open = await rows<{ id: string }>(
      sql`SELECT id FROM agent_questions WHERE status = 'open' AND decider_thread_tmid = 'tmid-crm'`,
    );
    for (const id of asked) expect(open.map((r) => r.id)).toContain(id);
    const note = (await deciderOpenNote('rid-shared', 'tmid-crm')) as string;
    for (const id of asked) expect(note).toContain(id);
    expect(note).toContain('door: "answer"');
  });

  async function planted(seq: number): Promise<string> {
    const id = randomUUID();
    const { db } = await import('../../src/db/client.js');
    const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`
        INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
        SELECT ${id}, ${projectId}, ${seq}, 'planted park', 'in_progress', created_by_id
          FROM issues WHERE id = ${issueId}
      `),
    );
    return id;
  }
  /** The master takes its issue back from the park: leaving it withdraws the question the park asked. */
  const leave = async (id: string) =>
    ok(
      await say('master', 'POST', `/api/issues/${id}/transition`, {
        toStatus: 'in_progress',
        reason: 'the planted park is over',
      }),
    );
  const park = async (id: string, reason: string) =>
    ok(
      await say('master', 'POST', `/api/issues/${id}/transition`, {
        toStatus: 'needs_info',
        reason,
        waitingKind: 'needs_decision',
        needs: 'the product decider rules on it',
      }),
    ) as { parkQuestion?: Doc };

  it('ISS-2112 criteria 5 and 7: a park for a product decision is put once to the decider in the named thread, and the reply answers it', async () => {
    ok(await setVenue(projectId, thread));
    ok(await nameDecider(projectId, decider));
    // the questions the earlier cases left open in this thread would make a reply in it ambiguous
    const left = await rows<{ id: string }>(
      sql`SELECT id FROM agent_questions WHERE project_id = ${projectId} AND status = 'open'`,
    );
    for (const q of left) {
      ok(await say('master', 'POST', `/api/questions/${q.id}/void`, { reason: 'a clean slate' }));
    }
    const id = await planted(11981);
    const moved = await park(id, 'Park: may the CRM carry drafts?');
    expect(moved.parkQuestion).toMatchObject({
      owedBy: 'human',
      deliverTo: decider,
      delivery: { reached: true, via: 'room', venue: 'named' },
    });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'thread', thread: 'tmid-crm' });
    expect(chat.posts[0]?.text).toContain('Park: may the CRM carry drafts?');
    expect(chat.opened).toEqual([]);
    const questionId = (moved.parkQuestion as Doc).id as string;
    const [held] = await rows<{ tmid: string | null }>(
      sql`SELECT decider_thread_tmid AS tmid FROM agent_questions WHERE id = ${questionId}`,
    );
    expect(held?.tmid).toBe('tmid-crm');
    const { takeDeciderReply } = await import('../../src/support/decider-reply.js');
    const reply = {
      id: randomUUID(),
      rid: 'rid-shared',
      tmid: 'tmid-crm',
      text: 'Yes, carry them',
      userId: chatId,
      isSystem: false,
      isEdited: false,
      images: [],
    } as never;
    expect(await takeDeciderReply(reply)).toBe(true);
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM agent_questions WHERE id = ${questionId}`,
    );
    expect(row?.status).toBe('answered');
  });

  it('a park for a product decision with no route to the decider says why and keeps the move', async () => {
    ok(await setVenue(projectId, { kind: 'thread', rid: 'rid-not-held', tmid: 'tmid-x' }));
    const id = await planted(11982);
    const moved = await park(id, 'Park with a venue nobody holds');
    expect(moved.parkQuestion).toMatchObject({
      delivery: { reached: false, cause: expect.stringContaining('rid-not-held') },
    });
    expect(chat.posts).toEqual([]);
    expect(chat.opened).toEqual([]);
    expect(ok(await say('owner', 'GET', `/api/issues/${id}`)).status).toBe('needs_info');
    await leave(id);
  });

  it('a park no decider owes is put to nobody', async () => {
    ok(await setVenue(projectId, thread));
    ok(await nameDecider(projectId, null));
    const id = await planted(11983);
    const moved = await park(id, 'Park owed to the owner');
    expect(moved.parkQuestion).not.toHaveProperty('deliverTo');
    expect(moved.parkQuestion).not.toHaveProperty('delivery');
    expect(chat.posts).toEqual([]);
    await leave(id);
    ok(await nameDecider(projectId, decider));
  });

  it('a direct message is named: the room is not tried though the decider reads it', async () => {
    ok(await setVenue(projectId, { kind: 'dm' }));
    const asked = await ask('Explicit DM: may exports carry drafts?');
    expect(asked.delivery).toMatchObject({ reached: true, via: 'dm', venue: 'named' });
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'dm' });
  });

  it('a thread of a room the project does not hold is refused by name and falls back to nothing', async () => {
    ok(await setVenue(projectId, { kind: 'thread', rid: 'rid-not-ours', tmid: 'tmid-crm' }));
    const delivery = (await ask('Unbound: may exports carry drafts?')).delivery as Doc;
    expect(delivery).toMatchObject({ reached: false });
    expect(delivery.cause).toContain('decisionVenue');
    expect(delivery.cause).toContain('rid-not-ours');
    expect(chat.posts).toEqual([]);
    expect(chat.opened).toEqual([]);
  });

  it('a malformed venue is refused by name, and nothing is written', async () => {
    for (const bad of [
      { kind: 'thread', rid: 'rid-shared' },
      { kind: 'thread', tmid: 'tmid-crm' },
      { kind: 'thread', rid: 'has space', tmid: 'tmid-crm' },
      { kind: 'dm', rid: 'rid-shared' },
      { kind: 'room' },
    ]) {
      const res = await setVenue(projectId, 'raw', bad);
      expect(res.status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(res.json), JSON.stringify(bad)).toContain('decisionVenue');
    }
    const here = ok(await say('owner', 'GET', `/api/projects/${projectId}/config`)) as {
      document: Doc;
    };
    expect(here.document.decisionVenue).toEqual({
      kind: 'thread',
      rid: 'rid-not-ours',
      tmid: 'tmid-crm',
    });
  });

  it('is set per project: another project reads none, and its own choice reads from nobody else', async () => {
    ok(await setVenue(projectId, thread));
    ok(await setVenue(otherProjectId, { kind: 'dm' }));
    const read = async (p: string) =>
      (ok(await say('owner', 'GET', `/api/projects/${p}/config`)) as { document: Doc }).document
        .decisionVenue;
    expect(await read(projectId)).toEqual(thread);
    expect(await read(otherProjectId)).toEqual({ kind: 'dm' });
    ok(await setVenue(otherProjectId, null));
    expect(await read(otherProjectId)).toBeUndefined();
    expect(await read(projectId)).toEqual(thread);
  });
});

describe('REQ-136 ISS-2112 criterion 7: a decision owed to the project decider never reaches the owner thread', () => {
  const surfaced = async () => {
    const { surfaceOwnerWaits } = await import('../../src/support/owner-wait-surface.js');
    chat.handed = [];
    await surfaceOwnerWaits(new Date(Date.now() + 3 * 3_600_000));
    return chat.handed.map((h) => h.note);
  };

  beforeAll(async () => {
    chat.on = true;
    const open = await rows<{ id: string }>(
      sql`SELECT id FROM agent_questions WHERE project_id = ${projectId} AND status = 'open'`,
    );
    for (const q of open) {
      ok(await say('master', 'POST', `/api/questions/${q.id}/void`, { reason: 'a clean slate' }));
    }
  });
  afterAll(() => {
    chat.on = false;
  });

  it('a question asked of the decider, who is not the owner, is not handed to the owner thread; the same wait owed to the owner is', async () => {
    ok(await nameDecider(projectId, decider));
    const prompt = 'Sid-growth shape: may the CRM carry drafts, yes or no?';
    ok(await say('master', 'POST', '/api/questions', askBody({ product: true, prompt })), 201);
    expect((await surfaced()).join('\n')).not.toContain(prompt);

    ok(await nameDecider(projectId, null));
    const owned = 'Owner-owed control: may the CRM export drafts, yes or no?';
    ok(
      await say('master', 'POST', '/api/questions', askBody({ product: true, prompt: owned })),
      201,
    );
    expect((await surfaced()).join('\n')).toContain(owned);
  });
});
