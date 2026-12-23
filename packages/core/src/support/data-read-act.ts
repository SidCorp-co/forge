// A room agent's typed read of its project's own store: a closed list, recorded by which read it was, never what it returned (ISS-1847).

import type { ServerDataReadView } from '@forge/contracts/server-data-reads';
import type { SupportDataReadRequest } from '@forge/contracts/support-data-read';
import { markUntrusted } from '../lib/untrusted-text.js';
import { actorFor, can, projectResource } from '../permissions/index.js';
import { supportLive } from './live-ports.js';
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
  const out = await supportLive().readServerData(
    project.id,
    { id: room.principalUserId, agency: 'agent' },
    request,
  );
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
      result:
        data.result && markUntrusted(data.result, { source: 'the project’s production store' }),
      say:
        data.state === 'succeeded'
          ? 'Answer from these rows, naming the site as the person does; an id only beside its name.'
          : 'This read gave no rows: say you could not check it now, never that the site is fine or that no read exists.',
    },
  };
}
