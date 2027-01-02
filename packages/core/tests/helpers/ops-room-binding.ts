// An operations room bound as a project admin binds it, and its project threads recorded on the binding: the
// setup the room-ledger tests share (ISS-2288).

import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { api } from './api.js';
import { settleOutbox } from './ecosystem-world.js';
import { rows } from './factories.js';
import type { StandInRocketChat } from './support-chat-server.js';
import type { SupportWorld } from './support-world.js';

/** Binds operations group `rid` to `projectId` through a new connection; the binding's id. */
export async function bindOps(
  w: SupportWorld,
  chat: StandInRocketChat,
  projectId: string,
  rid: string,
): Promise<string> {
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge and delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  return String(b?.id);
}

/** Records each project's thread of the world's third group on the binding, by project slug. */
export async function recordThreads(
  w: SupportWorld,
  chat: StandInRocketChat,
  projectId: string,
  bindingId: string,
  threads: Record<string, string>,
): Promise<void> {
  const path = `/api/projects/${projectId}/bindings/${bindingId}`;
  const got = await api(w.owner, 'GET', path);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  const document = got.body.document as { target: { operations?: Record<string, unknown> } };
  const put = await api(w.owner, 'PUT', path, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: {
          ...document.target.operations,
          scope: 'forge',
          threads: { [chat.rid3]: threads },
        },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}
