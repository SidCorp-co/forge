// Who sits on a case's admin_agent seat (ISS-2394): an agent holding project.admin, or an account the
// project itself seats as admin, which is how an orchestrator that signs in as a person holds it. A
// person holding project.admin only through the organization, the owner among them, is not asked here.

import type { ActorAgency } from '@forge/contracts/permissions';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectMembers } from '../db/schema.js';
import { adminsToAsk } from '../permissions/admins-to-ask.js';
import { actorFor, can, projectResource } from '../permissions/index.js';

const adminMembersOf = async (projectId: string): Promise<Set<string>> =>
  new Set(
    (
      await db
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'admin')))
    ).map((m) => m.userId),
  );

export async function holdsAdminSeat(
  who: { userId: string; agency: ActorAgency | null },
  projectId: string,
): Promise<boolean> {
  const actor = actorFor(who.userId, who.agency);
  if (!(await can(actor, 'project.admin', projectResource(projectId)))) return false;
  return who.agency === 'agent' || (await adminMembersOf(projectId)).has(who.userId);
}

/** Why nobody would be asked on the admin_agent seat, or null where somebody would. */
export async function adminSeatAbsence(projectId: string): Promise<string | null> {
  if ((await adminMembersOf(projectId)).size > 0) return null;
  if ((await adminsToAsk(projectId)).some((a) => a.kind === 'agent')) return null;
  return 'no agent and no admin member of this project holds project.admin';
}
