// Who may make a schedule of a kind (ISS-2328): project.admin, and for a script schedule, whose calls
// only read, the project's master too outside strict, by that one act (REQ-79 r6 BC-11). A change that
// moves a schedule to another kind meets the same rule, so no kind is reached by editing into it.

import type { ActorAgency, ProjectPermission } from '@forge/contracts/permissions';
import type { ScriptDoorsDeclaration } from '@forge/contracts/script-sandbox';
import type { ScheduleKind } from '../db/schema.js';
import {
  holds,
  type PermissionFacts,
  requireHeld,
  requireMasterAct,
} from '../permissions/index.js';
import { readGateProfile } from '../project-config/index.js';

const MAKES: ProjectPermission = 'project.admin';

export async function requireScheduleKind(
  access: PermissionFacts,
  agency: ActorAgency,
  kind: ScheduleKind,
  act: string,
): Promise<void> {
  if (holds(access, MAKES)) return;
  if (kind !== 'script') return requireHeld(access, MAKES, act);
  requireMasterAct(
    access,
    MAKES,
    { agency, profile: await readGateProfile(access.projectId) },
    act,
  );
}

// A safety bar: an unattended schedule hands each named secret to a program on a box, so naming one
// is never part of the master's act, which carries reads only.
export function requireSecretNamer(
  access: PermissionFacts,
  ops: ScriptDoorsDeclaration | null | undefined,
  act: string,
): void {
  if (!ops?.secrets?.length) return;
  const named = ops.secrets.map((s) => s.secret).join(', ');
  requireHeld(access, MAKES, `${act} naming project secrets in ops.secrets (${named})`);
}
