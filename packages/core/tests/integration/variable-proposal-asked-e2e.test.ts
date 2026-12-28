/**
 * A credential a person asked an agent for (REQ-146 BC-2; FB-1695, FB-1696, FB-1697, ISS-2321 c9-c11):
 * the agent's proposal stands on the room message or case the person asked in, with no issue; one
 * naming neither is refused by name; a decision needs no reason; and the person who asked, approving
 * it, gets the value back in that one act, audited as a reveal.
 *
 * @direct-test-of packages/core/src/project-config/variables-proposals.ts
 * @direct-test-of packages/core/src/project-config/variables-issue.ts
 * @direct-test-of packages/core/src/project-config/variables-routes.ts
 * @direct-test-of packages/core/src/conversations/asking-message.ts
 * @direct-test-of packages/core/src/cases/read.ts
 */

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

const PLANTED = 'planted-asked-credential-7Qm2';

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

/** A room of `projectId` where `authorId` wrote one message, its chat id `externalId`. */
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

describe('approving needs no reason, and the asker sees the value in the same act (c9, c10)', () => {
  it('approves with the reason left out, keeping none', async () => {
    await roomMessage(w.projectId, w.adminId, 'rc-msg-2');
    const proposed = await propose({ asked: { kind: 'message', id: 'rc-msg-2' } });
    const id = (proposed.body as { id: string }).id;
    const res = await api(w.owner, 'POST', `${base()}/proposals/${id}/decision`, {
      decision: 'approve',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'approved', decisionReason: null });
    // the owner did not ask for it: no value comes back, the Reveal stays the one way to read it
    expect(res.body).not.toHaveProperty('revealed');
    expect(JSON.stringify(res.body)).not.toContain(PLANTED);
  });

  it('answers the asker approving it with the value, audited as a reveal with who and from where', async () => {
    await roomMessage(w.projectId, w.ownerId, 'rc-msg-3');
    const proposed = await propose({ asked: { kind: 'message', id: 'rc-msg-3' } });
    const id = (proposed.body as { id: string }).id;
    const res = await api(w.owner, 'POST', `${base()}/proposals/${id}/decision`, {
      decision: 'approve',
      reason: '',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      status: 'approved',
      revealed: { key: 'SMTP_PASSWORD', environment: null, value: PLANTED },
    });
    const events = (await api(w.owner, 'GET', `${base()}/events`)).body as {
      events: { act: string; key: string; actor: string | null; detail: Record<string, unknown> }[];
    };
    const reveal = events.events.find((e) => e.act === 'revealed' && e.key === 'SMTP_PASSWORD');
    expect(reveal?.actor).toBe(w.ownerId);
    expect(typeof reveal?.detail.from).toBe('string');
    expect(JSON.stringify(events)).not.toContain(PLANTED);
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
