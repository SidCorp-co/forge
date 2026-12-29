// ISS-2321 c9-c11: a plain proposal stands on a person's ask and needs no decision reason. A sensitive
// value is never proposed since ISS-2359 (owner ruling 80312341): the master writes it directly, and
// the asker reads it through the reveal door, audited with who and from where.
// @direct-test-of packages/core/src/project-config/variables-proposals.ts
// @direct-test-of packages/core/src/project-config/variables-issue.ts
// @direct-test-of packages/core/src/project-config/variables-routes.ts
// @direct-test-of packages/core/src/conversations/asking-message.ts
// @direct-test-of packages/core/src/cases/read.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { randomUUID } from 'node:crypto';
import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { caseMessages, cases } from '../../src/db/schema-cases.js';
import {
  conversationMessages,
  conversationParticipants,
  conversations,
} from '../../src/db/schema-conversations.js';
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

const PLANTED = 'planted-asked-mailbox-address-7Qm2';
const SECRET = 'planted-asked-credential-7Qm2';

const w = {
  projectId: '',
  otherProjectId: '',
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

async function caseAskedBy(authorId: string) {
  const [row] = await db
    .insert(cases)
    .values({ projectId: w.projectId, title: 'a mailbox password', openedByRole: 'asker' })
    .returning();
  if (!row) throw new Error('no case');
  await db.insert(caseMessages).values({
    caseId: row.id,
    seq: 1,
    authorRole: 'asker',
    authorProjectId: w.projectId,
    authorUserId: authorId,
    move: 'say',
    body: 'I need the mailbox password',
  });
  return row.id;
}

const propose = (body: Record<string, unknown>) =>
  api(w.master, 'POST', `${base()}/proposals`, {
    act: 'set',
    key: 'SMTP_FROM',
    environment: null,
    type: 'plain',
    value: PLANTED,
    reason: 'the owner asked for a new mailbox to send from',
    ...body,
  });

beforeEach(async () => {
  await truncateAll();
  w.ownerId = (await createTestUser({ verified: true })).id;
  w.adminId = (await createTestUser({ verified: true })).id;
  w.projectId = (await createTestProject(w.ownerId)).id;
  w.otherProjectId = (await createTestProject(w.ownerId)).id;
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

describe('a proposal stands on the ask a person made, with no issue (c11, FB-1697)', () => {
  it('takes a room message as its anchor, by the chat id, and records who asked', async () => {
    const messageId = await roomMessage(w.projectId, w.ownerId, 'rc-msg-1');
    const res = await propose({ asked: { kind: 'message', id: 'rc-msg-1' } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      issueId: null,
      asked: { kind: 'message', id: messageId, by: w.ownerId },
    });
    expect(JSON.stringify(res.body)).not.toContain(PLANTED);
  });

  it('takes a case as its anchor, the asker its first person', async () => {
    const caseId = await caseAskedBy(w.ownerId);
    const res = await propose({ asked: { kind: 'case', id: caseId } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ issueId: null, asked: { kind: 'case', by: w.ownerId } });
  });

  it('refuses a proposal naming neither an issue nor an ask, by name, holding nothing', async () => {
    const res = await propose({});
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe('VARIABLE_PROPOSAL_UNANCHORED');
    const listed = await api(w.owner, 'GET', `${base()}/proposals`);
    expect((listed.body as { proposals: unknown[] }).proposals).toHaveLength(0);
  });

  it("refuses an ask this project does not hold: an unknown id, another project's room", async () => {
    await roomMessage(w.otherProjectId, w.ownerId, 'rc-elsewhere');
    for (const asked of [
      { kind: 'message', id: 'rc-nowhere' },
      { kind: 'message', id: 'rc-elsewhere' },
      { kind: 'case', id: randomUUID() },
    ]) {
      const res = await propose({ asked });
      expect(codeOf(res.body), JSON.stringify(asked)).toBe('VARIABLE_PROPOSAL_ASK_UNKNOWN');
    }
  });
});

describe('approving needs no reason (c9)', () => {
  it('approves with the reason left out, keeping none', async () => {
    await roomMessage(w.projectId, w.adminId, 'rc-msg-2');
    const proposed = await propose({ asked: { kind: 'message', id: 'rc-msg-2' } });
    const id = (proposed.body as { id: string }).id;
    const res = await api(w.owner, 'POST', `${base()}/proposals/${id}/decision`, {
      decision: 'approve',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'approved', decisionReason: null });
    expect(res.body).not.toHaveProperty('revealed');
    expect(JSON.stringify(res.body)).not.toContain(PLANTED);
  });

  it('rejects with no reason too', async () => {
    await roomMessage(w.projectId, w.ownerId, 'rc-msg-4');
    const proposed = await propose({ asked: { kind: 'message', id: 'rc-msg-4' } });
    const id = (proposed.body as { id: string }).id;
    const res = await api(w.owner, 'POST', `${base()}/proposals/${id}/decision`, {
      decision: 'reject',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('revealed');
  });
});

// ISS-2321 c10 asked the asker be shown the secret on approving it; ISS-2359 retired that step, so
// the asker reads the value the master wrote, and the read is the audit
describe('the asker reads a secret the master wrote directly, audited as a reveal (ISS-2359)', () => {
  it('stores the master’s secret with no proposal, and answers the asker’s reveal, logged with who and from where', async () => {
    const created = await api(w.master, 'POST', base(), {
      key: 'SMTP_PASSWORD',
      environment: null,
      type: 'secret',
      protected: false,
      value: SECRET,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain(SECRET);
    const listed = await api(w.owner, 'GET', `${base()}/proposals`);
    expect((listed.body as { proposals: unknown[] }).proposals).toHaveLength(0);
    const id = (created.body as { id: string }).id;
    const res = await api(w.owner, 'POST', `${base()}/${id}/reveal`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ key: 'SMTP_PASSWORD', environment: null, value: SECRET });
    const events = (await api(w.owner, 'GET', `${base()}/events`)).body as {
      events: { act: string; key: string; actor: string | null; detail: Record<string, unknown> }[];
    };
    const reveal = events.events.find((e) => e.act === 'revealed' && e.key === 'SMTP_PASSWORD');
    expect(reveal?.actor).toBe(w.ownerId);
    expect(typeof reveal?.detail.from).toBe('string');
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });
});
