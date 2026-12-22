import { sql } from 'drizzle-orm';
import { api } from './api.js';
import { settleOutbox } from './ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from './factories.js';
import type { StandInRocketChat } from './support-chat-server.js';
import type { SupportWorld } from './support-world.js';

/** The second room of a world: its sibling project, the group it answers, its binding and its room. */
export type SecondRoom = {
  projectId: string;
  rid: string;
  bindingId: string;
  roomId: string;
  slug: string;
};

/**
 * ISS-2027: a binding answers one group, so a test that needs two rooms binds the second from a sibling
 * project of the same organization, on the same box and the same stand-in chat server (its `rid2`
 * unless `rid` names another). The sibling's room is a `support` block of its own, which `support` overrides.
 */
export async function bindSecondRoom(
  w: SupportWorld,
  opts: { rid?: string; support?: Record<string, unknown>; name?: string } = {},
): Promise<SecondRoom> {
  const stand = w.chat as StandInRocketChat;
  const rid = opts.rid ?? stand.rid2;
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, {
    orgId: String(home?.org_id),
    name: opts.name ?? 'Team desk',
  });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  await bindTestRunner(sibling.id, w.box.deviceId);
  await rows(
    sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${w.box.deviceId}::uuid`,
  );
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Second room bot',
    config: { serverUrl: stand.serverUrl },
    secrets: { authToken: stand.bot.authToken, userId: stand.bot.userId },
    bindings: [
      {
        projectId: sibling.id,
        role: 'service',
        target: {
          provider: 'rocketchat',
          rids: [rid],
          support: { readers: 'team', product: 'Catalog, the team room', ...opts.support },
        },
      },
    ],
  });
  if (rc.status !== 201) throw new Error(`binding the second room: ${JSON.stringify(rc.body)}`);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [binding] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  const [project] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${sibling.id}::uuid`,
  );
  const { startRocketChatManager } = await import('../../src/integrations/rocketchat/index.js');
  await startRocketChatManager();
  const got = await api(w.owner, 'GET', `/api/projects/${sibling.id}/support/rooms`);
  const room = (got.body.rooms as { id: string; rid: string }[]).find((r) => r.rid === rid);
  return {
    projectId: sibling.id,
    rid,
    bindingId: String(binding?.id),
    roomId: String(room?.id ?? ''),
    slug: String(project?.slug),
  };
}
