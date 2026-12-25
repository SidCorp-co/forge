/**
 * ISS-2141 (REQ-144 BC-5): the argument-tree package's ONE contract suite, run over core's real tree
 * functions on a throwaway Postgres — the same suite the local store passes, so a store that drifts fails
 * here by name. The world is the suite's own (fixed ids), seeded into the conversation tables.
 *
 * @direct-test-of packages/core/src/conversations/argument-tree-service.ts
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll } from 'vitest';
import { createPostgresSink, type TreeCall, type TreePort } from '../../../argument-tree/src/index.js';
import { ANN, PROJECT, runContract, type World } from '../../../argument-tree/tests/contract.js';
import { argumentTreeService } from '../../src/conversations/argument-tree-service.js';
import { db } from '../../src/db/client.js';
import {
  conversationMessages,
  conversationParticipants,
  conversations,
} from '../../src/db/schema-conversations.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

let agentId = '';
let actorId = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await db.execute(sql`
    INSERT INTO users (id, email, password_hash, email_verified_at, kind)
    VALUES (${ANN}, ${`ann-${randomUUID()}@test.forge.local`}, '!test-not-a-real-hash', now(), 'human')
  `);
  agentId = (await createTestUser({ kind: 'agent' })).id;
  actorId = (await createTestUser({ verified: true })).id;
  await createTestProject(ANN, { id: PROJECT });
}, 120_000);

afterAll(closeWorld);

async function seed(w: World): Promise<void> {
  for (const r of w.rooms) {
    await db.execute(sql`DELETE FROM conversations WHERE id = ${r.id}`);
    await db.insert(conversations).values({ id: r.id, adapter: r.adapter, externalId: `rc-${r.id}`, shape: r.shape as 'group' });
    for (const project of r.scope) {
      await db
        .insert(conversationParticipants)
        .values({ conversationId: r.id, kind: 'handle', userId: agentId, projectId: project, label: 'agent' });
    }
  }
  for (const p of w.people) {
    await db.insert(conversationParticipants).values({
      conversationId: p.conversation,
      kind: 'person',
      userId: p.userId,
      externalKey: p.externalKey,
      label: p.label,
    });
  }
  for (const x of w.messages) {
    await db.insert(conversationMessages).values({
      id: x.id,
      conversationId: x.conversation,
      seq: x.seq,
      role: x.role,
      content: x.content,
      authorUserId: x.authorUserId ?? null,
      authorKey: x.authorKey ?? x.authorUserId ?? null,
      authorLabel: x.authorLabel ?? null,
    });
  }
}

runContract("postgres sink over core's real tree functions", async (w) => {
  await seed(w);
  const sink = createPostgresSink(argumentTreeService);
  // the suite's actor is a name; core's is a user id
  const as = (c: TreeCall): TreeCall => ({ ...c, actor: actorId });
  const port = new Proxy(sink, {
    get: (t, name) => (c: TreeCall, ...rest: unknown[]) =>
      (t[name as keyof TreePort] as (...a: unknown[]) => unknown)(as(c), ...rest),
  }) as TreePort;
  return { port, close: () => undefined };
});
