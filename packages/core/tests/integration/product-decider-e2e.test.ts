/**
 * A project names its product decider, and a product question is asked of them alone (REQ-136,
 * ISS-1978): the named person owes it in Needs you and the waits list, no other member does; none
 * named, or one who is no member, refuses by name; an open question already asked is re-routed by a
 * project admin; and where no chat reaches the decider the result says so and claims no delivery.
 */

// @direct-test-of packages/core/src/questions/product-decider.ts
// @direct-test-of packages/core/src/questions/route-to-decider.ts
// @direct-test-of packages/core/src/questions/ask.ts
// @direct-test-of packages/core/src/questions/owed.ts
// @direct-test-of packages/core/src/support/product-decider-delivery.ts
// @direct-test-of packages/core/src/support/ops-waiting.ts
// @direct-test-of packages/core/src/issues/standing-answer.ts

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
  settleOutbox,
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
  };
});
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
let outsider = '';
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
  outsider = (await createTestUser({ verified: true })).id;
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

/** The owner's own write of the project document: `productDecider` set to `userId`, or removed. */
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

const needsYouOf = async (who: 'owner' | 'decider' | 'colleague') =>
  JSON.stringify(ok(await say(who, 'GET', `/api/projects/${projectId}/needs-you/decisions`)));

const standingOf = async (): Promise<{ kind: string; who: string }> => {
  const res = ok(
    await say('owner', 'GET', `/api/projects/${projectId}/issues/standing?scope=all`),
  ) as { issues: Array<{ title: string; standing: { waitingOn: { kind: string; who: string } } }> };
  return res.issues.find((r) => r.title === 'planted')?.standing.waitingOn as {
    kind: string;
    who: string;
  };
};

const deciderName = async (): Promise<string> => {
  const [u] = await rows<{ display_name: string | null; email: string }>(
    sql`SELECT display_name, email FROM users WHERE id = ${decider}`,
  );
  return u?.display_name?.trim() || (u?.email.split('@')[0] as string);
};

describe('a product question is asked of the named decider alone (REQ-136 BC-1, BC-2, BC-6)', () => {
  it('asks a product question of the project owner or org owner where no decider is named (REQ-137 BC-6)', async () => {
    const res = await say('master', 'POST', '/api/questions', askBody({ product: true }));
    const asked = ok(res, 201) as Doc;
    const [row] = await rows<{ asked_of_user_id: string | null }>(
      sql`SELECT asked_of_user_id FROM agent_questions WHERE id = ${asked.id as string}`,
    );
    expect(row?.asked_of_user_id).toBeTruthy();
    expect(row?.asked_of_user_id).not.toBe(decider);
    ok(
      await say('master', 'POST', `/api/questions/${asked.id as string}/void`, {
        reason: 'planted',
      }),
    );
  });

  it('names the decider on this project alone and reads it back', async () => {
    ok(await nameDecider(projectId, decider));
    const here = ok(await say('owner', 'GET', `/api/projects/${projectId}/config`)) as {
      document: Doc;
    };
    expect(here.document.productDecider).toEqual({ userId: decider });
    const there = ok(await say('owner', 'GET', `/api/projects/${otherProjectId}/config`)) as {
      document: Doc;
    };
    expect(there.document.productDecider).toBeUndefined();
  });

  it('asks it of the decider: their Needs you holds it, no colleague’s and no owner’s does', async () => {
    ok(await nameDecider(projectId, decider));
    const asked = ok(
      await say('master', 'POST', '/api/questions', askBody({ product: true })),
      201,
    ) as Doc;
    await settleOutbox();
    const [row] = await rows<{ asked_of_user_id: string; blocker_kind: string }>(
      sql`SELECT asked_of_user_id, blocker_kind FROM agent_questions WHERE id = ${asked.id as string}`,
    );
    expect(row).toMatchObject({ asked_of_user_id: decider, blocker_kind: 'human' });
    expect(await needsYouOf('decider')).toContain(asked.id as string);
    expect(await needsYouOf('colleague')).not.toContain(asked.id as string);
    expect(await needsYouOf('owner')).not.toContain(asked.id as string);
    expect(await standingOf()).toMatchObject({ kind: 'person', who: await deciderName() });
    const { waitingOf } = await import('../../src/support/ops-waiting.js');
    const read = await waitingOf(projectId, [{ id: issueId, status: 'in_progress' }]);
    expect(read.get(issueId)).toMatchObject({
      who: await deciderName(),
      owes: 'answer a question',
    });
    // no chat is bound in this world: nothing is claimed delivered, and the cause and who can restore it are named
    expect(asked.delivery).toMatchObject({ reached: false });
    expect((asked.delivery as Doc).cause).toBeTruthy();
    expect((asked.delivery as Doc).restoredBy).toBeTruthy();
  });

  it('refuses a decider who holds no write on the project, by name', async () => {
    ok(await nameDecider(projectId, outsider));
    const res = await say(
      'master',
      'POST',
      '/api/questions',
      askBody({ product: true, prompt: 'Another product question?' }),
    );
    expect(JSON.stringify(res.json)).toContain('QUESTION_PRODUCT_DECIDER_NOT_MEMBER');
    ok(await nameDecider(projectId, decider));
  });

  it('a product question asked of master_or_peer is refused, not re-typed', async () => {
    const res = await say(
      'master',
      'POST',
      '/api/questions',
      askBody({ product: true, blockerKind: 'master_or_peer', prompt: 'Third product question?' }),
    );
    expect(JSON.stringify(res.json)).toContain('QUESTION_SHAPE_INVALID');
  });
});

describe('an open question already asked is re-routed to the decider (REQ-136 BC-10)', () => {
  async function plantOpen(): Promise<string> {
    const asked = ok(
      await say(
        'colleague',
        'POST',
        '/api/questions',
        askBody({ prompt: `Open question ${randomUUID()}?` }),
      ),
      201,
    ) as Doc;
    return asked.id as string;
  }

  it('the admin re-routes it: the decider owes it from then on, and the owner no longer does', async () => {
    const id = await plantOpen();
    expect(await needsYouOf('colleague')).toContain(id);
    expect(await standingOf()).toMatchObject({ kind: 'answer', who: 'An answer' });
    const routed = ok(await say('owner', 'POST', `/api/questions/${id}/product-decider`)) as Doc;
    expect(routed).toMatchObject({ id, askedOf: decider, previouslyAskedOf: null });
    expect(await needsYouOf('decider')).toContain(id);
    expect(await needsYouOf('colleague')).not.toContain(id);
    expect(await standingOf()).toMatchObject({ kind: 'person', who: await deciderName() });
  });

  it('is the project admin’s act: a colleague holding write is refused', async () => {
    const id = await plantOpen();
    const res = await say('colleague', 'POST', `/api/questions/${id}/product-decider`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const [row] = await rows<{ asked_of_user_id: string | null }>(
      sql`SELECT asked_of_user_id FROM agent_questions WHERE id = ${id}`,
    );
    expect(row?.asked_of_user_id).toBeNull();
  });

  it('refuses a question that is not open, by name', async () => {
    const id = await plantOpen();
    ok(await say('master', 'POST', `/api/questions/${id}/void`, { reason: 'no longer needed' }));
    const res = await say('owner', 'POST', `/api/questions/${id}/product-decider`);
    expect(JSON.stringify(res.json)).toContain('QUESTION_NOT_OPEN');
  });
});

describe('a product question reaches the decider by room, else DM, else a reported failure (REQ-136 BC-3, BC-4, BC-9)', () => {
  const chatId = 'chat-u-decider';

  beforeAll(async () => {
    ok(await nameDecider(projectId, decider));
    await rows(sql`INSERT INTO assistant_speaker_links
      (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${chat.namespace}, ${chatId}, 'tung', ${decider}, 'channel_email_match')`);
  });
  beforeEach(() => {
    Object.assign(chat, { on: true, readers: null, dm: { ok: true }, posts: [], opened: [] });
  });
  afterAll(() => {
    chat.on = false;
  });

  const ask = async (prompt: string) =>
    (
      ok(
        await say('master', 'POST', '/api/questions', askBody({ product: true, prompt })),
        201,
      ) as Doc
    ).delivery as Doc;

  it('puts it in the project thread where the decider reads that room, opening no DM', async () => {
    chat.readers = new Set([chatId]);
    const delivery = await ask('Room route: may exports carry drafts?');
    expect(delivery).toMatchObject({ reached: true, via: 'room' });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to.kind).toBe('thread');
    expect(chat.posts[0]?.text).toContain('Room route: may exports carry drafts?');
    expect(chat.opened).toEqual([]);
  });

  it('puts it in a DM where the room lists members and the decider is not one', async () => {
    chat.readers = new Set(['someone-else']);
    const delivery = await ask('DM route: may exports carry drafts?');
    expect(delivery).toMatchObject({ reached: true, via: 'dm' });
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0]?.to).toMatchObject({ kind: 'dm', rid: `dm-${chatId}` });
  });

  it('puts it in a DM where the room lists no members, never presuming they read it', async () => {
    chat.readers = null;
    expect(await ask('Unknown members: may exports carry drafts?')).toMatchObject({ via: 'dm' });
  });

  it('claims no delivery where no DM opens: the cause and who restores a route are named', async () => {
    chat.readers = new Set();
    chat.dm = { ok: false, reason: 'the chat server refused the direct room' };
    const delivery = await ask('No route: may exports carry drafts?');
    expect(delivery).toMatchObject({ reached: false });
    expect(delivery.cause).toContain('the chat server refused the direct room');
    expect(String(delivery.restoredBy)).toMatch(/project admin|\(project admin\)/);
    expect(chat.posts).toEqual([]);
  });

  it('claims no delivery where the decider has no chat account linked, posting nothing', async () => {
    await rows(sql`DELETE FROM assistant_speaker_links WHERE user_id = ${decider}`);
    const delivery = await ask('No link: may exports carry drafts?');
    expect(delivery).toMatchObject({ reached: false });
    expect(delivery.cause).toContain('no chat account linked');
    expect(chat.posts).toEqual([]);
    expect(chat.opened).toEqual([]);
  });
});

describe('a product question asks, offers options and is in its room’s language (ISS-2111 c17)', () => {
  async function setLanguage(language: string | null): Promise<void> {
    const held = ok(await say('owner', 'GET', `/api/projects/${projectId}/config`)) as {
      revision: number;
      document: Doc;
    };
    const { contentLanguage: _gone, ...rest } = held.document;
    ok(
      await say('owner', 'PUT', `/api/projects/${projectId}/config`, {
        baseRevision: held.revision,
        document: language ? { ...rest, contentLanguage: language } : rest,
      }),
    );
  }
  const refusedAs = async (body: Doc, code: string) => {
    const res = await say('master', 'POST', '/api/questions', askBody({ product: true, ...body }));
    expect(res.status, JSON.stringify(res.json)).toBe(422);
    expect(JSON.stringify(res.json)).toContain(code);
  };
  afterAll(() => setLanguage(null));

  it('refuses a statement put as a product question, by name', async () => {
    await refusedAs(
      { prompt: 'Criteria 1-3 met on the export, live now.' },
      'QUESTION_PRODUCT_NOT_A_QUESTION',
    );
  });

  it('refuses a product question with no options, by name', async () => {
    await refusedAs(
      { prompt: 'Which purge key should the export use?', options: [] },
      'QUESTION_OPTIONS_REQUIRED',
    );
  });

  it('refuses an English product question in a Vietnamese room, and asks the Vietnamese one', async () => {
    await setLanguage('vi');
    await refusedAs(
      { prompt: 'Should the export carry the draft rows?' },
      'QUESTION_LANGUAGE_NOT_ROOMS',
    );
    const asked = ok(
      await say(
        'master',
        'POST',
        '/api/questions',
        askBody({
          product: true,
          prompt: `${'B\u1ea3n xu\u1ea5t c\u00f3 k\u00e8m d\u00f2ng nh\u00e1p kh\u00f4ng?'} ${randomUUID()}`,
        }),
      ),
      201,
    ) as Doc;
    ok(
      await say('master', 'POST', `/api/questions/${asked.id as string}/void`, {
        reason: 'planted',
      }),
    );
  });
});
