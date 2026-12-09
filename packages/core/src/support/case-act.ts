// A room agent's acts in a case (ISS-1536 phase 2, REQ-110): it says in a case, reads one, and holds
// for the next message, as the room agent seat, on the same record every other face reads
// (`cases/`: the master, the owner and the orchestrator through `forge_cases`, the REST doors). Core
// composes no message and runs no step for the agent: what to say, and when to wait or resolve, is
// the card's teaching (`case-cards.ts`). Only kernel input is refused, by the case's own codes.
// Nothing here posts to the chat: the room hears the case's outcome from the agent's own reply.

import type { CaseRefusal } from '@forge/contracts/cases';
import type {
  SupportCaseReadRequest,
  SupportCaseSayRequest,
  SupportCaseWaitRequest,
} from '@forge/contracts/support-case';
import {
  type CaseActor,
  listCases,
  openCase,
  readCase,
  sayInCase,
  waitInCase,
} from '../cases/index.js';
import { linkedThreadsOf } from './case-threads.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { refusalsOf } from './ops-writes.js';
import { knownThread, no, threadUnknown } from './outcome.js';
import { asRoomAgent } from './reference-acts.js';
import { insertAction, type RoomRow } from './store.js';

export type CaseActInput =
  | ({ action: 'case_say' } & SupportCaseSayRequest)
  | ({ action: 'case_read' } & SupportCaseReadRequest)
  | ({ action: 'case_wait' } & SupportCaseWaitRequest);

type Answered = { ok: true; value: unknown } | { ok: false; refusals: CaseRefusal[] };

const answer = (out: Answered): OpsOutcome<unknown> => out;

/** A case the room agent opens seats the project's master, the owner (so it can be escalated) and the asker beside it. */
const OPENING_SEATS = [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }] as const;

/** `case_say`, `case_read` and `case_wait`: the room agent's three acts in a case. */
export async function caseAct(room: RoomRow, input: CaseActInput): Promise<OpsOutcome<unknown>> {
  const project = await namedProject(room, input.project);
  if (!project.ok) return project;
  const { id: projectId } = project.value;
  const actor: CaseActor = {
    userId: room.principalUserId,
    agency: 'agent',
    roomAgentFor: projectId,
  };
  return refusalsOf(() =>
    asRoomAgent(room, projectId, async () => {
      switch (input.action) {
        case 'case_say':
          return recordHandOn(room, input, await say(room, actor, projectId, input));
        case 'case_read':
          return read(actor, projectId, input);
        case 'case_wait':
          return answer(await waitInCase(actor, input.case, input.after));
      }
    }),
  );
}

async function say(
  room: RoomRow,
  actor: CaseActor,
  projectId: string,
  input: Extract<CaseActInput, { action: 'case_say' }>,
): Promise<OpsOutcome<unknown>> {
  if (input.case && input.title) {
    return no(
      'SUPPORT_REFUSED',
      '/title',
      'a title opens a new case, and this message names case ' +
        `${input.case}: leave the title out to say in it, or the case out to open a new one`,
    );
  }
  if (input.case) {
    const { action: _a, project: _p, thread: _th, case: caseId, title: _t, ...message } = input;
    // a thread named with an existing case LINKS it (the hand-on below): one the room does not hold is
    // refused by name, never linked in silence (ISS-1717)
    if (input.thread && !(await knownThread(room, input.thread)))
      return threadUnknown(input.thread);
    return answer(await sayInCase(actor, caseId, { as: 'room_agent', ...message }));
  }
  if (!input.title) {
    return no(
      'SUPPORT_REFUSED',
      '/case',
      'name the case to say in (`case`), or open a new one with its `title`: case_say { case, body } | case_say { title, body, thread, waitOn? }',
    );
  }
  // a case no thread asked from has nowhere to hand a master's answer back to: opening one silently was the
  // gap (ISS-1695), so the opening names the thread it arose in, and that thread is one a member wrote in
  if (!input.thread) {
    return no(
      'SUPPORT_REFUSED',
      '/thread',
      'a case opened from a room carries the thread the need arose in, so the master’s answer comes back to it: case_say { title, body, thread, waitOn? }',
    );
  }
  if (!(await knownThread(room, input.thread))) return threadUnknown(input.thread);
  if (input.resolve) {
    return no(
      'SUPPORT_REFUSED',
      '/resolve',
      'a case that is only being opened has no outcome yet: open it, and resolve it in a later message',
    );
  }
  return answer(
    await openCase(actor, projectId, {
      title: input.title,
      as: 'room_agent',
      message: input.body,
      seats: [...OPENING_SEATS],
      ...(input.waitOn ? { waitOn: input.waitOn } : {}),
      ...(input.options ? { options: input.options } : {}),
      ...(input.recommendation ? { recommendation: input.recommendation } : {}),
      ...(input.followUpAt ? { followUpAt: input.followUpAt } : {}),
    }),
  );
}

async function read(
  actor: CaseActor,
  projectId: string,
  input: Extract<CaseActInput, { action: 'case_read' }>,
): Promise<OpsOutcome<unknown>> {
  if (input.case) {
    const read = await readCase(actor, input.case, input.after ?? 0);
    if (!read.ok) return answer(read);
    // the timeline holds what members wrote in the threads linked to it, read from the threads
    return { ok: true, value: { ...read.value, threads: await linkedThreadsOf(input.case) } };
  }
  if (input.after !== undefined) {
    return no(
      'SUPPORT_REFUSED',
      '/after',
      '`after` keeps the messages of one case past a number: name the `case`, or leave `after` out to list the open cases',
    );
  }
  return {
    ok: true,
    value: { cases: await listCases(projectId, { states: ['open', 'waiting'] }) },
  };
}

/**
 * A case said from a room thread is recorded on that thread as the agent's hand-on, the way an ask of
 * a master was: the reply audit and the room's metrics read it as an act that landed somewhere else
 * (`dated-reads.ts:handedOn`). The case itself is the record of what was said; this keeps no copy.
 */
async function recordHandOn(
  room: RoomRow,
  input: Extract<CaseActInput, { action: 'case_say' }>,
  out: OpsOutcome<unknown>,
): Promise<OpsOutcome<unknown>> {
  if (!out.ok || !input.thread) return out;
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return out;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'operation',
    actorKind: 'session',
    tool: 'case_say',
    input: { ...(input.case ? { case: input.case } : { title: input.title }) },
    output: { case: (out.value as { id?: string } | null)?.id ?? input.case ?? null },
  });
  return out;
}
