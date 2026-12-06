import { sql } from 'drizzle-orm';
import { api } from './api.js';
import { settleOutbox } from './ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from './factories.js';
import type { StandInRocketChat } from './support-chat-server.js';
import type { SupportWorld } from './support-world.js';

/**
 * The organization's shared operations room, bound by a sibling project as forge binds
 * Forge-Communicate, its session on the world's box: the project's technical channel is its thread
 * there (ISS-1623: a direct message is none). The room is the stand's `rid3` unless `rid` names
 * another; `home` binds it from an existing sibling project. Returns the binding.
 */
export async function bindSharedRoom(
  w: SupportWorld,
  opts: { rid?: string; home?: string; settle?: boolean } = {},
): Promise<string> {
  const stand = w.chat as StandInRocketChat;
  const [home] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const sibling = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
  await addProjectMember(sibling.id, w.ownerId, 'owner');
  await bindTestRunner(sibling.id, w.box.deviceId);
  await rows(
    sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${w.box.deviceId}::uuid`,
  );
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: stand.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge and delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: stand.bot.authToken, userId: stand.bot.userId },
    bindings: [
      {
        projectId: sibling.id,
        role: 'service',
        target: {
          provider: 'rocketchat',
          rids: [opts.rid ?? stand.rid3],
          operations: { scope: 'forge' },
        },
      },
    ],
  });
  if (rc.status !== 201) throw new Error(`binding the shared room: ${JSON.stringify(rc.body)}`);
  await settleOutbox();
  if (opts.settle !== false) await w.settleWarm();
  const connection = String((rc.body.connection as { id: string }).id);
  const [binding] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  w.sharedBindingId = String(binding?.id);
  if (opts.rid) w.sharedRid = opts.rid;
  return w.sharedBindingId;
}
