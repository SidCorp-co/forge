import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { notifications } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { emitNotification, projectCreatorOf, resolveNotifications } from './ports.js';
import { type WedgeEntity, type WedgeHop, wedgeBody, wedgeTitle } from './wedge-words.js';

export type { WedgeHop } from './wedge-words.js';

function wedgeResolutionKey(entityId: string): string {
  return `wedge:${entityId}`;
}

/**
 * Entity id for a capacity outage: the subject is a project's runner pool, not
 * any one job.
 */
export function capacityWedgeEntityId(projectId: string, stageKey: string): string {
  return `capacity:${projectId}:${stageKey}`;
}

/**
 * Entity id for a review loop going round without landing: the subject is one
 * run's rejection streak, not the issue.
 */
export function reviewRoundsWedgeEntityId(runId: string): string {
  return `rounds:${runId}`;
}

/**
 * Entity id for work frozen behind a paused run: the subject is the pause, not
 * any one of the steps queued behind it.
 */
export function pausedRunWedgeEntityId(runId: string): string {
  return `paused:${runId}`;
}

/** Entity id for a run whose rescues ran out and whose hand-off to a person was refused. */
export function rescueCapWedgeEntityId(issueId: string): string {
  return `rescue-cap:${issueId}`;
}

export async function resolvePipelineWedge(entityId: string): Promise<number> {
  return resolveNotifications(wedgeResolutionKey(entityId));
}

/** The body a wedge with its own words carries: the summary, then what to do. */
function wedgeWordsBody(summary: string, nextStep?: string): string {
  return [summary, nextStep ? `Next: ${nextStep}` : null].filter(Boolean).join('\n');
}

/**
 * The open wedge on `entityId`, as new words would read: its key, title and body, for the
 * notifications module to reword in place (ISS-2234 criterion 5), so one notice says what is now true.
 */
export function rewordedWedge(
  entityId: string,
  words: { title: string; summary: string; nextStep: string },
): { resolutionKey: string; title: string; body: string } {
  return {
    resolutionKey: wedgeResolutionKey(entityId),
    title: words.title,
    body: wedgeWordsBody(words.summary, words.nextStep),
  };
}

interface PipelineWedgeEvent {
  projectId: string;
  issueId?: string | null;
  /** Which loop hop missed: logged, and read into the title's plain words (`wedge-words.ts`). */
  hop: WedgeHop;
  entity: WedgeEntity;
  entityId: string;
  /** What the detector saw (logged, and the body's first line where no summary is given). */
  reason: string;
  action: string;
  /** Business-language title naming the stuck work (ISS-xx + title, no internal vocab). */
  title?: string;
  /** Business-language "what's happening" sentence. */
  summary?: string;
  /** Business-language "what to do" sentence. */
  nextStep?: string;
  /** The actionable blocker/child issue, when it differs from `issueId`. */
  secondaryIssueId?: string | null;
  notifyUserId?: string | null;
}

/** Raise one open wedge per entity. A failed write throws, so no caller counts an alarm it never raised. */
export async function emitPipelineWedge(ev: PipelineWedgeEvent): Promise<void> {
  const resolutionKey = wedgeResolutionKey(ev.entityId);

  const [existing] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, 'pipeline_wedge'),
        eq(notifications.resolutionKey, resolutionKey),
        isNull(notifications.resolvedAt),
      ),
    )
    .limit(1);
  if (existing) return;

  const creator = ev.notifyUserId ?? (await projectCreatorOf(ev.projectId));
  if (!creator) throw new Error(`wedge: project ${ev.projectId} not found for ${ev.entityId}`);

  const title = ev.title ?? wedgeTitle(ev.hop, ev.entity);
  const body = ev.summary ? wedgeWordsBody(ev.summary, ev.nextStep) : wedgeBody(ev);

  await emitNotification({
    userId: creator,
    projectId: ev.projectId,
    type: 'pipeline_wedge',
    title,
    body,
    issueId: ev.issueId ?? null,
    secondaryIssueId: ev.secondaryIssueId ?? null,
    resolutionKey,
    agentSessionId: ev.entity === 'session' ? ev.entityId : null,
  });

  logger.warn(
    {
      projectId: ev.projectId,
      issueId: ev.issueId ?? null,
      hop: ev.hop,
      entity: ev.entity,
      entityId: ev.entityId,
      reason: ev.reason,
    },
    'pipeline_wedge',
  );
}
