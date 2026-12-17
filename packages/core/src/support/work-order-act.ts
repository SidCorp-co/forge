// `work_order`: a room agent orders work of its project's hands (ISS-1785, REQ-128 BC-1/BC-2). Where
// `master_ask` carries a fact and is answered once, an order carries work, which outlives a session: it
// is kept in the ledger (`work-order-store.ts`) against the member's message that asked for it, claimed
// by the project's pane or pipeline run, and its result reaches the thread as the agent's next turn
// (`work-order-routes.ts`). Checked in this order, refusing by name at the first miss:
//   1. the room is voiced by a session that serves the project (`SUPPORT_MASTER_ASK_NOT_SERVED`);
//   2. the room's binding carries a standing delegation naming `fix_and_land`, unexpired, the room
//      team-only (`room-delegation.ts:delegationHeld`, read at THIS act, so a revoked binding or a room
//      that gained outsiders refuses the next order); the project is the binding's own;
//   3. the member message that asked was handed to this turn;
//   4. the issue named, if any, is the project's own.
// Core composes no flow beyond that: the work, its checks and its landing are the hands' own, and what
// follows a landing (the merge mark, the release, a non-production deploy) are `keep_moving`'s delegated
// acts, which the card teaches.

import type { SupportWorkOrderRequest } from '@forge/contracts/support-case';
import { currentPatScope } from '../credentials/pat-scope.js';
import { memberMessage } from './channel-store.js';
import { issueOf } from './delegated-acts.js';
import { writerOfHandedMessage } from './delivery.js';
import { relayClosedRefusal } from './master-voice.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { knownThread, no } from './outcome.js';
import { delegationHeld, recordUnderDelegation } from './room-delegation.js';
import { roomSessionOf } from './room-session-config.js';
import type { RoomRow } from './store.js';
import { fileWorkOrder } from './work-order-store.js';

export type WorkOrderActInput = { action: 'work_order' } & SupportWorkOrderRequest;

export async function workOrderAct(
  room: RoomRow,
  input: WorkOrderActInput,
): Promise<OpsOutcome<unknown>> {
  const closed = await relayClosedRefusal(
    room,
    'a work order',
    'The master hears the request in the thread itself and does the work.',
  );
  if (closed) return closed;
  const terms = await roomSessionOf(room);
  if (!terms) {
    return no(
      'SUPPORT_MASTER_ASK_NOT_SERVED',
      '/action',
      'this room is not voiced by a room session (its binding carries no `roomSession`), so it orders no work: put the need in a case, support.case_say { title, body, thread, waitOn: { role: master } }',
    );
  }
  if (!terms.projects.includes(input.project)) {
    return no(
      'SUPPORT_MASTER_ASK_NOT_SERVED',
      '/project',
      `this room's session serves ${terms.projects.join(', ')}; ${input.project} is not one of them, so no work is ordered of it from here`,
    );
  }
  const held = await delegationHeld(room, 'fix_and_land');
  if (!held.ok) {
    const out = held.refusal;
    if (out.ok) return out;
    return {
      ok: false,
      refusals: out.refusals.map((r) => ({
        ...r,
        detail: `${r.detail} Meanwhile put the need in a case: support.case_say { title, body, thread, waitOn: { role: master } }`,
      })),
    };
  }
  const project = await namedProject(room, input.project);
  if (!project.ok) return project;
  if (project.value.id !== room.projectId) {
    return no(
      'SUPPORT_DELEGATION_NOT_GRANTED',
      '/project',
      `This room's delegation is on its own project's binding, so it covers no order for ${input.project}. Nothing was ordered`,
    );
  }
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) {
    return no(
      'SUPPORT_REFUSED',
      '/thread',
      `thread ${input.thread} is not one of this room's: name the thread the member asked in`,
    );
  }
  const turn = currentPatScope();
  if (!turn?.userId) throw new Error('support: a work order was filed with no session to file it');
  const writer = await writerOfHandedMessage(room.id, input.thread, input.message);
  const said = writer ? await memberMessage(room.id, input.message) : null;
  if (!writer || !said) {
    return no(
      'OPS_ASKER_MESSAGE_UNKNOWN',
      '/message',
      `message ${input.message} is no member's message of thread ${input.thread} in this turn's input; cite the member's message that asked, as \`message\` in what you were given. Nothing was ordered`,
    );
  }
  let issueId: string | null = null;
  if (input.issue) {
    const found = await issueOf(project.value.id, input.issue);
    if (!found.ok) return found;
    issueId = found.value.id;
  }
  const { order, already } = await fileWorkOrder({
    room,
    projectId: project.value.id,
    thread: input.thread,
    conversationId,
    message: input.message,
    messageText: said.text ?? '',
    askerKey: writer.key,
    askerLabel: writer.label,
    work: input.work,
    issueId,
  });
  if (issueId && !already) {
    await recordUnderDelegation({
      issueId,
      room,
      act: 'fix_and_land',
      actorId: turn.userId,
      message: { id: input.message, text: said.text ?? '' },
      note: held.delegation.note,
    });
  }
  return {
    ok: true,
    value: {
      order: order.id,
      project: input.project,
      status: order.status,
      already,
      next: already
        ? `This message already holds order ${order.id} (${order.status}); nothing new was filed. Its result reaches you as the next turn of this thread: end this turn with nothing posted.`
        : `The work is ordered of ${input.project}'s hands and kept until its result returns, which reaches you as the next turn of this thread, also if the session or the pane that serves it is replaced meanwhile. End this turn now with nothing posted; when the result comes, read what it says and, where the delegation names them, make the merge mark, the release and a non-production deploy with support.keep_moving, then tell the member once, in your own words.`,
    },
  };
}
