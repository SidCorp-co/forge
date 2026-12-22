/**
 * The rows a question owes the viewer on Needs you where no requirement or feedback list holds it: a
 * run asked it attached to nothing, or asked it on an issue, which no Needs you area lists (REQ-68
 * BC-6), so Approvals is where it is answered and it opens the item it is about (REQ-68 BC-4, BC-9).
 * Only whoever may answer is told it waits on them.
 */

import type { IssueStandingRow } from '@forge/contracts/issue-standing';
import type { NeedsYouEntity } from '@forge/contracts/needs-you';
import { say } from '@forge/contracts/said';
import { type Standing, type WaitingOn, waitingOn } from '@forge/contracts/standing';
import { readDetachedOpenQuestions, readOpenPersonQuestions } from '../questions/index.js';
import { composedTitle, type RowTitle, writtenTitle } from './row-title.js';

interface QuestionRow extends RowTitle {
  entity: NeedsYouEntity;
  key: string;
  issue?: string;
  standing: Standing;
  touchedAt: string | null;
}

const owedAnswer: WaitingOn = waitingOn('you', {
  who: say('standing.who.you'),
  act: say('issues.standing.act.answer'),
  rule: say('questions.rule.unheld'),
});

export async function questionRowsOf(
  projectId: string,
  viewer: { mayWrite: boolean; userId?: string },
): Promise<QuestionRow[]> {
  if (!viewer.mayWrite) return [];
  const [detached, open] = await Promise.all([
    readDetachedOpenQuestions(projectId),
    readOpenPersonQuestions(projectId),
  ]);
  const onIssues = open
    // a park that named who owes it waits on that member alone (ISS-1863)
    .filter((q) => !q.askedOf || q.askedOf === viewer.userId)
    .filter((q) => q.issueId !== null && q.requirementId === null && q.feedbackId === null)
    .map((q) => ({ id: q.id, prompt: q.current.prompt, at: q.at }));
  return [...detached, ...onIssues].map((q) => ({
    entity: 'question',
    key: q.id,
    // a run's prompt is its words, in a language the question does not keep
    ...(q.prompt ? writtenTitle(q.prompt, null) : composedTitle(say('needsYou.title.question'))),
    standing: { attentionGroup: 'needs_you', waitingOn: owedAnswer },
    touchedAt: q.at,
  }));
}

/**
 * An answered `needs_info` hold whose words name the orchestrator or operator as who supplies what it
 * waits on (ISS-1778: ISS-1428, ISS-1247 on forge-dev). Its question is answered, so no open question
 * puts it in Needs you, and the issue standing is no area's row; the hold would stand on "A resource"
 * where only the orchestrator, reading Needs you, could see it. Each is a row of its own, keyed by the
 * issue, naming what is needed (the standing's rule carries the hold's words) and who supplies it.
 */
export function answeredHoldRowsOf(
  issues: readonly Pick<
    IssueStandingRow,
    'key' | 'title' | 'writtenLang' | 'status' | 'updatedAt' | 'standing'
  >[],
  viewer: { mayWrite: boolean; name?: string | undefined },
): QuestionRow[] {
  if (!viewer.mayWrite) return [];
  return issues
    .filter((i) => {
      const w = i.standing.waitingOn;
      if (i.status !== 'needs_info' || w.says.rule.key !== 'issues.rule.answered') return false;
      if (w.kind === 'answer') return w.says.who.key === 'issues.standing.who.supply';
      // a kept hold that names its answerers waits on them alone, never on every member
      const named = w.says.who.vars?.name ?? w.says.who.vars?.names;
      return (
        w.kind === 'person' &&
        viewer.name !== undefined &&
        typeof named === 'string' &&
        named.split(', ').includes(viewer.name)
      );
    })
    .map((i) => ({
      entity: 'question',
      key: i.key,
      issue: i.key,
      ...writtenTitle(i.title, i.writtenLang),
      standing: {
        attentionGroup: 'needs_you',
        waitingOn: waitingOn('you', {
          who: say('standing.who.you'),
          act: say('issues.standing.act.supply'),
          rule: i.standing.waitingOn.says.rule,
        }),
      },
      touchedAt: i.updatedAt,
    }));
}
