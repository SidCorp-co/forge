// The lessons that reach Forge (REQ-50 r2 BC-6, ISS-1167, ISS-2096 E7, c31; L-448); the pass is `lessons-pass.ts`.

import { type LessonAbout, lessonKey, lessonRoutedSignal } from '@forge/contracts/lessons';
import { cutAtWord } from '@forge/contracts/title-text';
import { fileForgeFeedback } from '../feedback/index.js';
import {
  checksOwed,
  classifyLesson,
  type OwedCheck,
  type OwedCorrection,
  owesReading,
  recordRoutedFeedback,
  recordStepRead,
} from '../lessons/index.js';
import { logger } from '../lib/logger.js';
import { findProjectSlugs } from '../projects/index.js';
import type { Classifier } from './lessons-classify.js';
import type { StepReader } from './lessons-step.js';

const CHECK_TITLE_CHARS = 120;

export interface ChecksTally {
  checks: number;
  unclassified: number;
  findings: number;
  /** Process lessons read and kept as knowledge: their corrections name no Forge step still to change. */
  knowledge: number;
  /** Process lessons the steward gave no reading for this pass; asked again next pass. */
  unread: number;
}

/**
 * Each lesson owed a reading (BC-6, ISS-2096 E7, c31). A lesson is knowledge, never an issue (owner's
 * merge ruling, 2026-12-23; L-448): one about the app files nothing and is served to its case; a process
 * lesson goes to Forge once, and only where the steward reads in its own errors a Forge step that still
 * needs changing. A judge's or a reporter's finding counts toward neither, set aside as `findings`.
 */
export async function fileChecks(
  projectId: string,
  stewardId: string,
  judges: { classify: Classifier; step: StepReader },
  tally: ChecksTally,
): Promise<void> {
  const { owed: due, findings } = await checksOwed(projectId);
  tally.findings += findings;
  for (const owed of due) {
    const about = owed.about ?? (await classified(projectId, stewardId, judges.classify, owed));
    if (!about) {
      tally.unclassified += 1;
      continue;
    }
    if (about !== 'process') continue;
    const readAt = new Date();
    const reading = await judges.step(projectId, owed);
    if (!reading) {
      tally.unread += 1;
      continue;
    }
    const errors = owed.corrections.filter((c) => reading.errors.includes(c.id));
    const step = reading.step?.trim();
    if (!step || !owesReading(errors)) {
      await recordStepRead(owed.id, readAt);
      tally.knowledge += 1;
      continue;
    }
    if (await routeToForge(projectId, stewardId, owed, step, errors)) tally.checks += 1;
  }
}

/** The steward's classification of a lesson its record does not say, written once; null while it gives none. */
async function classified(
  projectId: string,
  stewardId: string,
  classify: Classifier,
  owed: OwedCheck,
): Promise<LessonAbout | null> {
  const answer = await classify(projectId, owed);
  if (!answer) {
    logger.warn(
      { projectId, lesson: lessonKey(owed.number) },
      'steward: a lesson owed a check is owed its classification first; it is asked again next pass',
    );
    return null;
  }
  const wrote = await classifyLesson({
    projectId,
    ref: owed.id,
    actor: { userId: stewardId, agency: 'agent' },
    about: answer.about,
  });
  // classified meanwhile by another hand: the next pass reads what its record now says
  return wrote ? answer.about : null;
}

/** Files the step a lesson names to Forge's own feedback, once; a refusal (no Forge home) is logged and retried next pass. */
async function routeToForge(
  projectId: string,
  stewardId: string,
  owed: OwedCheck,
  step: string,
  errors: readonly OwedCorrection[],
): Promise<boolean> {
  // Forge's feedback is read beside every project's lessons, so the lesson is named with its own
  // project: a bare L-n there reads as Forge's L-n, another lesson (ISS-1222, FB-624)
  const slug = (await findProjectSlugs([projectId])).get(projectId) ?? projectId;
  const named = `${slug} ${lessonKey(owed.number)}`;
  const filed = await fileForgeFeedback({
    actor: { userId: stewardId, agency: 'agent' },
    request: {
      kind: 'change_request',
      title: cutAtWord(`A Forge step keeps being corrected: ${owed.sentence}`, CHECK_TITLE_CHARS),
      whereSeen: step,
      body: [
        `${named}'s corrections name a Forge step that still needs changing: ${step.replace(/[.\s]+$/, '')}. Change that step; the lesson itself stays knowledge its agents read at GET /api/projects/${projectId}/knowledge/lesson-${owed.number}.`,
        'The corrections it learned from:',
        ...errors.map((c) => `- ${c.reason}`),
      ].join('\n\n'),
      signalKey: lessonRoutedSignal(owed.id),
    },
    source: { projectId, issueId: null, runId: null, clientVersion: null },
  });
  if (!filed.ok) {
    logger.warn(
      { projectId, lesson: lessonKey(owed.number), refusals: filed.refusals.map((r) => r.code) },
      'steward: a lesson naming a Forge step was not routed to Forge; it is tried again next pass',
    );
    return false;
  }
  await recordRoutedFeedback(owed.id, filed.id);
  return true;
}
