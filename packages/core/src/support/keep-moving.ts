// The acts that keep a project's work moving (ISS-1516, owner ruling 2026-12-02): wake the driver of
// the work with what is owed, hand it a decision the room made, place one where none lives while work
// waits, and put a held job back on the queue. Each is a tool the agent calls when it judges it right,
// refused by name where it is unsafe, and none reaches past what moves work: no spend, no irreversible
// act and no credential rides through it, and no production deploy (the acts a room's standing
// delegation opens, `delegated-acts.ts`, run their own existing doors and never reach production). A question only a person can settle is not
// this act's: it goes to the project's decider as a short choice, in a case waiting on the owner
// (`support.case_say`).

import {
  SUPPORT_DELEGATED_DOS,
  SUPPORT_KEEP_MOVING_DOS,
  type SupportKeepMovingRequest,
} from '@forge/contracts/support-system';
import { containsSecret } from '@forge/observability';
import { listCases } from '../cases/index.js';
import {
  projectOfJob,
  RESTART_NEVER_TYPES,
  restartStalledJob,
  resumeHeldJob,
} from '../jobs/index.js';
import { isRefusal } from '../lib/refusal.js';
import {
  readMasterOwedNow,
  readMasterStanding,
  readStandDown,
  standDownSaid,
} from '../masters/index.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { caseAct } from './case-act.js';
import { type DelegatedDo, delegatedAct } from './delegated-acts.js';
import { keepMovingTitle } from './keep-moving-title.js';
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
const REPORT = `Tell the thread, in your own voice, what you did and the outcome, once, when it is done (a person in a users' room hears nothing midway but a reaction, and one who asks where it stands gets one line of what is known or what they must do); ${NEVER_NAME_THE_HAND}, say sorry once at most and blame no one. Read support.system again before you give a result.`;

/**
 * Nudge the project's driver, or hand it a decision: said in the project's one open keep-moving case
 * where one stands (the driver takes it as a new message, and the owed count does not grow), else in a
 * new one waiting on its master, which wakes it at once and is read first.
 */
async function ask(
  room: RoomRow,
  input: SupportKeepMovingRequest,
  project: { id: string; slug: string },
  question: string,
) {
  const title = keepMovingTitle(project.slug);
  const standing = (await listCases(project.id, { states: ['open', 'waiting'] })).find(
    (c) => c.title === title,
  );
  const body = `In thread ${input.thread}: ${question}`;
  // a case already waiting on the master takes the message in its log: only that seat's say moves it
  const holds = standing?.waitingOn?.role === 'master';
  const wait = { waitOn: { role: 'master' as const } };
  const opened = await caseAct(
    room,
    standing
      ? {
          action: 'case_say',
          project: project.slug,
          thread: input.thread,
          case: standing.id,
          body,
          ...(holds ? {} : wait),
        }
      : { action: 'case_say', project: project.slug, thread: input.thread, title, body, ...wait },
  );
  if (!opened.ok) return opened;
  return {
    ok: true as const,
    value: {
      done: input.do,
      project: project.slug,
      case: standing ? standing.id : (opened.value as { id: string }).id,
      next: `Nothing was posted. ${
        holds
          ? 'Your message is in the case the driver of the work already holds, and it reads it first'
          : 'The driver of the work was woken now and takes this case before other work'
      }; read it with support.case_read. ${REPORT}`,
    },
  };
}

async function replaceDriver(project: { id: string; slug: string }): Promise<OpsOutcome<unknown>> {
  // an owner's stand-down is refused by name before anything is woken or queued: the box places none
  // while it stands, so a wake would leave an empty run behind and the work no nearer a driver
  const down = await readStandDown(project.id);
  if (down) {
    return no(
      'SUPPORT_MOVE_STOOD_DOWN',
      '/do',
      `${project.slug} is ${standDownSaid(down)}, so none is placed and no run was queued. Nothing was done. Put the choice to the project's decider with support.case_say waiting on the owner`,
    );
  }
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

/**
 * A dispatched job is sent again only where core's own standing reads its run stuck now (the one rule,
 * `runs/standing-stuck.ts`), never on the agent's say, and never a release's: each other case is
 * refused by name with what to do instead. The jobs module ends it and places the next attempt.
 */
async function restartStalled(
  input: SupportKeepMovingRequest,
  project: { id: string; slug: string },
  who: Asker,
  job: { type: string; cancellationRequested: boolean },
): Promise<OpsOutcome<unknown>> {
  if (RESTART_NEVER_TYPES.includes(job.type)) {
    return no(
      'SUPPORT_MOVE_RUN_IS_RELEASE',
      '/job',
      `${input.job} is a ${job.type} job, and a release's work is never sent again from chat: a deploy half made is not safe to run twice. Nothing was done. Say so, and put the question to the project's decider with support.case_say { title, body, thread, waitOn: { role: owner }, options, recommendation }`,
    );
  }
  if (job.cancellationRequested) {
    return no(
      'SUPPORT_MOVE_RUN_STOPPING',
      '/job',
      `${input.job} is already being stopped, so it is not sent again. Nothing was done. Read support.system again in a minute`,
    );
  }
  const live = await supportLive().listLiveRuns(project.id, 100);
  const run = live.items.find((r) => r.job?.id === input.job);
  if (!run) {
    return no(
      'SUPPORT_MOVE_RUN_NOT_LIVE',
      '/job',
      `${input.job} belongs to no live run of ${project.slug} now, so there is nothing to send again. Nothing was done; support.system lists the runs that stand still under stalls`,
    );
  }
  if (run.stuck.source !== 'stuck') {
    return no(
      'SUPPORT_MOVE_RUN_NOT_STUCK',
      '/job',
      `the run of ${input.job} does not read stuck now (${run.stuck.detail}), so it is not sent again: it is working, or waiting on something other than the box. Nothing was done. Nudge the project's driver with support.keep_moving { do: nudge, text } if you want it looked at`,
    );
  }
  return refusalsOf(() =>
    asAsker(who, project.id, async () => {
      const out = await restartStalledJob(input.job as string, {
        actorUserId: who.userId,
        reason: `the run stood still (${run.stuck.detail}) and was sent again at the room's word (message ${input.message} in thread ${input.thread})`,
      });
      return {
        ok: true as const,
        value: {
          done: 'redispatch',
          project: project.slug,
          job: out.jobId,
          restarted: true,
          retry: out.retry.scheduled
            ? 'the next attempt is queued on the same run'
            : `no next attempt was queued (${out.retry.reason ?? 'unknown'}); the work is held or its run closed: read support.system`,
          next: REPORT,
        },
      };
    }),
  );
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
  if (job.status === 'dispatched') return restartStalled(input, project, who, job);
  if (job.status !== 'held') {
    return no(
      'SUPPORT_MOVE_JOB_NOT_HELD',
      '/job',
      `${input.job} is ${job.status}, so there is nothing to put back: only a held job is put back, and a dispatched one whose run reads stuck is sent again. Nothing was done`,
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

const isDelegated = (d: SupportKeepMovingRequest['do']): d is DelegatedDo =>
  (SUPPORT_DELEGATED_DOS as readonly string[]).includes(d);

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
  if (isDelegated(input.do)) {
    return delegatedAct(room, { ...input, do: input.do, message: input.message }, project);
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
    input: {
      do: input.do,
      project: project.slug,
      ...(input.job ? { job: input.job } : {}),
      ...(input.issue ? { issue: input.issue } : {}),
      ...(input.issues ? { issues: input.issues } : {}),
      ...(input.target ? { target: input.target } : {}),
    },
    output: out.ok ? (out.value as object) : { refusals: out.refusals },
  });
  return out;
}

export { SUPPORT_KEEP_MOVING_DOS };
