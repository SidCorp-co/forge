/**
 * A case that waits on the owner or the admin agent, as a decision of their Needs you (ISS-1536 phase 4,
 * REQ-110): the escalation's options are the buttons, its recommendation the recommended one, and a press
 * is his say in the case (`case.answer`), as one written on the Cases page. The rows, the nav count and the
 * chat's "what waits on me" all read these with every other decision (`needs-you-fold.ts`). Only a holder
 * of the owner seat's permission is told it waits on him; one recorded overtaken is listed apart (c44).
 */

import { CASE_ROLE_PERMISSION } from '@forge/contracts/cases';
import {
  type NeedsYouDecision,
  type NotDecisionItem,
  needsYouDecisionSchema,
} from '@forge/contracts/needs-you-decisions';
import type { ActorAgency } from '@forge/contracts/permissions';
import { type CaseInNeedsYou, casesWaitingInNeedsYou, holdsAdminSeat } from '../cases/index.js';
import type { ProjectAccess } from '../lib/authz.js';
import { holds } from '../permissions/index.js';
import { clip, filled } from './needs-you-decision-builders.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function casesOfViewer(
  projectId: string,
  access: ProjectAccess,
  viewer: { userId: string; agency: ActorAgency },
): Promise<CaseInNeedsYou[]> {
  if (!holds(access, CASE_ROLE_PERMISSION.owner)) return [];
  const all = await casesWaitingInNeedsYou(projectId);
  const admin = all.some((c) => c.seat === 'admin_agent')
    ? await holdsAdminSeat(viewer, projectId)
    : false;
  return all.filter((c) => c.seat === 'owner' || admin);
}

export async function caseDecisionsOf(
  projectId: string,
  access: ProjectAccess,
  viewer: { userId: string; agency: ActorAgency },
): Promise<NeedsYouDecision[]> {
  const waiting = (await casesOfViewer(projectId, access, viewer)).filter((c) => !c.overtaken);
  return waiting.map((c) => {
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
    // his no to every option, in his own words: the say's body is the reason he types (ISS-2174)
    const decline = {
      id: 'decline',
      label: 'Decline',
      act: 'case.answer' as const,
      path: filled('case.answer', { caseId: c.id }),
      body: { as: c.seat },
      needsReason: true,
      declines: true,
      effect: 'Takes none of the options; your reason is your say in the case.',
      recommended: false,
    };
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
      impact: 'The case waits on you; they hold their ask.',
      recommended:
        chosen >= 0 && recommendation
          ? { answerId: `option-${chosen + 1}`, why: clip(recommendation, 600), by: 'asker' }
          : null,
      noRecommendation:
        chosen >= 0
          ? null
          : clip(recommendation ?? 'The asker recommended none of the options.', 600),
      answers: [...answers, decline],
      touchedAt: c.since.toISOString(),
      stuck: false,
      dueAt: null,
      topic: 'question',
      proposal: null,
    });
  });
}

export async function overtakenCasesOf(
  projectId: string,
  access: ProjectAccess,
  viewer: { userId: string; agency: ActorAgency },
): Promise<NotDecisionItem[]> {
  return (await casesOfViewer(projectId, access, viewer)).flatMap((c) =>
    c.overtaken
      ? [
          {
            key: c.id,
            title: clip(c.title, 500),
            next: 'take it up on its page if it is still yours',
            opens: { kind: 'case' as const, key: c.id },
            need: clip(
              `Recorded as overtaken: ${c.overtaken.body} Evidence: ${c.overtaken.evidence}`,
              500,
            ),
          },
        ]
      : [],
  );
}
