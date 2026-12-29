// ISS-2321 c16-c17 (FB-1747): one tap approves, and an approved value reaches where it is used through
// the using project's master, never through the person who approved it.
// @direct-test-of packages/core/src/project-config/variables-proposals.ts
// @direct-test-of packages/core/src/project-config/variables-place.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
  process.env.CORS_ORIGINS ??= 'http://localhost:3000';
});

import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import {
  conversationMessages,
  conversationParticipants,
  conversations,
} from '../../src/db/schema-conversations.js';
import { feedback } from '../../src/db/schema-feedback.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

const PLANTED = 'planted-placed-credential-4Hx9';

const w = {
  projectId: '',
  otherProjectId: '',
  otherSlug: '',
  ownerId: '',
  owner: '',
  adminId: '',
  admin: '',
  master: '',
  masterId: '',
};

const codeOf = (body: unknown): string | undefined => {
  const b = body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};

const base = () => `/api/projects/${w.projectId}/variables`;

async function roomMessage(projectId: string, authorId: string, externalId: string) {
  const [room] = await db
    .insert(conversations)
    .values({ adapter: 'rocketchat', externalId: `room-${randomUUID()}`, shape: 'group' })
    .returning();
  if (!room) throw new Error('no room');
  await db
    .insert(conversationParticipants)
    .values({ conversationId: room.id, kind: 'handle', userId: w.masterId, projectId });
  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId: room.id,
      seq: 1,
      role: 'user',
      authorUserId: authorId,
      content: 'make me a mailbox and send me its password',
      externalId,
    })
    .returning();
  if (!message) throw new Error('no message');
  return message.id;
}

async function orgOf(projectId: string): Promise<string> {
  const rows = await db.execute<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${projectId}`,
  );
  const row = [...rows][0];
  if (!row) throw new Error('no project');
  return row.org_id;
}

const propose = (body: Record<string, unknown>) =>
  api(w.master, 'POST', `${base()}/proposals`, {
    act: 'set',
    key: 'SMTP_PASSWORD',
    environment: null,
    type: 'secret',
    value: PLANTED,
    reason: 'the owner asked for a new mailbox and its password',
    ...body,
  });

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.adminId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  const other = await createTestProject(w.ownerId, { orgId: await orgOf(w.projectId) });
  w.otherProjectId = other.id;
  w.otherSlug = other.slug;
  await addProjectMember(w.projectId, w.ownerId, 'admin');
  await addProjectMember(w.projectId, w.adminId, 'admin');
  w.owner = await userToken(w.ownerId);
  w.admin = await userToken(w.adminId);
  const box = await createTestDevice(w.ownerId);
  await bindTestRunner(w.projectId, box);
  const agent = await createTestUser({ kind: 'agent' });
  w.masterId = agent.id;
  await addProjectMember(w.projectId, agent.id, 'member');
  await ensureMasterSession({ deviceId: box, projectId: w.projectId, name: 'forge-master' });
  w.master = (
    await mintPat({
      userId: agent.id,
      name: workspaceTokenNameFor(box, w.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [w.projectId],
      deviceId: box,
    })
  ).plaintext;
});

const decide = (id: string, token = w.owner) =>
  api(token, 'POST', `${base()}/proposals/${id}/decision`, { decision: 'approve' });

async function proposePlaced(place: Record<string, unknown>, externalId: string) {
  await roomMessage(w.projectId, w.ownerId, externalId);
  const res = await propose({ asked: { kind: 'message', id: externalId }, place });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; approveUrl: string | null; place: unknown };
}

describe('approving is one tap (c16)', () => {
  it('approves with no reason, recording who and when', async () => {
    const proposed = await proposePlaced({ where: 'the mailer sender settings' }, 'rc-one-tap');
    const before = Date.now();
    const res = await decide(proposed.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as { decidedBy: string; decidedAt: string; decisionReason: null };
    expect(body).toMatchObject({ status: 'approved', decidedBy: w.ownerId, decisionReason: null });
    expect(Date.parse(body.decidedAt)).toBeGreaterThanOrEqual(before - 1000);
  });

  it('answers the proposal with the link a person approves it on', async () => {
    const proposed = await proposePlaced({ where: 'the mailer sender settings' }, 'rc-link');
    expect(proposed.approveUrl).toMatch(
      new RegExp(`/projects/test-[0-9a-f]{8}/settings\\?tab=variables#proposal-${proposed.id}$`),
    );
  });
});

describe('an approved value reaches where it is used through Forge (c17)', () => {
  it('copies it to the using project, hands its master the place act, and shows the approver no value', async () => {
    const proposed = await proposePlaced(
      { project: w.otherSlug, where: 'the mailer sender settings' },
      'rc-place',
    );
    expect(proposed.place).toMatchObject({ projectId: w.otherProjectId, handedAs: null });
    const res = await decide(proposed.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('revealed');
    expect(res.body).not.toHaveProperty('placeRefused');
    const handedAs = (res.body as { place: { handedAs: string } }).place.handedAs;
    expect(handedAs).toMatch(/^FB-\d+$/);

    const target = await api(w.owner, 'GET', `/api/projects/${w.otherProjectId}/variables`);
    const held = (target.body as { variables: { key: string; type: string; sensitive: boolean }[] })
      .variables;
    expect(held.find((v) => v.key === 'SMTP_PASSWORD')).toMatchObject({ type: 'secret' });

    const [act] = await db
      .select()
      .from(feedback)
      .where(
        and(
          eq(feedback.projectId, w.otherProjectId),
          eq(feedback.signalKey, `variable-place:${proposed.id}`),
        ),
      );
    expect(act?.title).toBe('Place SMTP_PASSWORD into the mailer sender settings');
    expect(act?.body).toContain('No person copies it');
    for (const said of [
      JSON.stringify(res.body),
      JSON.stringify(act),
      JSON.stringify((await api(w.owner, 'GET', `${base()}/events`)).body),
      JSON.stringify(target.body),
    ]) {
      expect(said).not.toContain(PLANTED);
    }
  });

  it('refuses an approver with no grant on the using project, writing nothing', async () => {
    const proposed = await proposePlaced(
      { project: w.otherSlug, where: 'the mailer sender settings' },
      'rc-no-grant',
    );
    const res = await decide(proposed.id, w.admin);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    const listed = (await api(w.owner, 'GET', `${base()}/proposals`)).body as {
      proposals: { id: string; status: string }[];
    };
    expect(listed.proposals.find((p) => p.id === proposed.id)?.status).toBe('proposed');
    const handed = await db.select().from(feedback).where(eq(feedback.projectId, w.otherProjectId));
    expect(handed).toHaveLength(0);
  });

  it('refuses a place naming no project of the organization, by name', async () => {
    await roomMessage(w.projectId, w.ownerId, 'rc-nowhere');
    const res = await propose({
      asked: { kind: 'message', id: 'rc-nowhere' },
      place: { project: 'no-such-project', where: 'anywhere' },
    });
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe('VARIABLE_PLACE_PROJECT_UNKNOWN');
  });

  it('places it on this project when the place names no project, and hands its own master the act', async () => {
    const proposed = await proposePlaced({ where: 'the app settings' }, 'rc-here');
    const res = await decide(proposed.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('revealed');
    expect((res.body as { place: { handedAs: string } }).place.handedAs).toMatch(/^FB-\d+$/);
  });
});
