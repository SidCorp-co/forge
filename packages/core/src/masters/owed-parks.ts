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
  const open = parks.filter((p) => !p.held);
  const kept = parks.filter((p) => p.held);
  return parkOpenLine(open) + parkKeptLine(kept);
}

const named = (parks: readonly ParkAnswerOwed[]) =>
  parks
    .map(
      (p) =>
        `${p.key} ${p.comments} comment${agrees(p.comments, '', 's')} since it was ${p.held ? 'kept parked' : 'parked'}, question${agrees(p.questionIds.length, '', 's')} ${p.questionIds.join(', ')}`,
    )
    .join('; ');

function parkOpenLine(parks: readonly ParkAnswerOwed[]): string {
  if (parks.length === 0) return '';
  return ` ${parks.length} parked issue${agrees(parks.length, '', 's')} may already hold ${agrees(parks.length, 'its answer', 'their answers')} (${named(parks)}): read each issue's comments (\`forge-runner api issues/<id>/comments\`). Where one is the asked person's own ruling, answer with it (\`forge-runner api questions/<id>/answer -X POST\`: the round it is on, its option or \`text\`, and \`note\` naming that comment): the park returns to the status it left, and nobody is asked twice; where the ruling is that it stays parked, send \`stillWaits: { reason }\` beside that answer. Where no comment is their ruling, send no \`optionId\` and no \`text\`, which would answer and close their question: post \`{ "round": <n>, "stillWaits": { "reason": "…" } }\` alone, and the question stays open and these comments are not counted again. Where none does, say what is still missing on the issue.`;
}

/** A park kept by \`stillWaits\` has no open question to answer: a comment that meets its condition is acted on by a move. */
function parkKeptLine(parks: readonly ParkAnswerOwed[]): string {
  if (parks.length === 0) return '';
  return ` ${parks.length} parked issue${agrees(parks.length, '', 's')} kept waiting on a condition ${agrees(parks.length, 'has', 'have')} a comment since (${named(parks)}): read each issue's comments. Where one says the condition is met, return it to the status it left (\`forge-runner api issues/<id>/transition -X POST\`, \`reason\` naming that comment). Where it is not met, or the issue is dated by a decision \`until\`, leave it parked.`;
}
