// Core runs the per-release replay of the room agent's replies itself (ISS-1528, orchestrator ruling
// 2026-12-02): when a release run ships, the issues it carries are read for the files they changed
// (`issues.merged_paths`); a release that touched a room agent file re-exports the configured real
// threads into core's storage (`thread-fixture-export.ts`), regenerates their replies with the current
// prompt over the stored fixtures, has the reply audit judge them (`reply-release-check.ts`), and keeps
// pass, fail, not_run, not_required or error on the release run (`support_replay_checks`). A fail sends the room-agent issues
// of the release back to `reopen` through the fail-reopen path (`reply-replay-ports.ts`), naming thread and rule.
// A release that touched a room agent file also counts the last week of REAL replies per user room
// (`reply-metrics.ts`, ISS-1534) against the owner's computational rules (length is no rule) and names each room and rule it breaks in the
// row's reason; those replies were written under the release before, so a breach is named, never a fail.
// Nothing here reads a stored message outside the export, holds a credential or blocks a room: core
// names the failure and a person or a master corrects it where the issue stands again.

import type { OutboxEventPayload } from '@forge/contracts/outbox-events';
import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { consume } from '../outbox/index.js';
import { runDailyBars } from './reply-bars-daily.js';
import {
  barBreaches,
  breachLine,
  type RoomReplyMetrics,
  readRoomReplyMetrics,
} from './reply-metrics.js';
import {
  deploymentModel,
  type ReleaseReplayReport,
  type ReplayModel,
  releaseReplayCheck,
  roomAgentTouched,
} from './reply-release-check.js';
import { supportReplay } from './reply-replay-ports.js';
import { dbReplayStore, type ReplayStore } from './reply-replay-store.js';
import { REPLAY_THREADS, type ReplayThread } from './reply-replay-threads.js';
import {
  exportConfiguredThreads,
  type ThreadExportReport,
  type ThreadReader,
} from './thread-fixture-export.js';

export interface ReplayDeps {
  store?: ReplayStore;
  read?: ThreadReader;
  model?: ReplayModel;
  threads?: readonly ReplayThread[];
  /** The issues' changed paths; read from `issues.merged_paths` where not given. */
  pathsOf?: (issueIds: readonly string[]) => Promise<Map<string, string[]>>;
  reopen?: (input: { issueId: string; what: string }) => Promise<'reopened' | 'stays' | 'unknown'>;
  system?: string;
  /** The user rooms' reply metrics over `[since, until)`; read from the reply rows where not given. */
  rooms?: (since: Date, until: Date) => Promise<RoomReplyMetrics[]>;
  now?: () => Date;
}

/** How far back the real replies a release's bars are counted over reach. */
const BARS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The last week of real replies against the rules, in the words a release row keeps: a breach names each
 * room and rule and leads the reason; held or unread says so after it. It only names, and a read that
 * failed is said, never skipped.
 */
async function withBars(
  report: ReleaseReplayReport,
  deps: ReplayDeps,
): Promise<ReleaseReplayReport> {
  const until = (deps.now ?? (() => new Date()))();
  const since = new Date(until.getTime() - BARS_WINDOW_MS);
  let note: { lead?: string; tail?: string };
  try {
    const rooms = await (deps.rooms ?? readRoomReplyMetrics)(since, until);
    const breaches = barBreaches(rooms);
    note =
      breaches.length > 0
        ? {
            lead: `reply rules breached over the last 7 days of real replies: ${breachLine(breaches)}`,
          }
        : { tail: `reply rules held over ${rooms.length} user room(s) in the last 7 days` };
    if (breaches.length > 0) {
      logger.warn(
        { breaches },
        'support: a user room breaks a reply rule the release replay counted',
      );
    }
  } catch (err) {
    logger.error({ err }, 'support: the reply rules could not be counted for a release');
    note = { tail: `reply rules not counted: ${err instanceof Error ? err.message : String(err)}` };
  }
  const reason = [note.lead, report.reason, note.tail].filter(Boolean).join('; ');
  return { ...report, reason: reason.length > 900 ? `${reason.slice(0, 899)}…` : reason };
}

/** The paths each issue's landing changed, as the box read them at its merge. */
async function mergedPathsOf(issueIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (issueIds.length === 0) return out;
  const rows = await db
    .select({ id: issues.id, paths: issues.mergedPaths })
    .from(issues)
    .where(inArray(issues.id, [...issueIds]));
  for (const r of rows) out.set(r.id, r.paths?.changes.map((c) => c.path) ?? []);
  return out;
}

/** The step the daily timer and a release both run: every configured thread read, masked and kept. */
export async function exportReplayThreads(deps: ReplayDeps = {}): Promise<ThreadExportReport[]> {
  return exportConfiguredThreads({
    ...(deps.store ? { store: deps.store } : {}),
    ...(deps.read ? { read: deps.read } : {}),
    ...(deps.threads ? { threads: deps.threads } : {}),
  });
}

/**
 * The daily timer's run (`timer-registry.ts`): real room threads kept as redacted replay fixtures in
 * core's storage, and the releases shipped in the last three days that no replay row names, said in the
 * log: a release the handler never saw is a silence this makes visible. It then counts the reply rules
 * and the case counts of the last day per room (`reply-bars-daily.ts`, ISS-1540).
 */
export async function replayExport(): Promise<void> {
  await exportAndNameUnseen();
  const bars = await runDailyBars();
  logger.info(
    { day: bars.day, breaches: bars.breaches.length, skipped: bars.skipped },
    'support: the daily reply rules ran',
  );
}

/** `replayExport` with its deps handed in, for a test. */
export async function exportAndNameUnseen(deps: ReplayDeps = {}): Promise<void> {
  const report = await exportReplayThreads(deps);
  const store = deps.store ?? dbReplayStore;
  const unseen = await store.unreplayed(new Date(Date.now() - UNSEEN_WINDOW_MS));
  if (unseen.length > 0) {
    logger.warn(
      { versions: unseen, latest: unseen[0] },
      'support: a shipped release has no replay row, so the replay handler never saw it',
    );
  }
  logger.info(
    { threads: report.map((r) => ({ name: r.name, status: r.status })), unseen: unseen.length },
    'support: the replay export ran',
  );
}

const UNSEEN_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export interface ReplayOutcome {
  report: ReleaseReplayReport;
  /** The issues the release carried that touched a room agent file: what a fail names. */
  named: string[];
  reopened: string[];
  exported: ThreadExportReport[];
}

/** Why a release needed no replay, in the words the row keeps. */
function notRequiredWhy(
  issueIds: readonly string[],
  paths: Map<string, string[]>,
  version: string,
): string {
  if (issueIds.length === 0)
    return `release ${version} carried no issue, so no changed file is known`;
  const known = [...paths.values()].filter((f) => f.length > 0).length;
  if (known === 0) {
    return `release ${version} carried ${issueIds.length} issue(s) and none has changed paths recorded (no box sent them at the merge), so no room agent file can be seen touched`;
  }
  return `release ${version} touches no room agent file over ${known} issue(s) with changed paths, so there is nothing to regenerate`;
}

/**
 * The replay of one shipped release run. Every release it is given leaves a row and a log line: not_required
 * (why), pass, fail, not_run, or error (the handler's own failure, kept and then thrown so the delivery
 * retries). A run already concluded is answered as it was and nothing runs twice.
 */
export async function replayOnShip(
  p: { projectId: string; runId: string; version: string; issueIds: readonly string[] },
  deps: ReplayDeps = {},
): Promise<ReplayOutcome | null> {
  const store = deps.store ?? dbReplayStore;
  const keep = async (report: ReleaseReplayReport, reopened: string[]) => {
    await store.saveCheck({
      projectId: p.projectId,
      runId: p.runId,
      version: p.version,
      report,
      reopened,
    });
    logger.info(
      { runId: p.runId, version: p.version, verdict: report.verdict, reopened: reopened.length },
      `support: the room agent replay of a release concluded: ${report.verdict}`,
    );
  };
  try {
    if (await store.checkedRun(p.runId)) return null;
    const paths = await (deps.pathsOf ?? mergedPathsOf)(p.issueIds);
    const byIssue = [...paths].map(([id, files]) => ({ id, touched: roomAgentTouched(files) }));
    const named = byIssue.filter((i) => i.touched.length > 0).map((i) => i.id);
    if (named.length === 0) {
      const report: ReleaseReplayReport = {
        verdict: 'not_required',
        touched: [],
        threads: 0,
        replies: 0,
        findings: [],
        reason: notRequiredWhy(p.issueIds, paths, p.version),
      };
      await keep(report, []);
      return { report, named, reopened: [], exported: [] };
    }
    const threads = deps.threads ?? REPLAY_THREADS;
    const exported = await exportReplayThreads(deps);
    const checked = await releaseReplayCheck({
      changedFiles: [...paths.values()].flat(),
      fixtures: await store.fixtures(),
      model: deps.model ?? deploymentModel,
      expected: threads.map((t) => t.name),
      ...(deps.system ? { system: deps.system } : {}),
    });
    const report = await withBars(withUnexported(checked, exported), deps);
    const reopened: string[] = [];
    if (report.verdict === 'fail') {
      const reopen = deps.reopen ?? supportReplay().reopenOnCheckFail;
      const what = `the replay of the room agent's replies on release ${p.version} failed (${report.reason})`;
      for (const issueId of named) {
        if ((await reopen({ issueId, what })) === 'reopened') reopened.push(issueId);
      }
    }
    await keep(report, reopened);
    return { report, named, reopened, exported };
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    logger.error(
      { err, runId: p.runId, version: p.version },
      'support: the room agent replay of a release failed',
    );
    try {
      await store.saveCheck({
        projectId: p.projectId,
        runId: p.runId,
        version: p.version,
        report: {
          verdict: 'error',
          touched: [],
          threads: 0,
          replies: 0,
          findings: [],
          reason: `the replay handler failed on release ${p.version}: ${text}`.slice(0, 900),
        },
        reopened: [],
      });
    } catch (saveErr) {
      logger.error({ err: saveErr, runId: p.runId }, 'support: the replay error could not be kept');
    }
    throw err;
  }
}

/**
 * A configured thread the export did not keep (no room holds its id, two do, or it was refused) is named
 * by its configured name: a pass over the others becomes not_run, a fail says it besides.
 */
function withUnexported(
  report: ReleaseReplayReport,
  exported: ThreadExportReport[],
): ReleaseReplayReport {
  const lost = exported.filter((e) => e.status !== 'exported');
  if (lost.length === 0) return report;
  const words = lost.map((e) => `${e.name} (${e.status}: ${e.detail ?? 'no detail'})`).join('; ');
  if (report.verdict === 'pass' || report.verdict === 'not_run') {
    return {
      ...report,
      verdict: 'not_run',
      reason: `not run in full: configured thread not exported: ${words}; ${report.reason}`.slice(
        0,
        900,
      ),
    };
  }
  return {
    ...report,
    reason: `${report.reason}; configured thread not exported: ${words}`.slice(0, 900),
  };
}

/** A release run's ship is the replay's trigger: core runs it, as a step of its own, no one asks. */
export function registerSupportReplay(): void {
  consume('release.shipped', {
    name: 'support-release-replay',
    handle: async (p: OutboxEventPayload<'release.shipped'>) => {
      await replayOnShip(p);
    },
  });
}
