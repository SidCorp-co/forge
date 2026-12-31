/**
 * A case that waits on the owner or the admin agent, as a decision of their Needs you (ISS-1536 phase 4, REQ-110): the
 * escalation's options are the buttons, its recommendation the recommended one, and pressing one is
 * his say in the case (`case.answer`, the case's own door), so his answer from this list lands in the
 * case exactly as one written on the Cases page. One list: the rows, the nav count and the chat's
 * "what waits on me" all read the decisions this builds with every other (`needs-you-fold.ts`).
 * Only a holder of the owner seat's permission is told it waits on him; a clarify round between the
 * room agent and the master is no wait on him and never reaches here.
 */

import { CASE_ROLE_PERMISSION } from '@forge/contracts/cases';
import {
  type NeedsYouDecision,
  needsYouDecisionSchema,
} from '@forge/contracts/needs-you-decisions';
import type { ActorAgency } from '@forge/contracts/permissions';
import { casesWaitingOn, holdsAdminSeat } from '../cases/index.js';
import type { ProjectAccess } from '../lib/authz.js';
import { holds } from '../permissions/index.js';
import { clip, filled } from './needs-you-decision-builders.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function caseDecisionsOf(
  projectId: string,
  access: ProjectAccess,
  viewer: { userId: string; agency: ActorAgency },
): Promise<NeedsYouDecision[]> {
  if (!holds(access, CASE_ROLE_PERMISSION.owner)) return [];
  const seats = (await holdsAdminSeat(viewer, projectId))
    ? (['owner', 'admin_agent'] as const)
    : (['owner'] as const);
  const waiting = await Promise.all(
    seats.map(async (seat) => (await casesWaitingOn(projectId, seat)).map((c) => ({ ...c, seat }))),
  );
  return waiting.flat().map((c) => {
    const recommendation = c.recommendation;
    const chosen = recommendation
      ? c.options.findIndex(
          (o) =>
            same(o.label, recommendation) ||
            recommendation.toLowerCase().includes(o.label.trim().toLowerCase()),
        )
      : -1;
    const answers = c.options.map((o, i) => ({
      id: `option-${i + 1}`,
      label: clip(o.label, 120),
      act: 'case.answer' as const,
      path: filled('case.answer', { caseId: c.id }),
      body: { as: c.seat, body: o.label },
      needsReason: false,
      declines: false,
      effect: o.detail ? clip(o.detail, 300) : null,
      recommended: i === chosen,
    }));
    return needsYouDecisionSchema.parse({
      id: `case:${c.id}`,
      group: 'answer',
      area: 'questions',
      entity: 'question',
      key: c.id,
      title: clip(c.title, 500),
      opens: null,
      question: clip(c.body, 2000),
      changes: 'Your answer is recorded and the case goes on.',
      impact: c.overtaken
        ? clip(
            `Recorded as overtaken, so no reminder repeats it: ${c.overtaken.body} Evidence: ${c.overtaken.evidence}`,
            300,
          )
        : 'The case waits on you; they hold their ask.',
      recommended:
        chosen >= 0 && recommendation
          ? { answerId: `option-${chosen + 1}`, why: clip(recommendation, 600), by: 'asker' }
          : null,
      noRecommendation:
        chosen >= 0
          ? null
          : clip(recommendation ?? 'The asker recommended none of the options.', 600),
      answers,
      touchedAt: c.since.toISOString(),
      stuck: false,
      dueAt: null,
      topic: 'question',
      proposal: null,
    });
  });
}
