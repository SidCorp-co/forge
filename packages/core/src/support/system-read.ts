// The live state of a project's work, read fresh for a room's agent (ISS-1516, owner ruling
// 2026-12-02: the agent sees what the orchestrator sees). One read composes what core already holds,
// each part by its own service and none from an earlier turn: what drives the work and what it owes,
// the live runs and their steps, the built branches not yet landed with their check results, the
// release ledger and the latest deployment, errors on the live app, and what stands still. A part that
// cannot be read is named in `unread` with why, never left out in silence and never answered stale.
// What a record's words name an internal hand is made plain on the way (`room-read-words.ts`), and the
// agent is told how to say it: what was done and the outcome, once, when it is done.

import type { MasterState } from '@forge/contracts/master-standing';
import { SUPPORT_STALL_MINUTES, type SupportSystemRequest } from '@forge/contracts/support-system';
import { casesOwedMaster } from '../cases/index.js';
import { readProjectSentryIssues, sentryReadTargets } from '../integrations/sentry/index.js';
import { listUnlandedWork } from '../issues/index.js';
import { listHeldJobs } from '../jobs/index.js';
import { isRefusal } from '../lib/refusal.js';
import { readMasterStanding, readStandDown } from '../masters/index.js';
import { deploymentRecord, readableDeployTargets, readDeployment } from './ability-acts.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { supportLive } from './live-ports.js';
import { keyOf, releasesRead } from './ops-reads.js';
import { namedProject, type ScopedProject } from './ops-scope.js';
import type { OpsOutcome } from './ops-types.js';
import { namedOwed } from './owed-named.js';
import { plainWords, titleWords } from './room-read-words.js';
import { NEVER_NAME_THE_HAND } from './room-voice.js';
import { stallsOf } from './stall.js';
import type { RoomRow } from './store.js';

/** How the project's driver reads to a person: it runs, waits for work, is blocked on someone, or is gone. */
const LIVENESS: Readonly<
  Record<MasterState, 'running' | 'idle' | 'blocked' | 'gone' | 'stood_down'>
> = {
  in_pass: 'running',
  busy: 'running',
  runs_out: 'running',
  idle: 'idle',
  waiting_person: 'blocked',
  silent: 'gone',
  none: 'gone',
};

/** How many of a list the read carries. */
const MOST = 20;
const WHY_CHARS = 300;

const minutesSince = (iso: string | null, now: Date) =>
  iso ? Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000)) : null;

/** Why a part could not be read, in a line: a refusal's own detail, else the error's message, cut. */
function whyOf(err: unknown): string {
  const text = isRefusal(err)
    ? err.refusals.map((r) => r.detail).join('; ')
    : err instanceof Error
      ? err.message
      : String(err);
  return text.length > WHY_CHARS ? `${text.slice(0, WHY_CHARS)}…` : text;
}

interface Unread {
  part: string;
  why: string;
}

async function driverPart(projectId: string, now: Date) {
  const standing = await readMasterStanding(projectId);
  const named = await namedOwed(projectId, now).then(
    (r) => ({ ok: r }) as const,
    (err: unknown) => ({ err }) as const,
  );
  const cases = 'ok' in named ? named.ok.cases : await casesOwedMaster(projectId, now);
  const owes =
    'ok' in named
      ? {
          admissible: named.ok.work.admissible,
          owed: named.ok.work.owed,
          liveChecks: named.ok.work.liveChecks,
          waits: named.ok.waits.slice(0, MOST).map(({ on, act }) => ({ on, act })),
        }
      : { unread: whyOf(named.err) };
  // an owner's stand-down is why nothing drives the work: it reads stood_down, never gone, so no
  // room agent alarms anyone or asks for a replacement (ISS-1639)
  const down =
    standing.state === 'none' || standing.state === 'silent' || standing.state === 'idle'
      ? await readStandDown(projectId)
      : null;
  return {
    liveness: down ? ('stood_down' as const) : LIVENESS[standing.state],
    standDown: down ? { by: down.by, since: down.at, why: down.why } : null,
    state: standing.state,
    since: standing.since,
    minutes: minutesSince(standing.since, now),
    // a stopped prompt says only that a person must answer it: its words are never handed on
    blockedOn: standing.waitingOn
      ? { kind: 'a prompt only a person can answer', since: standing.waitingOn.since }
      : null,
    passIssue: standing.pass?.issueKey ?? null,
    lastBeatAt: standing.lastBeatAt,
    owes,
    // the cases waiting on its master seat, and those among them whose follow-up time has passed
    cases: {
      waiting: cases.filter((c) => c.why === 'waiting').length,
      followUpDue: cases.filter((c) => c.due).length,
    },
  };
}

async function runsPart(project: ScopedProject, now: Date) {
  const list = await supportLive().listLiveRuns(project.id, MOST);
  return {
    live: list.counts.live,
    runs: list.items.map((r) => ({
      issue: r.issue?.key ?? null,
      title: r.issue ? titleWords(r.issue.title, 'issue') : null,
      state: r.state,
      step: r.step.step,
      since: r.since,
      minutes: minutesSince(r.since, now),
      stuck:
        r.stuck.source === 'stuck'
          ? { since: r.stuck.since, minutes: minutesSince(r.stuck.since, now) }
          : null,
    })),
    // a build held under a lease that no live run covers
    leased: list.leased.slice(0, MOST).map((l) => ({
      issue: l.issue.key,
      title: titleWords(l.issue.title, 'issue'),
      status: l.issue.status,
      step: l.step,
      since: l.stepStartedAt,
    })),
  };
}

async function unlandedPart(project: ScopedProject, now: Date) {
  const work = await listUnlandedWork(project.id);
  return work.slice(0, MOST).map((w) => ({
    issue: keyOf(project, w.issSeq),
    title: titleWords(w.title, 'issue'),
    status: w.status,
    step: w.step,
    branch: w.branch,
    head: w.head.slice(0, 12),
    gate: w.gate,
    standingMinutes: minutesSince(w.updatedAt, now),
  }));
}

/**
 * The latest deployment of each target. An operations room reads every project of its scope, read-only
 * (ISS-1946), a project deploying through a server agent by its services' history (ISS-2095 c3): its
 * binding holds no deploy grant and needs none to read, and a deploy stays refused by `proposeDeploy`'s grant. A project's own room reads the targets its grant names; another project's
 * room is refused by name.
 */
export async function deploysPart(room: RoomRow, project: ScopedProject) {
  if (room.kind === 'operations') {
    const [targets, services] = await Promise.all([
      readableDeployTargets(project.id),
      supportLive().serviceDeployStates(project.id),
    ]);
    if (targets.length === 0 && services.length === 0) {
      return {
        unread: `${project.slug} has no active deploy binding and no service on a machine a server agent runs`,
      };
    }
    const bound = await Promise.all(
      targets.map(async (target) => {
        const out = await deploymentRecord(project.id, target);
        return out.ok
          ? (out.value as object)
          : { target, unread: out.refusals.map((r) => r.detail).join('; ') };
      }),
    );
    return [...bound, ...services];
  }
  if (room.projectId !== project.id) {
    return {
      unread: 'deploy targets are granted to the project’s own room, and this is another project',
    };
  }
  const targets = grantsOf(await supportConfigOf(room)).deployTargets ?? [];
  if (targets.length === 0) return { unread: 'this room’s grant names no deploy target' };
  return Promise.all(
    targets.map(async (target) => {
      const out = await readDeployment(room, { target });
      return out.ok
        ? (out.value as object)
        : { target, unread: out.refusals.map((r) => r.detail).join('; ') };
    }),
  );
}

async function errorsPart(projectId: string) {
  const labels = await sentryReadTargets(projectId);
  if (labels === null) return { unread: 'the project has no error-tracking connection' };
  const read = await readProjectSentryIssues({
    projectId,
    status: 'unresolved',
    window: '24h',
    limit: 10,
  });
  return {
    window: '24h',
    shown: read.issues.length,
    truncated: read.truncated,
    issues: read.issues.map((i) => ({
      title: i.title ? plainWords(i.title, 'an error on the live app') : null,
      level: i.level,
      count: i.count,
      users: i.userCount,
      lastSeen: i.lastSeen,
    })),
  };
}

/** One part's value, or its name and why in `unread` where it could not be made. */
async function part<T>(unread: Unread[], name: string, read: () => Promise<T>): Promise<T | null> {
  try {
    const value = await read();
    // a part that answers `{ unread }` names itself unread too, so the list holds every gap
    const gap = (value as { unread?: unknown } | null)?.unread;
    if (typeof gap === 'string') unread.push({ part: name, why: gap });
    return value;
  } catch (err) {
    unread.push({ part: name, why: whyOf(err) });
    return null;
  }
}

/** The project's live system state, one fresh read of every part. */
export async function systemRead(
  room: RoomRow,
  input: SupportSystemRequest,
): Promise<OpsOutcome<unknown>> {
  const found = await namedProject(room, input.project);
  if (!found.ok) return found;
  const project = found.value;
  const now = new Date();
  const unread: Unread[] = [];
  const [master, runs, unlanded, held, releases, deploys, errors, stalls] = await Promise.all([
    part(unread, 'master', () => driverPart(project.id, now)),
    part(unread, 'runs', () => runsPart(project, now)),
    part(unread, 'unlanded', () => unlandedPart(project, now)),
    part(unread, 'held', async () =>
      (await listHeldJobs(project.id)).map((j) => ({
        job: j.id,
        since: j.since,
        reason: j.reason,
        releasesItself: j.releasesItself,
      })),
    ),
    part(unread, 'releases', async () => {
      const out = await releasesRead(room, project.slug, {
        app: input.app,
        version: input.version,
      });
      if (!out.ok) throw new Error(out.refusals.map((r) => r.detail).join('; '));
      return out.value;
    }),
    part(unread, 'deploys', () => deploysPart(room, project)),
    part(unread, 'errors', () => errorsPart(project.id)),
    part(unread, 'stalls', () => stallsOf(project.id, now)),
  ]);
  return {
    ok: true,
    value: {
      project: project.slug,
      readAt: now.toISOString(),
      master,
      runs,
      unlanded,
      held,
      releases,
      deploys,
      errors,
      stalls: stalls ?? [],
      stallAfterMinutes: SUPPORT_STALL_MINUTES,
      unread,
      say: `Say what you did and the outcome, once, when it is done (a person in a users' room hears nothing midway but a reaction, and one who asks where it stands gets one line of what is known or what they must do); ${NEVER_NAME_THE_HAND}. A part named in unread was not read: say you could not read it, never answer it from an earlier turn.`,
    },
  };
}
