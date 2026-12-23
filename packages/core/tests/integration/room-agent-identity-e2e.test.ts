/**
 * @direct-test-of packages/core/src/credentials/org-agent-account.ts
 * @direct-test-of packages/core/src/agent-sessions/session-credential.ts
 * @direct-test-of packages/core/src/conversations/conversation-agent.ts
 * @direct-test-of packages/core/src/assistant/chat-room/escalation.ts
 * @direct-test-of packages/core/src/db/schema-org-agent-accounts.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  mintSessionCredential,
  resolveSessionAuthority,
} from '../../src/agent-sessions/session-credential.js';
import { baboAccountOf } from '../../src/assistant/babo-account.js';
import { mintTurnCredential } from '../../src/conversations/conversation-agent.js';
import { agentAccountOf } from '../../src/credentials/org-agent-account.js';
import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, turnTokenNameFor } from '../../src/credentials/pat-format.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(closeWorld);

async function world(role: 'owner' | 'viewer' = 'owner') {
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id);
  await addProjectMember(project.id, owner.id, 'owner');
  const asker = role === 'owner' ? owner : await createTestUser({ verified: true });
  if (role !== 'owner') await addProjectMember(project.id, asker.id, role);
  return { owner, asker, project };
}

/** The box session's token as core handed it, read back by the name the session holds it under. */
async function sessionToken(sessionId: string) {
  const [row] = await rows<{
    user_id: string;
    on_behalf_of: string | null;
    scopes: string[];
    permissions: string[];
  }>(
    sql`SELECT user_id, on_behalf_of, scopes, permissions FROM personal_access_tokens
         WHERE name = ${turnTokenNameFor(sessionId)} AND revoked_at IS NULL`,
  );
  if (!row) throw new Error('no live token for the session');
  return row;
}

async function boxSession(askerId: string, projectId: string, boxHolder: string) {
  const deviceId = await createTestDevice(boxHolder);
  await mintPat({
    userId: boxHolder,
    name: deviceTokenNameFor(deviceId),
    permissions: ['projects:read'],
    projectIds: [projectId],
    scopes: ['read'],
    deviceId,
  });
  const resolved = await resolveSessionAuthority({
    asker: { userId: askerId, viaTokenId: null },
    projectId,
    deviceId,
  });
  if (!resolved.ok) throw new Error(resolved.refusal.message);
  return { deviceId, value: resolved.value, sessionId: randomUUID() };
}

describe('a room agent on a paired box writes as its own account (BC-4)', () => {
  it('holds the session token as the org room-agent account, on behalf of the asker', async () => {
    const { owner, project } = await world();
    const s = await boxSession(owner.id, project.id, owner.id);
    await mintSessionCredential({ ...s, agent: 'room-agent' });
    const held = await sessionToken(s.sessionId);
    const account = await agentAccountOf(project.id, 'room-agent');
    expect(held.user_id).toBe(account);
    expect(held.user_id).not.toBe(owner.id);
    expect(held.on_behalf_of).toBe(owner.id);
    expect(account).not.toBe(await baboAccountOf(project.id));
    const [u] = await rows<{ kind: string; display_name: string }>(
      sql`SELECT kind, display_name FROM users WHERE id = ${account}`,
    );
    expect(u).toEqual({ kind: 'agent', display_name: 'Room agent' });
  });

  it('is one account per organization, a member of each project it acts in', async () => {
    const { owner, project } = await world();
    const second = await createTestProject(owner.id, { orgId: project.orgId });
    await addProjectMember(second.id, owner.id, 'owner');
    const first = await agentAccountOf(project.id, 'room-agent');
    expect(await agentAccountOf(second.id, 'room-agent')).toBe(first);
    const [n] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM project_members WHERE user_id = ${first}`,
    );
    expect(n?.n).toBe(2);
  });

  it("keeps the box holder's reach: a box whose holder only reads is handed reads, still as the agent", async () => {
    const { owner, project } = await world();
    const reader = await createTestUser({ verified: true });
    await addProjectMember(project.id, reader.id, 'viewer');
    const s = await boxSession(owner.id, project.id, reader.id);
    await mintSessionCredential({ ...s, agent: 'room-agent' });
    const held = await sessionToken(s.sessionId);
    expect(held.user_id).toBe(await agentAccountOf(project.id, 'room-agent'));
    expect(held.scopes).toEqual(['read']);
    expect(held.permissions.some((p) => p.endsWith(':write'))).toBe(false);
  });

  it('never writes where the asker could not: a viewer asker is handed the reads alone', async () => {
    const { owner, asker, project } = await world('viewer');
    const s = await boxSession(asker.id, project.id, owner.id);
    await mintSessionCredential({ ...s, agent: 'room-agent' });
    const held = await sessionToken(s.sessionId);
    expect(held.on_behalf_of).toBe(asker.id);
    expect(held.scopes).toEqual(['read']);
  });

  it("a room agent's turn dispatch (conversations) mints through the same account", async () => {
    const { owner, project } = await world();
    const s = await boxSession(owner.id, project.id, owner.id);
    await mintTurnCredential({ ...s, agent: 'room-agent' });
    expect((await sessionToken(s.sessionId)).user_id).toBe(
      await agentAccountOf(project.id, 'room-agent'),
    );
  });
});
