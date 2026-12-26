// The step checks the steward's lessons pass routes (REQ-50 r2 BC-6, ISS-1167, ISS-2096 E7); the pass is `lessons-pass.ts`.

import { type LessonAbout, lessonKey } from '@forge/contracts/lessons';
import { cutAtWord } from '@forge/contracts/title-text';
import { fileForgeFeedback } from '../feedback/index.js';
import {
  checksOwed,
  classifyLesson,
  type OwedCheck,
  recordRoutedFeedback,
} from '../lessons/index.js';
import { logger } from '../lib/logger.js';
import { findProjectSlugs } from '../projects/index.js';
import type { Classifier } from './lessons-classify.js';

const CHECK_TITLE_CHARS = 120;

/**
 * Each lesson owed a step check (BC-6, ISS-2096 E7). A lesson is knowledge, never an issue (owner's merge
 * ruling, 2026-12-23): one about the app files nothing and is served to its case; a process lesson is
 * routed once to Forge. A judge's or a reporter's finding counts toward neither, set aside as `findings`.
 */
export async function fileChecks(
  projectId: string,
  stewardId: string,
  classify: Classifier,
  tally: { checks: number; unclassified: number; findings: number },
): Promise<void> {
  const { owed: due, findings } = await checksOwed(projectId);
  tally.findings += findings;
  for (const owed of due) {
    const about = owed.about ?? (await classified(projectId, stewardId, classify, owed));
    if (!about) {
      tally.unclassified += 1;
      continue;
    }
    if (about === 'process' && (await routeToForge(projectId, stewardId, owed))) tally.checks += 1;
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

/** The Forge step a process lesson names: the kind of agent output it is scoped to, else the project's agents. */
const stepOf = (owed: OwedCheck) =>
  owed.output ? `the agent step that produces a ${owed.output}` : "the project's agents' judgement";

/** Routes a process lesson to Forge's own feedback, once; a refusal (no Forge home) is logged and retried next pass. */
async function routeToForge(
  projectId: string,
  stewardId: string,
  owed: OwedCheck,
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
      whereSeen: stepOf(owed),
      body: [
        `${named} is about ${stepOf(owed)}, which no check in the project's code can catch: the Forge step that makes this judgement should make it right. Read it at GET /api/projects/${projectId}/knowledge/lesson-${owed.number}.`,
        'The corrections it learned from:',
        ...owed.reasons.map((r) => `- ${r}`),
      ].join('\n\n'),
      signalKey: `lesson-process/${owed.id}`,
    },
    source: { projectId, issueId: null, runId: null, clientVersion: null },
  });
  if (!filed.ok) {
    logger.warn(
      { projectId, lesson: lessonKey(owed.number), refusals: filed.refusals.map((r) => r.code) },
      'steward: a process lesson was not routed to Forge; it is tried again next pass',
    );
    return false;
  }
  await recordRoutedFeedback(owed.id, filed.id);
  return true;
}
