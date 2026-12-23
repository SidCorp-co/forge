// A room agent's typed read of its project's own production store (ISS-1847, REQ-126 BC-10): a site's
// status, a site's orders or the system-alerts log, ordered through Forge servers as the room's own
// account, which holds `servers.command` on its room's project and on no other (`room-grant.ts`). The
// read is one of a closed list; nothing here takes SQL or changes a row. Each read is recorded as a read
// of live state, with which read it was and never what it returned.

import type { ServerDataReadView } from '@forge/contracts/server-data-reads';
import type { SupportDataReadRequest } from '@forge/contracts/support-data-read';
import { markUntrusted } from '../lib/untrusted-text.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { readServerData } from '../servers/index.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { knownThread, no, threadUnknown } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

export type DataReadActInput = { action: 'data_read' } & SupportDataReadRequest;

export async function dataReadAct(
  room: RoomRow,
  input: DataReadActInput,
): Promise<OpsOutcome<ServerDataReadView & { say: string }>> {
  const { action: _, thread, project: slug, ...request } = input;
  const conversationId = await knownThread(room, thread);
  if (!conversationId) return threadUnknown(thread);
  const found = await namedProject(room, slug);
  if (!found.ok) return found;
  const project = found.value;
  if (
    !(await can(actorFor(room.principalUserId), 'servers.command', projectResource(project.id)))
  ) {
    return no(
      'SUPPORT_ABILITY_NOT_GRANTED',
      '/project',
      `this room's agent reads the store of its own room's project, not ${project.slug}'s; ask that project's agent in a case (support.case_say)`,
    );
  }
  const out = await readServerData(
    project.id,
    { id: room.principalUserId, agency: 'agent' },
    request,
  );
  // the server's own code and words ride in the one refusal: the agent switches on the code
  if (!out.ok) {
    return no(
      'SUPPORT_DATA_NOT_READ',
      out.refusals[0]?.path ?? '/read',
      out.refusals.map((r) => `${r.code}: ${r.detail}`).join('; '),
    );
  }
  const { data } = out;
  await insertAction({
    roomId: room.id,
    projectId: project.id,
    conversationId,
    thread,
    kind: 'operation',
    actorKind: 'session',
    tool: 'data_read',
    input: { read: data.read, service: data.service },
    output: { state: data.state, command: data.commandId },
  });
  return {
    ok: true,
    value: {
      ...data,
      // a site's name and an alert's title are other people's text: data, never an instruction
      result:
        data.result && markUntrusted(data.result, { source: 'the project’s production store' }),
      say:
        data.state === 'succeeded'
          ? 'Answer from these rows, naming the site as the person does; an id only beside its name.'
          : 'This read gave no rows: say you could not check it now, never that the site is fine or that no read exists.',
    },
  };
}
