// Work that stands still (ISS-1516, owner ruling 2026-12-02): a room agent is handed it before anyone
// asks, acts on it first and reports in the thread after. Core computes no second detector: it reads
// what it already holds, each by its own rule: what the project's driver owes against the state it is
// in (`masters/read.ts`, `masters/owed-read.ts`), a run its own standing calls stuck (`runs/read.ts`),
// a case waiting on the driver's seat that has stood past a bound (`cases/owed.ts`) and a held job nobody put back
// (`jobs/held-read.ts`). A work state is a standing only where it is older than `SUPPORT_STALL_MINUTES`.

import { SUPPORT_STALL_MINUTES } from '@forge/contracts/support-system';
import { casesOwedMaster } from '../cases/index.js';
import { listHeldJobs } from '../jobs/index.js';
import { logger } from '../lib/logger.js';
import {
  readMasterOwedNow,
  readMasterStanding,
  readStandDown,
  standDownSaid,
} from '../masters/index.js';
import { limitHoldsEveryBuilder } from '../runners/index.js';
import { isKeepMovingTitle } from './keep-moving-title.js';
import { supportLive } from './live-ports.js';
import { namedOwed } from './owed-named.js';
import { NEVER_NAME_THE_HAND } from './room-voice.js';
import type { ActionRow, RoomRow } from './store.js';

export const STALL_KINDS = [
  'driver_idle',
  'driver_blocked',
  'driver_gone',
  'stood_down',
  'run_stuck',
  'case_unanswered',
  'job_held',
] as const;
export type StallKind = (typeof STALL_KINDS)[number];

/** The act to make first for each kind, as the room agent is taught it. */
export const STALL_FIRST: Readonly<Record<StallKind, string>> = {
  driver_idle:
    'support.keep_moving { do: nudge, text } naming what is owed, as `system` lists it under owes',
  driver_blocked:
    'what it waits on is a person: put a short choice with your recommendation to the project’s decider (support.case_say waiting on the owner, with options, then support.ask_owner for that case), never leave it unasked',
  driver_gone:
    'support.keep_moving { do: replace_master } while work waits; it refuses by name where none does',
  stood_down:
    'put the choice to the project’s decider as a short choice with your recommendation (support.case_say waiting on the owner, with options, then support.ask_owner for that case): lift the stand-down, or leave the work waiting; support.keep_moving { do: replace_master } is refused by name while it is stood down',
  run_stuck:
    'support.keep_moving { do: nudge, text } naming the work that stands still; where a job is listed beside it, support.keep_moving { do: redispatch, job, message } sends that run again (refused by name for a release, or a run that reads working)',
  case_unanswered: 'support.keep_moving { do: nudge, text } repeating what is still needed',
  job_held: 'support.keep_moving { do: redispatch, job, message } with the job `system` lists',
};

export interface Stall {
  kind: StallKind;
  /** When it began to stand still. */
  since: string;
  minutes: number;
  /** What stands, in plain words and never whose it is. */
  what: string;
  first: string;
}

const minutesSince = (iso: string, now: Date) =>
  Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);

/** A stall of `kind` standing since `since`, or none while it has stood less than the threshold. */
function standing(
  kind: StallKind,
  since: string | null,
  what: string,
  now: Date,
  first: string = STALL_FIRST[kind],
): Stall[] {
  if (!since) return [];
  const minutes = minutesSince(since, now);
  return minutes >= SUPPORT_STALL_MINUTES ? [{ kind, since, minutes, what, first }] : [];
}

/** The states a stand-down explains: no driver runs, or one left undriven stands idle. */
const STOOD_DOWN_STATES: ReadonlySet<string> = new Set(['none', 'silent', 'idle']);

const driverKind = {
  idle: 'driver_idle',
  waiting_person: 'driver_blocked',
  silent: 'driver_gone',
  none: 'driver_gone',
} as const;

/** Whether the work moves now: its driver runs a pass, or a live run of the project is not stuck. */
async function workMoves(projectId: string): Promise<boolean> {
  const { state } = await readMasterStanding(projectId);
  if (state === 'in_pass' || state === 'busy' || state === 'runs_out') return true;
  const live = await supportLive().listLiveRuns(projectId, 50);
  return live.items.some((r) => r.stuck.source !== 'stuck');
}

/**
 * What stands still on the project now, longest first. Each part is read on its own: one that cannot
 * be read is logged and left out, since a stall check never fails the turn it rides on, and the
 * `system` read names every part it could not make.
 */
export async function stallsOf(projectId: string, now: Date = new Date()): Promise<Stall[]> {
  const out: Stall[] = [];
  const part = async (name: string, read: () => Promise<Stall[]>) => {
    try {
      out.push(...(await read()));
    } catch (err) {
      logger.warn({ err, projectId, part: name }, 'support: a stall check could not be read');
    }
  };
  await part('driver', async () => {
    const standingNow = await readMasterStanding(projectId);
    // an owner's stand-down is the cause where no driver runs, and not a driver that went missing
    // (ISS-1639): none is placed until it is lifted, so no act of the room's places one
    const down = STOOD_DOWN_STATES.has(standingNow.state) ? await readStandDown(projectId) : null;
    const kind = down ? 'stood_down' : driverKind[standingNow.state as keyof typeof driverKind];
    if (!kind) return [];
    if (kind === 'driver_idle' && (await limitHoldsEveryBuilder(projectId, now))) return [];
    // work waits on a driver only where core counts some admissible or owed to it, and an idle driver's
    // owed act is counted only where `system` names it (`owed-named.ts`): a stall over acts nobody can name has
    // nothing for the room agent to nudge (ISS-1590), and the nudge's own case is no act it counts
    const { work, waits } = await namedOwed(projectId, now);
    const owed = kind === 'driver_idle' ? waits.filter((w) => !('nudge' in w)).length : work.owed;
    if (work.admissible + owed === 0) return [];
    const waiting = `${work.admissible} items ready to take and ${owed} owed an act`;
    return standing(
      kind,
      down ? down.at : (standingNow.since ?? standingNow.lastPass?.endedAt ?? null),
      down ? `${waiting}, and its driver is stood down` : waiting,
      now,
      down
        ? `${STALL_FIRST.stood_down}; it was ${standDownSaid(down)}`
        : STALL_FIRST[kind as StallKind],
    );
  });
  await part('runs', async () => {
    const list = await supportLive().listLiveRuns(projectId, 50);
    return list.items.flatMap((r) =>
      r.stuck.source === 'stuck'
        ? standing(
            'run_stuck',
            r.stuck.since,
            `${r.issue?.key ?? 'a build'} makes no progress`,
            now,
            r.job && r.job.status === 'dispatched'
              ? `${STALL_FIRST.run_stuck}; its job is ${r.job.id}`
              : STALL_FIRST.run_stuck,
          )
        : [],
    );
  });
  await part('cases', async () => {
    // a case left unanswered while the work itself moves is not a stall: its act would be one more
    // nudge, said into the same case, and the loop would repeat (FB-924, FB-925)
    if (await workMoves(projectId)) return [];
    // a keep-moving case whose subject is done is no stall: the project owes nothing now, so the nudge
    // has nothing left to ask for, and its opener withdraws it (ISS-1587, FB-930)
    const owes = (await readMasterOwedNow(projectId)).work;
    const subjectDone = owes.admissible + owes.owed === 0;
    const oldest = (await casesOwedMaster(projectId, now))
      .filter((c) => c.why === 'waiting' && !(subjectDone && isKeepMovingTitle(c.title)))
      .sort((a, b) => b.sinceMs - a.sinceMs)[0];
    return oldest
      ? standing(
          'case_unanswered',
          new Date(now.getTime() - oldest.sinceMs).toISOString(),
          'a case made for the work still waits on its driver',
          now,
        )
      : [];
  });
  await part('held', async () =>
    (await listHeldJobs(projectId))
      .filter((j) => !j.releasesItself)
      .flatMap((j) => standing('job_held', j.since, 'work is held and waits to be put back', now)),
  );
  return out.sort((a, b) => b.minutes - a.minutes);
}

/** How long a read of the stalls stands before a turn asks for it again, in the background. */
const FRESH_MS = 2 * 60_000;
const known = new Map<string, { at: number; stalls: Stall[] }>();
const refreshing = new Set<string>();

/** Read the project's stalls now and keep them for the turns that follow. */
export async function refreshStalls(projectId: string, now: Date = new Date()): Promise<Stall[]> {
  const stalls = await stallsOf(projectId, now);
  known.set(projectId, { at: now.getTime(), stalls });
  return stalls;
}

/** Forget what is kept: a test's fresh start. */
export function forgetStalls(): void {
  known.clear();
}

/**
 * The stalls last read for the project, at once: a turn never waits on the read, which takes a few
 * hundred milliseconds and moves where a message lands in a running turn. One older than `FRESH_MS`,
 * or none, is read again in the background, so the turn after it is handed what stands now.
 */
export function knownStalls(projectId: string, now: number = Date.now()): Stall[] {
  const held = known.get(projectId);
  if ((!held || now - held.at > FRESH_MS) && !refreshing.has(projectId)) {
    refreshing.add(projectId);
    void refreshStalls(projectId)
      .catch((err) => logger.warn({ err, projectId }, 'support: the stalls could not be read'))
      .finally(() => refreshing.delete(projectId));
  }
  return held?.stalls ?? [];
}

/** The note a turn is handed beside a member's message while work stands still, or null while none does. */
export function stallNoteOf(
  room: Pick<RoomRow, 'projectId'>,
  rows: readonly Pick<ActionRow, 'actorKind' | 'thread'>[],
): { thread: string; note: string } | null {
  const last = rows.filter((r) => r.actorKind === 'member').at(-1);
  if (!last) return null;
  const stalls = knownStalls(room.projectId);
  if (stalls.length === 0) return null;
  const lines = stalls.map((s, i) => `${i + 1}. ${s.what}, ${s.minutes} minutes: ${s.first}`);
  return {
    thread: last.thread,
    note: `Work on this project has made no progress for ${SUPPORT_STALL_MINUTES} minutes or more.\n${lines.join('\n')}\nAct first with what each line names, read support.system again, then tell the thread once, in your own voice: what you did and the outcome, once, when it is done (a person in a users' room hears nothing midway but a reaction, and one who asks where it stands gets one line of what is known or what they must do); ${NEVER_NAME_THE_HAND}.`,
  };
}
