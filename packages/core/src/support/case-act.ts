// A room agent's acts in a case (ISS-1536 phase 2, REQ-110): it says in a case, reads one, and holds
// for the next message, as the room agent seat, on the same record every other face reads
// (`cases/`: the master, the owner and the orchestrator through `forge_cases`, the REST doors). Core
// composes no message and runs no step for the agent: what to say, and when to wait or resolve, is
// the card's teaching (`case-cards.ts`). Only kernel input is refused, by the case's own codes.
// Nothing here posts to the chat: the room hears the case's outcome from the agent's own reply.

import type { CaseRefusal, CaseRoomMessage, OpenCaseRequest } from '@forge/contracts/cases';
import type {
  SupportCaseReadRequest,
  SupportCaseSayRequest,
  SupportCaseWaitRequest,
} from '@forge/contracts/support-case';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  type CaseActor,
  listCases,
  openCase,
  projectsOfCaseId,
  readCase,
  sayInCase,
  waitInCase,
} from '../cases/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { findProjectSlugs } from '../projects/index.js';
import { linkedThreadsOf } from './case-threads.js';
import { namedProject, peerProjectsOf, peerReadRoomRefusal, readableProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { refusalsOf } from './ops-writes.js';
import { no, threadUnknown } from './outcome.js';
import { type OwnerWord, ownerWordRefusal, recordOwnerWord } from './owner-word-cited.js';
import { owedBy, ownersCitedMessage, questionUnknown } from './question-task.js';
import { asRoomAgent } from './reference-acts.js';
import { isQuestionThread } from './rules.js';
import { insertAction, type RoomRow } from './store.js';
import { actingThread, projectSlugsOfRecordedThreads, projectThreadOfRoom } from './thread.js';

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
  // a read may name an ecosystem peer of the home project (ISS-1786); no other act reaches one
  const project =
    input.action === 'case_read' && input.project
      ? await readableProject(room, input.project)
      : await namedProject(room, input.project);
  if (!project.ok) return project;
  const { id: projectId } = project.value;
  const peer = 'peer' in project.value && project.value.peer === true;
  const actor: CaseActor = {
    userId: room.principalUserId,
    agency: 'agent',
    roomAgentFor: peer ? room.projectId : projectId,
  };
  return refusalsOf(() =>
    asRoomAgent(room, projectId, async () => {
      switch (input.action) {
        case 'case_say':
          return recordHandOn(room, input, await say(room, actor, projectId, input));
        case 'case_read':
          return read(room, actor, projectId, input);
        case 'case_wait':
          return answer(await waitInCase(actor, input.case, input.after));
      }
    }),
  );
}

async function threadOfSay(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<OpsOutcome<string>> {
  const conversationId = await actingThread(room, thread);
  if (!conversationId) {
    return isQuestionThread(thread) ? questionUnknown(thread) : threadUnknown(thread);
  }
  const other = await ownerOfThreadInSharedRoom(room, thread, projectId);
  if (other) return other;
  return { ok: true, value: conversationId };
}

/**
 * A shared operations room (`scope: forge`) holds one thread per project, recorded on its binding
 * (`thread.ts:projectSlugsOfRecordedThreads`): a case of one project naming another project's thread would
 * post its master's answer in the wrong project's thread (ISS-1981). Refused by name, with the thread
 * the case's own project records. A thread the binding records for no project stays acceptable (a
 * member's question thread), and any other room has no such records.
 */
async function ownerOfThreadInSharedRoom(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<OpsOutcome<string> | null> {
  if (room.kind !== 'operations' || room.scope !== 'forge') return null;
  const recorded = (await projectSlugsOfRecordedThreads(room)).get(thread);
  if (!recorded || recorded.length === 0) return null;
  const slugs = await findProjectSlugs([projectId]);
  const own = slugs.get(projectId) ?? projectId;
  // a thread two projects record is each one's: the case of either is at home there (ISS-2193)
  if (recorded.includes(own)) return null;
  const recordedFor = recorded.join(' and ');
  const ownThread = await projectThreadOfRoom(room, projectId);
  return no(
    'SUPPORT_THREAD_OF_ANOTHER_PROJECT',
    '/thread',
    `thread ${thread} is ${recordedFor}'s thread of this shared room, and this case is ${own}'s: ${
      ownThread
        ? `name ${own}'s own thread ${ownThread} as \`thread\``
        : `${own} records no thread here, so name one its members wrote in (support.project says which)`
    }`,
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
    const {
      action: _a,
      project: _p,
      thread: _th,
      case: caseId,
      title: _t,
      ownerMessage,
      ...message
    } = input;
    // a thread named with an existing case LINKS it (the hand-on below): one the room does not hold is
    // refused by name, never linked in silence (ISS-1717)
    if (input.thread) {
      const held = await threadOfSay(room, input.thread, projectId);
      if (!held.ok) return held;
    }
    const toMaster = await masterWaitFor(actor, caseId, message);
    const ownerWord = await ownersWordIn(room, projectId, caseId, input.thread, ownerMessage);
    if (ownerWord.ok) {
      const fresh = await ownerWordRefusal(caseId, ownerWord.word);
      if (!fresh.ok) return fresh;
    }
    const said = await sayInCase(
      actor,
      caseId,
      { as: 'room_agent', ...message, ...toMaster },
      ownerWord,
    );
    if (said.ok && ownerWord.ok) await recordOwnerWord(room, caseId, ownerWord.word);
    return answer(said);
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
  const held = await threadOfSay(room, input.thread, projectId);
  if (!held.ok) return held;
  if (input.withdraw) {
    return no(
      'SUPPORT_REFUSED',
      '/withdraw',
      'a case that is only being opened has no wait yet to withdraw: name the case with `case`',
    );
  }
  if (input.resolve) {
    return no(
      'SUPPORT_REFUSED',
      '/resolve',
      'a case that is only being opened has no outcome yet: open it, and resolve it in a later message',
    );
  }
  const origin = await originIn(room, input.thread);
  const req: OpenCaseRequest = {
    title: input.title,
    as: 'room_agent',
    message: input.body,
    seats: [...OPENING_SEATS],
    // an ask that names no wait and no follow-up waits on the master: left open it is owed to no seat, so
    // core counts nothing for the master and withholds it (ISS-1817)
    ...(input.waitOn
      ? { waitOn: input.waitOn }
      : input.followUpAt
        ? {}
        : { waitOn: { role: 'master' as const } }),
    ...(input.options ? { options: input.options } : {}),
    ...(input.recommendation ? { recommendation: input.recommendation } : {}),
    ...(input.followUpAt ? { followUpAt: input.followUpAt } : {}),
  };
  return answer(await openCase(actor, projectId, req, origin));
}

/** The newest message a member wrote to the agent in `thread`: what a case opened there came from. */
async function originIn(room: RoomRow, thread: string): Promise<CaseRoomMessage | undefined> {
  const [said] = await db
    .select({ message: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.input} ->> 'bot' IS NULL`,
        sql`${supportActions.input} ->> 'context' IS NULL`,
        sql`${supportActions.input} ->> 'editOf' IS NULL`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return said?.message ? { rid: room.rid, thread, message: said.message } : undefined;
}

/**
 * The threads that are the case's own: those an earlier `case_say` linked, and those of the
 * technical channel where the case was put to the owner, by an ask naming it or by the sweep that
 * surfaced its wait there (`owner-wait-surface.ts`), where his answer is written.
 */
async function threadsOfCase(caseId: string): Promise<Set<string>> {
  const threads = new Set((await linkedThreadsOf(caseId)).map((t) => t.thread));
  const asked = await db
    .select({ thread: sql<string | null>`${supportActions.output} ->> 'thread'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, 'ask_owner'),
        sql`${supportActions.input} ->> 'caseId' = ${caseId}`,
      ),
    );
  const surfaced = await db
    .select({ thread: supportActions.thread })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.tool, 'owner_wait_surface'),
        sql`${supportActions.input} ->> 'wait' LIKE ${`%${caseId}%`}`,
      ),
    );
  for (const t of asked) if (t.thread) threads.add(t.thread);
  for (const t of surfaced) threads.add(t.thread);
  return threads;
}

/**
 * Whether the message the agent cites is the owner's own, written in one of the case's threads (the
 * thread this say names, or one an earlier `case_say` linked): the evidence the case's guard reads to
 * let a say take the case off his seat (ISS-1853). The owner is the chat account the room's binding
 * names, as `answer_question` reads it. Never refused here: where it does not hold, the case refuses
 * the move by its own code, naming what is missing.
 */
async function ownersWordIn(
  room: RoomRow,
  projectId: string,
  caseId: string,
  thread: string | undefined,
  id: string | undefined,
): Promise<{ ok: true; word: OwnerWord } | { ok: false; gap: string }> {
  if (!id) {
    return {
      ok: false,
      gap: 'no owner message was cited; pass ownerMessage with the id of his own message in the case thread',
    };
  }
  const cited = await ownersCitedMessage(room, await owedBy(room, projectId), id);
  if (!cited.ok) return { ok: false, gap: cited.refusals.map((r) => r.detail).join('; ') };
  if (cited.value.byWait) {
    return {
      ok: false,
      gap: `the binding names no owner, so ${id} cannot be shown to be his; name his chat account as ${room.kind === 'operations' ? "operations.owner on the room's binding" : 'grants.owner'} first`,
    };
  }
  const threads = await threadsOfCase(caseId);
  if (thread) threads.add(thread);
  if (!threads.has(cited.value.thread)) {
    return {
      ok: false,
      gap: `${id} was written in thread ${cited.value.thread}, which is no thread of this case; cite his message in a thread this case is linked to, or name that thread with this say`,
    };
  }
  return { ok: true, word: { id, at: cited.value.at, thread: cited.value.thread } };
}

/**
 * A message into an existing case that names no wait, no follow-up and no resolve leaves the case
 * owed to no seat, the same gap an opening ask had (ISS-1817): the master is withheld and the round
 * waits for a person to ask. The room agent's say then waits on the master, where the master sits on
 * the case and the case is not already on a seat that holds it (the master's own wait, or the owner's
 * decision, which an agent's say never takes from him). A say that is only added to the log of a case
 * waiting on the owner stays a log add; a case with no master seat is left to the case's own rules.
 */
async function masterWaitFor(
  actor: CaseActor,
  caseId: string,
  message: { waitOn?: unknown; followUpAt?: unknown; resolve?: unknown; withdraw?: unknown },
): Promise<{ waitOn: { role: 'master' } } | Record<string, never>> {
  if (message.waitOn || message.followUpAt || message.resolve || message.withdraw) return {};
  const read = await readCase(actor, caseId, 2_000_000_000);
  if (!read.ok) return {};
  const c = read.value as {
    state: string;
    waitingOn: { role: string } | null;
    participants: { role: string }[];
  };
  if (c.state === 'resolved') return {};
  if (c.waitingOn && c.waitingOn.role !== 'room_agent') return {};
  if (!c.participants.some((p) => p.role === 'master')) return {};
  return { waitOn: { role: 'master' } };
}

async function read(
  room: RoomRow,
  actor: CaseActor,
  projectId: string,
  input: Extract<CaseActInput, { action: 'case_read' }>,
): Promise<OpsOutcome<unknown>> {
  if (input.case) {
    let read = await readCase(actor, input.case, input.after ?? 0);
    if (!read.ok) {
      const viaPeer = await peerCaseRead(room, actor, input.case, input.after ?? 0);
      if (viaPeer && !viaPeer.ok) return viaPeer as OpsOutcome<unknown>;
      if (!viaPeer) return answer(read);
      read = viaPeer;
    }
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
 * A case no seat of the room's own project reaches, read as an ecosystem peer's (ISS-1786): read only
 * (`peerReadFor` is `caseReader`'s alone, `holdsSeat` ignores it), refused by name in a room outsiders
 * read, and null where the case is no peer's, so it reads as absent as any unreadable case does.
 */
async function peerCaseRead(
  room: RoomRow,
  actor: CaseActor,
  caseId: string,
  after: number,
): Promise<Awaited<ReturnType<typeof readCase>> | OpsOutcome<never> | null> {
  const reaches = await projectsOfCaseId(caseId);
  if (!reaches) return null;
  const peers = (await peerProjectsOf(room)).filter((p) => reaches.includes(p.id));
  if (peers.length === 0) return null;
  const closed = await peerReadRoomRefusal(room, `case ${caseId}`);
  if (closed) return closed;
  return readCase({ ...actor, peerReadFor: peers.map((p) => p.id) }, caseId, after);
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
  // the say already passed `threadOfSay`; only the conversation the hand-on is recorded on is read here
  const conversationId = await actingThread(room, input.thread);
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
