// Who may reach a case (ISS-1536): by grants alone. A seat's say needs the permission its role
// carries on the project the seat acts for (`CASE_ROLE_PERMISSION`), and a read needs project.read
// on the case's project or on any project one of its seats acts for, so a peer master reads the
// case it is seated on without any grant on the case's own project. The one other holder is a room's
// own session (`CaseActor.roomAgentFor`): the room's binding to the project is its grant, and it holds
// that project's room_agent seat and no other, because a room's account is no member of the project.

import { CASE_ROLE_PERMISSION, CASE_SPEAKING_ROLES, type CaseRole } from '@forge/contracts/cases';
import type { ActorAgency } from '@forge/contracts/permissions';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { caseOrders } from './order-port.js';
import type { Seat } from './rules.js';

export interface CaseActor {
  userId: string;
  agency: ActorAgency | null;
  /**
   * The project whose room's own session this caller is (`support/case-act.ts`): that session holds the
   * room_agent seat of that project's cases and reads them, because it is the room's agent, not
   * because its account is a member (a room's account holds no membership). It holds no other seat.
   */
  roomAgentFor?: string;
  /**
   * The ecosystem peers of the room's home project, which its team-only room may READ a case of and
   * never say in (ISS-1786): `caseReader` accepts a case that reaches one, `holdsSeat` ignores it, so
   * a write to a peer's case stays refused. Set by `support/case-act.ts` for `case_read` alone.
   */
  peerReadFor?: readonly string[];
}

/** The permission a say as this role needs, or null for a role that has no voice (the asker). */
export function permissionOfRole(role: CaseRole) {
  return (CASE_SPEAKING_ROLES as readonly string[]).includes(role)
    ? CASE_ROLE_PERMISSION[role as keyof typeof CASE_ROLE_PERMISSION]
    : null;
}

/**
 * Whether the caller holds the seat: the room's own session its room_agent seat, otherwise the seat's
 * permission on the project the seat acts for; the approver seat also needs the caller in the set of
 * people who may approve the case's order (REQ-160 BC-3), so a servers.approve holder outside it is not seated.
 */
export async function holdsSeat(
  actor: CaseActor,
  seat: Seat,
  orderId: string | null = null,
): Promise<boolean> {
  if (seat.role === 'room_agent' && actor.roomAgentFor === seat.projectId) return true;
  const permission = permissionOfRole(seat.role);
  if (!permission) return false;
  const granted = await can(
    actorFor(actor.userId, actor.agency),
    permission,
    projectResource(seat.projectId),
  );
  if (!granted || seat.role !== 'approver') return granted;
  return orderId !== null && caseOrders().mayApprove(orderId, actor.userId);
}

/** Whether the caller may read a case: project.read on any project its seats act for. */
export async function caseReader(
  actor: CaseActor,
  projectIds: readonly string[],
): Promise<boolean> {
  if (actor.roomAgentFor && projectIds.includes(actor.roomAgentFor)) return true;
  if (actor.peerReadFor?.some((p) => projectIds.includes(p))) return true;
  const who = actorFor(actor.userId, actor.agency);
  for (const id of new Set(projectIds)) {
    if (await can(who, 'project.read', projectResource(id))) return true;
  }
  return false;
}
