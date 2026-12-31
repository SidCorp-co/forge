// The project facts a room reads (ISS-775): an operations room is given where its project's work is
// talked through; the project document was the retired channel agent's (ISS-2027), and a customer
// support group's session is never given it: environments and bindings are the team's facts.

import { readSourceAccess, sourceDoorSaid } from '../integrations/source-host/index.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import type { RoomRow } from './store.js';
import { projectThreadOfRoom } from './thread.js';

/** The source binding, the covering connections and the project.admin holders, agents first (ISS-2394). */
async function sourceFacts(projectId: string) {
  const access = await readSourceAccess(projectId);
  return {
    repository: access.repository,
    binding: access.bound,
    connectionsCovering: access.covering,
    projectAdmins: access.admins,
    ...(access.bound.some((b) => b.active) ? {} : { toBind: sourceDoorSaid(access) }),
  };
}

/** The project document of the home project, or of a project the agent follows that `project` names (ISS-874). */
export async function readProjectFacts(
  room: RoomRow,
  project?: string,
): Promise<OpsOutcome<unknown>> {
  // an operations room's agent reads where its project's work is talked through: the thread its binding
  // records for the project (`thread.ts:projectThreadOfRoom`), the one a case_say names (ISS-1981). The
  // project document stays a channel agent's: environments and bindings are the team's facts.
  if (room.kind === 'operations') {
    const own = await namedProject(room, project);
    if (!own.ok) return own;
    return {
      ok: true,
      value: {
        project: own.value.slug,
        thread: await projectThreadOfRoom(room, own.value.id),
        source: await sourceFacts(own.value.id),
      },
    };
  }
  return no(
    'SUPPORT_NOT_A_CHANNEL_AGENT',
    '/action',
    "project reads the project document, which was the retired channel agent's (ISS-2027): a support group's product users never read environments and bindings; answer from search instead",
  );
}
