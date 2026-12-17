// `master_ask`: a room session asks one project's master for a fact, directly (ISS-1678, REQ-121 BC-3).
// Core records the question on the thread and wakes the master; it composes no answer and takes no
// step on the session's behalf. The master answers with `master-tells` naming the thread, which
// reaches the session as its next turn, and the session tells the person once. The act is the
// session room's alone, and only for a project the room's binding names (`roomSession.projects`):
// anything else is refused by name, never routed to a case.

import type { SupportMasterAskRequest } from '@forge/contracts/support-case';
import { db } from '../db/client.js';
import { emitEvent } from '../outbox/index.js';
import { relayClosedRefusal } from './master-voice.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { knownThread, no } from './outcome.js';
import { MASTER_ASK_TOOL } from './room-ask-owed.js';
import { roomSessionOf } from './room-session-config.js';
import { insertAction, type RoomRow } from './store.js';

export type MasterAskActInput = { action: 'master_ask' } & SupportMasterAskRequest;

export async function masterAskAct(
  room: RoomRow,
  input: MasterAskActInput,
): Promise<OpsOutcome<unknown>> {
  const closed = await relayClosedRefusal(
    room,
    '`master_ask`',
    "The master reads this room's messages itself and answers in the thread.",
  );
  if (closed) return closed;
  const terms = await roomSessionOf(room);
  if (!terms) {
    return no(
      'SUPPORT_MASTER_ASK_NOT_SERVED',
      '/action',
      'this room is not voiced by a room session (its binding carries no `roomSession`), so it asks a master in a case: support.case_say { title, body, thread, waitOn: { role: master } }',
    );
  }
  if (!terms.projects.includes(input.project)) {
    return no(
      'SUPPORT_MASTER_ASK_NOT_SERVED',
      '/project',
      `this room's session serves ${terms.projects.join(', ')}; ${input.project} is not one of them, so its master is not asked from here`,
    );
  }
  const project = await namedProject(room, input.project);
  if (!project.ok) return project;
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) {
    return no(
      'SUPPORT_REFUSED',
      '/thread',
      `thread ${input.thread} is not one of this room's: name the thread the person asked in`,
    );
  }
  const asked = await db.transaction(async (tx) => {
    const row = await insertAction(
      {
        roomId: room.id,
        projectId: room.projectId,
        conversationId,
        thread: input.thread,
        kind: 'operation',
        actorKind: 'session',
        tool: MASTER_ASK_TOOL,
        input: {
          askedProject: input.project,
          askedProjectId: project.value.id,
          question: input.question,
        },
      },
      tx,
    );
    if (row) await emitEvent(tx, 'roomAsk.asked', { projectId: project.value.id, askId: row.id });
    return row;
  });
  if (!asked) {
    return no('SUPPORT_REFUSED', '/question', 'the question could not be recorded; ask again');
  }
  return {
    ok: true,
    value: {
      asked: asked.id,
      project: input.project,
      next: `The master of ${input.project} is asked. Its answer reaches you as the next turn of this thread; end this turn now with nothing posted, and tell the person once, in your own words, when it comes. Do not guess meanwhile and do not open a case for this read.`,
    },
  };
}
