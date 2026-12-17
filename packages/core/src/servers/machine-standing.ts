// What a claim tells the infra agent about the machine it runs on (ISS-1877, REQ-132 BC-6): the
// declared flag and how many projects the machine carries, read at the claim so the agent never
// needs a read permission. Core approves nothing from the flag; it is the agent's to apply or refuse.

import type { ServerMachineStanding } from '@forge/contracts/servers';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { servers } from '../db/schema-servers.js';
import { projectsOf } from './service.js';

export async function machineStanding(serverName: string): Promise<ServerMachineStanding> {
  const [row] = await db
    .select({ id: servers.id, projectId: servers.projectId, standing: servers.standingFullRights })
    .from(servers)
    .where(eq(servers.name, serverName));
  if (!row) return { standingFullRights: false, projects: 0 };
  return {
    standingFullRights: row.standing,
    projects: (await projectsOf(row.id, row.projectId)).length,
  };
}
