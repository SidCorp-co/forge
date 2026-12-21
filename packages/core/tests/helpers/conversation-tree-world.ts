// A channel receiver's rooms, people and messages for the tree's integration tests (ISS-2039): one
// owner, one member, a one-to-one room only the owner is in, and group rooms about two projects.

import { randomUUID } from 'node:crypto';
import { db } from '../../src/db/client.js';
import {
  conversationMessages,
  conversationParticipants,
  conversations,
} from '../../src/db/schema-conversations.js';
import { api, userToken } from './api.js';
import { type Doc, startQueue, testEnv } from './ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser } from './factories.js';

export interface TreeWorld {
  project: string;
  otherProject: string;
  ownerId: string;
  memberId: string;
  ownerTok: string;
  memberTok: string;
  dm: string;
  groupA: string;
  groupB: string;
  otherGroup: string;
}

export const room = (id: string, tail: string) => `/api/conversations/${id}/tree${tail}`;
export const call = async (tok: string, method: 'GET' | 'POST', path: string, body?: unknown) => {
  const r = await api(tok, method, path, body);
  return { status: r.status, body: r.body as Doc };
};
export const code = (r: { body: Doc }) =>
  (r.body.error as { code: string } | undefined)?.code ?? r.body.code;
export const detail = (r: { body: Doc }) => JSON.stringify(r.body);
/** The point a place answered, by its position among the acts. */
export const nodeOf = (r: { body: Doc }, at = 0): Doc => {
  const placed = r.body.placed as { node: Doc }[];
  const one = placed[at];
  if (!one) throw new Error(`the answer placed no act ${at}: ${JSON.stringify(r.body)}`);
  return one.node;
};

async function seedRoom(
  agentId: string,
  shape: 'direct' | 'group',
  projectId: string,
  people: { userId: string; label: string }[],
): Promise<string> {
  const [row] = await db
    .insert(conversations)
    .values({ adapter: 'rocketchat', externalId: `rc-${randomUUID()}`, shape })
    .returning({ id: conversations.id });
  if (!row) throw new Error('no room');
  await db
    .insert(conversationParticipants)
    .values({ conversationId: row.id, kind: 'handle', userId: agentId, projectId, label: 'agent' });
  for (const p of people) {
    await db
      .insert(conversationParticipants)
      .values({ conversationId: row.id, kind: 'person', userId: p.userId, label: p.label });
  }
  return row.id;
}

let seq = 0;
/** A message in a room: a person's (`user`) or the agent's own reply (`assistant`). */
export async function say(
  conversationId: string,
  by: { userId: string },
  content: string,
  role: 'user' | 'assistant' = 'user',
): Promise<string> {
  seq += 1;
  const [row] = await db
    .insert(conversationMessages)
    .values({
      conversationId,
      seq: seq + Math.floor(Math.random() * 1e6) * 1000,
      role,
      content,
      authorUserId: role === 'user' ? by.userId : null,
      authorKey: role === 'user' ? by.userId : null,
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error('no message');
  return row.id;
}

export async function treeWorld(): Promise<TreeWorld> {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  const member = await createTestUser({ verified: true });
  const agentId = (await createTestUser({ kind: 'agent' })).id;
  const project = (await createTestProject(owner.id)).id;
  const otherProject = (await createTestProject(owner.id)).id;
  await addProjectMember(project, member.id, 'member');
  const ownerP = { userId: owner.id, label: 'Owner' };
  return {
    project,
    otherProject,
    ownerId: owner.id,
    memberId: member.id,
    ownerTok: await userToken(owner.id),
    memberTok: await userToken(member.id),
    dm: await seedRoom(agentId, 'direct', project, [ownerP]),
    groupA: await seedRoom(agentId, 'group', project, [
      ownerP,
      { userId: member.id, label: 'Member' },
    ]),
    groupB: await seedRoom(agentId, 'group', project, [ownerP]),
    otherGroup: await seedRoom(agentId, 'group', otherProject, [ownerP]),
  };
}
