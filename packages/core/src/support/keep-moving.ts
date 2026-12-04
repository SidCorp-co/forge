// The acts that keep a project's work moving (ISS-1516, owner ruling 2026-12-02): wake the driver of
// the work with what is owed, hand it a decision the room made, place one where none lives while work
// waits, and put a held job back on the queue. Each is a tool the agent calls when it judges it right,
// refused by name where it is unsafe, and none reaches past what moves work: no deploy, no spend, no
// irreversible act and no credential rides through it. A question only a person can settle is not
// this act's: it goes to the project's decider as a short choice, in a case waiting on the owner
// (`support.case_say`).

import {
  SUPPORT_KEEP_MOVING_DOS,
  type SupportKeepMovingRequest,
} from '@forge/contracts/support-system';
import { containsSecret } from '@forge/observability';
import { projectOfJob, resumeHeldJob } from '../jobs/index.js';
import { isRefusal } from '../lib/refusal.js';
import { readMasterOwedNow, readMasterStanding } from '../masters/index.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { caseAct } from './case-act.js';
import { supportLive } from './live-ports.js';
import { type Asker, askerOf } from './ops-asker.js';
import { namedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { asAsker, refusalsOf } from './ops-writes.js';
import { knownThread, no, threadUnknown } from './outcome.js';
import { NEVER_NAME_THE_HAND } from './room-voice.js';
import { insertAction, type RoomRow } from './store.js';

export type KeepMovingActInput = { action: 'keep_moving' } & SupportKeepMovingRequest;

/** The line every hand-over ends with: what a decision of the room is not (ISS-1516 boundaries). */
export const NOT_A_GO =
  'This is not the decider’s go for a production deploy, an irreversible act or any spend, and holds no credential: those stay with the decider.';

/** What the agent is told once an act was made, so it reports the state and not the hand. */
const REPORT = `Tell the thread, in your own voice, the state the work is in, what you did and when the next result comes; ${NEVER_NAME_THE_HAND}, say sorry once at most and blame no one. Read support.system again before you give a result.`;

/** Nudge the project's driver, or hand it a decision: one case waiting on its master, which wakes it at once and is read first. */
async function ask(
  room: RoomRow,
  input: SupportKeepMovingRequest,
  project: { slug: string },
  question: string,
) {
  const opened = await caseAct(room, {
    action: 'case_say',
    project: project.slug,
    title: `Keep ${project.slug}'s work moving`,
    body: `In thread ${input.thread}: ${question}`,
    waitOn: { role: 'master' },
  });
  if (!opened.ok) return opened;
  return {
    ok: true as const,
    value: {
      done: input.do,
      project: project.slug,
      case: (opened.value as { id: string }).id,
      next: `Nothing was posted. The driver of the work was woken now and takes this case before other work; read it with support.case_read. ${REPORT}`,
    },
  };
}

async function replaceDriver(project: { id: string; slug: string }): Promise<OpsOutcome<unknown>> {
  const standing = await readMasterStanding(project.id);
  if (standing.state !== 'none' && standing.state !== 'silent') {
    return no(
      'SUPPORT_MOVE_MASTER_SERVES',
      '/do',
      `${project.slug}'s work is driven now (${standing.state}${standing.since ? `, since ${standing.since}` : ''}), so none is placed. Nothing was done. If it stands still, nudge it with support.keep_moving { do: nudge, text }`,
    );
  }
  let work: { admissible: number; owed: number };
  try {
    work = (await readMasterOwedNow(project.id)).work;
  } catch (err) {
    if (isRefusal(err)) return { ok: false, refusals: [...err.refusals] };
    throw err;
  }
  if (work.admissible + work.owed === 0) {
    return no(
      'SUPPORT_MOVE_NOTHING_ADMISSIBLE',
      '/do',
      `${project.slug} has no work ready to take and none owed an act, so nothing is placed. Nothing was done`,
    );
  }
  const woke = await supportLive().wakeProjectMasters(project.id);
  if (woke.delivered === 0) {
    return no(
      'SUPPORT_MOVE_NO_BOX',
      '/do',
      `${woke.boxes} machine(s) are bound to ${project.slug} and none heard the wake, so nothing is placed. Nothing was done. Say so; the next read of support.system shows when one is back`,
    );
  }
  return {
    ok: true,
    value: {
      done: 'replace_master',
      project: project.slug,
      woke: woke.delivered,
      waiting: { admissible: work.admissible, owed: work.owed },
      next: `A new one is placed while this work waits; it takes a few minutes. ${REPORT}`,
    },
  };
}

async function putBack(
  input: SupportKeepMovingRequest,
  project: { id: string; slug: string },
  who: Asker,
): Promise<OpsOutcome<unknown>> {
  const job = await projectOfJob(input.job as string);
  if (!job || job.projectId !== project.id) {
    return no(
      'SUPPORT_MOVE_JOB_UNKNOWN',
      '/job',
      `${input.job} is no job of ${project.slug}; support.system lists the held ones under held. Nothing was done`,
    );
  }
  if (job.status !== 'held') {
    return no(
      'SUPPORT_MOVE_JOB_NOT_HELD',
      '/job',
      `${input.job} is ${job.status}, not held, so there is nothing to put back. Nothing was done`,
    );
  }
  return refusalsOf(() =>
    asAsker(who, project.id, async () => {
      const back = await resumeHeldJob(input.job as string, {
        actorUserId: who.userId,
        actor: { type: 'user', id: who.userId, agency: 'agent' },
        reason: `put back at the room's word (message ${input.message} in thread ${input.thread})`,
        source: 'mcp',
      });
      return {
        ok: true as const,
        value: { done: 'redispatch', project: project.slug, job: back.jobId, next: REPORT },
      };
    }),
  );
}

/** Whether the member who decided or asked may write to the project, as their own click would be asked. */
function mayWrite(who: Asker, project: { id: string }, why: string): Promise<OpsOutcome<true>> {
  return refusalsOf(() =>
    asAsker(who, project.id, async () => {
      await requireCan(actorFor(who.userId), 'project.write', projectResource(project.id), why);
      return { ok: true as const, value: true as const };
    }),
  );
}

/** The act the agent named, made or refused by name. */
async function make(
  room: RoomRow,
  input: SupportKeepMovingRequest,
  project: { id: string; slug: string },
): Promise<OpsOutcome<unknown>> {
  // a password or key is never sent through chat, nor carried on to anyone from it
  if (input.text !== undefined && containsSecret(input.text)) {
    return no(
      'SUPPORT_MOVE_CREDENTIAL',
      '/text',
      'the text carries a password, key or token, which is never sent or carried on from chat. Say what to do without it; a person who must give one gets support.secret_link. Nothing was done',
    );
  }
  if (input.do === 'replace_master') return replaceDriver(project);
  if (input.do === 'nudge') {
    return ask(room, input, project, `Keep this work moving: ${input.text}`);
  }
  // the member's message that decided or asked: its writer must be allowed to write to the project
  const who = await askerOf(room, input.thread, input.message as string, 'project.write');
  if (!who.ok) return who;
  const may = await mayWrite(who.value, project, 'deciding for the project’s work');
  if (!may.ok) return may;
  if (input.do === 'redispatch') return putBack(input, project, who.value);
  return ask(
    room,
    input,
    project,
    `A decision the room made, by ${who.value.label ?? who.value.key} in the thread: ${input.text} ${NOT_A_GO}`,
  );
}

/** Make the act the agent named, and record it, a refusal too. */
export async function keepMoving(
  room: RoomRow,
  input: SupportKeepMovingRequest,
): Promise<OpsOutcome<unknown>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const found = await namedProject(room, input.project);
  if (!found.ok) return found;
  const project = found.value;
  const out = await make(room, input, project);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: out.ok ? 'operation' : 'refused',
    actorKind: 'session',
    tool: 'keep_moving',
    input: { do: input.do, project: project.slug, ...(input.job ? { job: input.job } : {}) },
    output: out.ok ? (out.value as object) : { refusals: out.refusals },
  });
  return out;
}

export { SUPPORT_KEEP_MOVING_DOS };
