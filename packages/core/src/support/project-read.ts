// The project document as a channel agent reads it (ISS-775, REQ-77 BC-22): what the project says it
// is and runs — its source, environments and their deploy bindings — read through Forge, never off a
// file of the box. A customer support group's session is not given it: environments and bindings are
// the team's facts, not a product user's.

import { scrubSecretsDeep } from '@forge/observability';
import { readProjectDocument } from '../project-config/index.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';
import type { RoomRow } from './store.js';
import { projectThreadOfRoom } from './thread.js';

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
      },
    };
  }
  if (room.kind !== 'agent') {
    return no(
      'SUPPORT_NOT_A_CHANNEL_AGENT',
      '/action',
      "project reads the project document, which only a channel agent's own people read and a support group's product users do not; answer from search instead",
    );
  }
  const named = await namedProject(room, project);
  if (!named.ok) return named;
  const held = await readProjectDocument(named.value.id);
  return {
    ok: true,
    value: held
      ? scrubSecretsDeep({
          project: named.value.slug,
          declared: true,
          revision: held.revision,
          document: held.document,
        })
      : { project: named.value.slug, declared: false, revision: null, document: null },
  };
}
