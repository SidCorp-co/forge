import { agrees } from '../lib/plural.js';
import type { ParkAnswerOwed } from './ports.js';

/**
 * A park over an answer already given (REQ-130 BC-3): the issue waits at `needs_info` on an open
 * question and a comment was written after it was parked, so the owner's ruling, or one an agent
 * relayed, may already be on the issue. Core answers nothing for anyone; the master reads the
 * comment and, where it settles the question, answers it with the reason, which returns the park to
 * the status it left.
 */
export function parkAnswersLine(parks: readonly ParkAnswerOwed[] | undefined): string {
  if (!parks || parks.length === 0) return '';
  const named = parks.map(
    (p) =>
      `${p.key} ${p.comments} comment${agrees(p.comments, '', 's')} since it was parked, question${agrees(p.questionIds.length, '', 's')} ${p.questionIds.join(', ')}`,
  );
  return ` ${parks.length} parked issue${agrees(parks.length, '', 's')} may already hold ${agrees(parks.length, 'its answer', 'their answers')} (${named.join('; ')}): read each issue's comments (\`forge-runner api issues/<id>/comments\`). Where one settles the question, answer it with the reason naming that comment (\`forge-runner api questions/<id>/answer -X POST\`, the round it is on and \`note\`): the park returns to the status it left, and nobody is asked twice. Where one rules the issue stays parked (its condition is not met), answer with \`stillWaits: { reason }\` too, so the park stays parked and is not counted again. Where none does, say what is still missing on the issue.`;
}
