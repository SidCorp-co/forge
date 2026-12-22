import { eq } from 'drizzle-orm';
import {
  createChatSessionRow,
  dispatchInteractiveTurn,
  type SessionRefusal,
} from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { type agentSessions, projects } from '../db/schema.js';
import { background } from '../lib/background.js';
import { logger } from '../lib/logger.js';
import { routeScheduleBetaPortFire } from './beta-port-dispatch.js';
import { routeScheduleCleanupFire } from './cleanup-dispatch.js';
import { routeScheduleDailyReviewFire } from './daily-review-dispatch.js';
import type {
  DispatchScheduleInput,
  DispatchScheduleResult,
  RoutedFire,
} from './dispatch-types.js';
import {
  attachFireSession,
  type FireSettlement,
  openFire,
  recordGateRead,
  settleFire,
} from './fires.js';
import { routeScheduleReleaseBatchFire } from './release-batch-dispatch.js';
import { runRecordBrief } from './run-record.js';
import {
  authorizeScheduledRun,
  failUndeliveredRun,
  recordRefusedRun,
  refusalOfMint,
  scheduledAsker,
} from './scheduled-session.js';
import { readScheduleGate, routeScheduleScriptFire } from './script-dispatch.js';
import { routeScheduleSentryPullFire } from './sentry-pull-dispatch.js';
import { routeScheduleStatusReportFire } from './status-report-dispatch.js';

export async function dispatchScheduleRun(
  input: DispatchScheduleInput,
): Promise<DispatchScheduleResult> {
  const fireId = await openFire({
    scheduleId: input.schedule.id,
    projectId: input.schedule.projectId,
    trigger: input.tick ? 'scheduled' : 'manual',
  });
  let routed: RoutedFire;
  try {
    routed = await routeFire(input, fireId);
  } catch (err) {
    await settleFire(fireId, {
      status: 'failed',
      error: `dispatch threw: ${err instanceof Error ? err.message : String(err)}`,
    });
    throw err;
  }
  if (routed.settle) await settleFire(fireId, routed.settle);
  if (routed.background) settleAfterAnswer(fireId, routed.background);
  return { ...routed.result, fireId };
}

/** Fires run after their answer, known to `backgroundSettled()` so a shutdown or a reset waits them out. */
const afterAnswer = background();

/**
 * The rest of a fire, run after its answer: settled with what it returns, or `failed` with what it
 * throws, so an error after the answer is the fire's record and never lost. A settle that itself
 * throws is logged by fire id; the fire then reads running until the kind's own stale rule ends it.
 */
export function settleAfterAnswer(fireId: string, run: () => Promise<FireSettlement>): void {
  afterAnswer.start(
    async () => {
      let settlement: FireSettlement;
      try {
        settlement = await run();
      } catch (err) {
        settlement = {
          status: 'failed',
          error: `the fire threw after it was answered: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await settleFire(fireId, settlement);
    },
    (err) =>
      logger.error(
        { err, fireId },
        'schedule.dispatch: a fire run after its answer did not settle',
      ),
  );
}

function routeFire(input: DispatchScheduleInput, fireId: string): Promise<RoutedFire> {
  switch (input.schedule.kind) {
    case 'script':
      return routeScheduleScriptFire(input, fireId);
    case 'release_batch':
      return routeScheduleReleaseBatchFire(input, fireId);
    case 'sentry_pull':
      return routeScheduleSentryPullFire(input, fireId);
    case 'status_report':
      return routeScheduleStatusReportFire(input, fireId);
    case 'cleanup':
      return routeScheduleCleanupFire(input, fireId, routePromptFire);
    case 'daily_review':
      return routeScheduleDailyReviewFire(input, fireId);
    case 'beta_port':
      return routeScheduleBetaPortFire(input, fireId);
    default:
      return routeGatedPromptFire(input, fireId);
  }
}

/**
 * A prompt schedule that carries a script reads first (ISS-2047, REQ-139): the script is its gate and
 * the session starts only on a wake, carrying what woke it. One with no script starts on its cron, as
 * it always did.
 */
async function routeGatedPromptFire(
  input: DispatchScheduleInput,
  fireId: string,
): Promise<RoutedFire> {
  if (!input.schedule.script) return routePromptFire(input, fireId);
  const read = await readScheduleGate(input, fireId);
  if (!('wake' in read)) return read;
  await recordGateRead(fireId, { output: read.wake.output, ...read.wake.record });
  const prompt = input.schedule.prompt;
  return routePromptFire(
    input,
    fireId,
    prompt === null ? null : `${prompt}\n\n${wakeNote(read.wake.why)}`,
  );
}

const wakeNote = (why: string | null): string =>
  `You were woken by this schedule's own read, not by the clock alone: ${why ?? 'its script returned wake: true and said nothing more'}. The read is on this fire's record.`;

const skip = (reason: 'project-not-found' | 'no-device'): RoutedFire => ({
  result: { ok: false, reason, status: 'skipped' },
  settle: { status: 'skipped', reason },
});

const sessionFailed = (error: string): RoutedFire => ({
  result: { ok: false, reason: 'session-failed', status: 'failed' },
  settle: { status: 'failed', error },
});

/**
 * A fire that starts an agent session on a box, as the schedule's person: a prompt schedule's own
 * prompt, or the brief a self-named kind writes for its run (`cleanup`).
 */
export async function routePromptFire(
  input: DispatchScheduleInput,
  fireId: string,
  prompt: string | null = input.schedule.prompt,
): Promise<RoutedFire> {
  const { schedule } = input;

  if (prompt == null) return sessionFailed('this prompt-kind schedule has no prompt');

  let resolvedProjectId = schedule.projectId;
  if (schedule.targetProjectSlug) {
    const target =
      input.resolvedTarget ??
      (
        await db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.slug, schedule.targetProjectSlug))
          .limit(1)
      )[0];
    if (!target) return skip('project-not-found');
    resolvedProjectId = target.id;
  }

  const [project] = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(eq(projects.id, resolvedProjectId))
    .limit(1);
  if (!project) return skip('project-not-found');

  const asker = scheduledAsker(input.actor, schedule.ownerId);
  const authorised = await authorizeScheduledRun({ projectId: resolvedProjectId, asker });
  if (authorised.kind === 'no-device') return skip('no-device');

  const metadata: Record<string, unknown> = {
    source: 'schedule.run',
    scheduleId: schedule.id,
    scheduleRunId: fireId,
    asker,
  };
  if (input.tick) metadata.tick = true;

  let session: typeof agentSessions.$inferSelect;
  try {
    session = await createChatSessionRow({
      projectId: resolvedProjectId,
      userId: asker?.userId ?? null,
      title: schedule.name?.trim() || 'Scheduled run',
      runKind: 'system',
      runMetadata: { source: 'schedule.run', scheduleId: schedule.id },
      metadata,
    });
  } catch (err) {
    logger.error(
      { err, scheduleId: schedule.id },
      'schedule.dispatch: agent_sessions create failed',
    );
    return sessionFailed(
      `the agent session could not be created: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  await attachFireSession(fireId, session);

  if (authorised.kind === 'refused') {
    return refuseRun(session, schedule.id, authorised.refusal);
  }

  let inserted: typeof agentSessions.$inferSelect;
  try {
    inserted = await dispatchInteractiveTurn({
      session,
      project,
      client: { deviceId: authorised.authority.deviceId, migrated: false },
      authority: authorised.authority,
      message: schedule.kind === 'prompt' ? `${prompt}\n\n${runRecordBrief(fireId)}` : prompt,
      broadcastEvent: 'agent-session.created',
    });
  } catch (err) {
    const refusal = refusalOfMint(err);
    if (refusal) return refuseRun(session, schedule.id, refusal);
    logger.error(
      { err, sessionId: session.id, scheduleId: schedule.id },
      'schedule.dispatch: chat-turn dispatch failed',
    );
    await failUndeliveredRun(session, err);
    return {
      result: { ok: false, reason: 'session-failed', status: 'failed', sessionId: session.id },
      settle: null,
    };
  }

  return {
    result: { ok: true, sessionId: inserted.id, status: 'running', resolvedProjectId },
    settle: null,
  };
}

async function refuseRun(
  session: typeof agentSessions.$inferSelect,
  scheduleId: string,
  refusal: SessionRefusal,
): Promise<RoutedFire> {
  await recordRefusedRun({ session, scheduleId, refusal });
  return {
    result: { ok: false, reason: 'refused', status: 'failed', sessionId: session.id, refusal },
    settle: null,
  };
}
