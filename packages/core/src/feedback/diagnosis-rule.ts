// A diagnosis (REQ-41 BC-19) is judged alike when proposed and when accepted (FB-1827).

import {
  type FeedbackTriage,
  type FeedbackTriageRoute,
  feedbackKey,
} from '@forge/contracts/feedback';
import { triageRouteOf } from '@forge/contracts/feedback-triage';
import { isRefusal, type Refusal } from '../lib/refusal.js';
import { readRecording } from '../previews/index.js';
import type { FeedbackActor, Row } from './read.js';
import { refusal, triageShapeOf } from './rules.js';

export async function diagnosisRefusal(
  t: FeedbackTriage,
  route: FeedbackTriageRoute,
  row: Row,
  actor: FeedbackActor,
  at = '',
): Promise<Refusal | null> {
  const d = t.diagnosis;
  if (!d) return null;
  if (route !== 'issue') {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      `${at}/diagnosis`,
      `a diagnosis is the cause and fix of a reproduced bug, carried by the issue that builds the fix: send it with route issue, not ${route}, or leave it out.${triageShapeOf(route)}`,
    );
  }
  const key = feedbackKey(row.fbSeq);
  const nameOne = `name a reproduce recording of ${key} (GET /api/projects/${row.projectId}/feedback/${key}/recordings lists their ids), or leave diagnosis out and say what you ran and saw in answers.reproduced`;
  let recording: Awaited<ReturnType<typeof readRecording>>;
  try {
    recording = await readRecording(d.recording, actor);
  } catch (err) {
    if (!isRefusal(err)) throw err;
    const why = err.refusals.map((r) => r.detail).join('; ');
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      `${at}/diagnosis/recording`,
      `recording ${d.recording} is no reproduce recording of ${key} (${why}); it takes a recording's id, never an attachment's id or a command's output: ${nameOne}`,
    );
  }
  if (recording.feedbackId !== row.id) {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      `${at}/diagnosis/recording`,
      `recording ${d.recording} is a reproduction of another item, not ${key}: ${nameOne}`,
    );
  }
  if (recording.state === 'redacted') {
    return refusal(
      'FEEDBACK_DIAGNOSIS_INVALID',
      `${at}/diagnosis/recording`,
      `recording ${d.recording} was deleted with ${key}'s reporter data, so it evidences nothing: ${nameOne}`,
    );
  }
  return null;
}

export function proposedDiagnosisRefusal(
  t: FeedbackTriage,
  row: Row,
  actor: FeedbackActor,
): Promise<Refusal | null> {
  if (!t.diagnosis) return Promise.resolve(null);
  const route: FeedbackTriageRoute | undefined =
    t.route === 'decline'
      ? 'decline'
      : triageRouteOf({ kind: t.kind ?? row.kind, route: t.route, answers: t.answers });
  if (!route) return Promise.resolve(null);
  return diagnosisRefusal(t, route, row, actor, '/payload');
}
