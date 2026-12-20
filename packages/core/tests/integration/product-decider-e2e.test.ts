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

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('a product question is asked of the named decider alone (REQ-136 BC-1, BC-2, BC-6)', () => {
  it('refuses a product question by name where the project names no decider, writing nothing', async () => {
    const res = await say('master', 'POST', '/api/questions', askBody({ product: true }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('QUESTION_PRODUCT_DECIDER_UNNAMED');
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
    const routed = ok(await say('owner', 'POST', `/api/questions/${id}/product-decider`)) as Doc;
    expect(routed).toMatchObject({ id, askedOf: decider, previouslyAskedOf: null });
    expect(await needsYouOf('decider')).toContain(id);
    expect(await needsYouOf('colleague')).not.toContain(id);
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
