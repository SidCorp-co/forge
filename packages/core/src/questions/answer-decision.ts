// The decision a business answer leaves on its requirement (JU-6): a question asked of a requirement,
// or named as about one, is answered in the answer's transaction and the answer is recorded there as
// a decision, so a point settled on a build issue is not only in that issue's thread.

import {
  reasonedDecisionsOnItems,
  recordFeedbackDecisionIn,
  recordRequirementDecisionIn,
} from '../comments/index.js';
import type { Tx } from '../db/client.js';
import type { agentQuestions, QuestionStep } from '../db/schema-questions.js';
import { issueDisplayIds } from '../issues/index.js';
import { requirementDatedHoldOf } from './ports.js';
import { answeredBody } from './write.js';

type QuestionRow = typeof agentQuestions.$inferSelect;

/** The requirement a question is asked of or named as about; null when it names none. */
function requirementOfQuestion(row: QuestionRow): string | null {
  if (row.requirementId) return row.requirementId;
  return row.about?.kind === 'requirement' ? row.about.requirementId : null;
}

/**
 * The feedback item a delivery run's question is about (REQ-67 BC-5); a steward decision about a
 * feedback item records its own act, never this, so its fixed options are left out.
 */
function feedbackOfQuestion(row: QuestionRow): string | null {
  if (row.about?.kind !== 'feedback') return null;
  const last = row.steps.at(-1);
  const options = last && 'options' in last ? last.options : [];
  if (options.some((o) => o.fingerprint?.startsWith('steward:'))) return null;
  return row.about.feedbackId;
}

function whoDecided(row: QuestionRow, answered: QuestionStep, agency: 'human' | 'agent'): string {
  if (answered.source) {
    return `Decided by ${answered.source.by} (room decision ${answered.source.key}). `;
  }
  if (agency !== 'agent' || row.blockerKind === 'master_or_peer') return '';
  return `Decided by an agent, not by the person asked: ${answered.note ?? 'no reason given'}. `;
}

async function datedHoldOn(
  requirementId: string | null,
  feedbackId: string | null,
  now: Date,
): Promise<{ why: string; until: Date } | null> {
  if (requirementId) return requirementDatedHoldOf(requirementId, now);
  if (!feedbackId) return null;
  const [newest] = await reasonedDecisionsOnItems('feedback', [feedbackId]);
  return newest?.until && newest.until > now ? { why: newest.why, until: newest.until } : null;
}

/**
 * An answer to a question on a requirement, or about a feedback item, reaches it as a decision in the answer's transaction
 * (JU-6). Only the newest decision is read as the item's hold, so the answer carries the date of a
 * dated hold in force on it rather than ending that hold (ISS-2406 c7); an item with none gets none.
 */
export async function recordOnRequirement(
  tx: Tx,
  row: QuestionRow,
  answered: QuestionStep,
  args: { by: string; agency: 'human' | 'agent' },
): Promise<void> {
  const requirementId = requirementOfQuestion(row);
  const feedbackId = feedbackOfQuestion(row);
  const said = answeredBody(answered).trim();
  if ((!requirementId && !feedbackId) || !said) return;
  const where = row.issueId
    ? ` on ${(await issueDisplayIds([row.issueId], tx)).get(row.issueId) ?? row.issueId}`
    : '';
  const decidedBy = whoDecided(row, answered, args.agency);
  const hold = await datedHoldOn(requirementId, feedbackId, new Date());
  const until = hold?.until.toISOString();
  const recorded = {
    projectId: row.projectId,
    authorId: args.by,
    agency: args.agency,
    decision: {
      decision: said,
      reason: `${decidedBy}The answer to the question asked${where}: ${answered.prompt}${hold ? ` The hold in force stands until ${until}: ${hold.why}` : ''}`,
      ...(answered.source ? { authority: answered.source.by } : {}),
      ...(until ? { reversedWhen: until } : {}),
    },
  };
  if (requirementId) await recordRequirementDecisionIn(tx, { ...recorded, requirementId });
  else if (feedbackId) await recordFeedbackDecisionIn(tx, { ...recorded, feedbackId });
}
