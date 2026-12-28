import { agrees } from '../lib/plural.js';
import type { PersonQuestionOwed, StaleWorkOwed, UnaskedWaitOwed } from './ports.js';

/** Unblocked work idle 12 hours: core moves none of it, it names each issue and the master decides (REQ-130 BC-2). */
export function staleWorkLine(stale: readonly StaleWorkOwed[] | undefined): string {
  if (!stale || stale.length === 0) return '';
  const named = stale.map((s) => `${s.key} ${s.hours} h at \`${s.status}\`, held by ${s.holder}`);
  return ` ${stale.length} unblocked issue${agrees(stale.length, ' has', 's have')} sat 12 hours or more with no move and no run (${named.join('; ')}): none is blocked and no person owes an answer on it, so each is yours to move now. Take it, or hand it back for the next dispatch, or hold it at \`on_hold\` with the reason and what ends the hold, or, where it waits on a person or a date, record that as a decision naming who and until when (\`reason\` and \`until\`). A comment does not restart the clock; a move or a run does. At 24 hours the owner is told, one line per issue that is still silent.`;
}

export function unaskedWaitLine(waits: readonly UnaskedWaitOwed[] | undefined): string {
  if (!waits || waits.length === 0) return '';
  const named = waits.map((w) => `${w.key} on ${w.who}, ${w.hours} h at \`${w.status}\``);
  return ` Rule \`${waits[0]?.rule ?? 'person-wait-unasked'}\`: ${waits.length} issue${agrees(waits.length, ' waits', 's wait')} on a named person and no question has gone to them (${named.join('; ')}). A wait on a person is a question you ask in the same pass: open it as a question on the issue (\`forge-runner api questions -X POST -d '{"issueId":"<id>","prompt":"<the question, naming the person>","options":[{"id":"a","label":"<one way>","authority":"writer","bindsTo":"this_call","executedBy":"agent"},{"id":"b","label":"<another>","authority":"writer","bindsTo":"this_call","executedBy":"agent"}],"recommendedOptionId":"a"}'\`), and the issue is asked from then on; the owner reads it on his Needs you. Where the person is a team member in the project's room, put the same question to them there too, in one block (guide \`room-reply\`, \`forge-runner api projects/<projectId>/support/master-posts -X POST -d '{"rid":"<the room>","text":"<the question>"}'\`), and settle the question with your reply naming their answer (\`"answers":["<their message>"],"settles":{"question":"<its id>","option":"<the option their words pick>"}\`). The owner is told at 12 hours of silence; if the issue does not wait on a person, record a decision that says what it does wait on.`;
}

export const PERSON_QUESTIONS_LISTED_MAX = 8;

export function personQuestionsLine(questions: readonly PersonQuestionOwed[] | undefined): string {
  if (!questions || questions.length === 0) return '';
  const linked = new Map<string, PersonQuestionOwed[]>();
  const firsts: PersonQuestionOwed[] = [];
  for (const q of questions) {
    const first = q.facts.duplicateOf;
    if (first && questions.some((x) => x.id === first))
      linked.set(first, [...(linked.get(first) ?? []), q]);
    else firsts.push(q);
  }
  const named = firsts.slice(0, PERSON_QUESTIONS_LISTED_MAX).map((q) => {
    const also = linked.get(q.id) ?? [];
    const facts = [
      `${q.facts.ageHours} h open`,
      q.on ? `on ${q.on}` : null,
      q.facts.namedDecider ? 'a named decider' : null,
      q.facts.heardSince
        ? `${q.facts.heardSince} message${agrees(q.facts.heardSince, '', 's')} in its thread since`
        : null,
      also.length > 0 ? `the same matter as ${also.map((x) => x.id).join(', ')}, one ask` : null,
    ].filter(Boolean);
    return `${q.id} (${facts.join(', ')})`;
  });
  const more = firsts.length - Math.min(firsts.length, PERSON_QUESTIONS_LISTED_MAX);
  return ` ${firsts.length} open question${agrees(firsts.length, ' waits', 's wait')} on a person (${named.join('; ')}${more > 0 ? `; and ${more} more, oldest first in \`forge-runner api questions?projectId=<projectId>&status=open\`` : ''}): core posts none of them. Read each (\`forge-runner api questions/<id>\`): put only a genuine owner decision to the owner yourself, once, in the room's language, in one block through the room bot (guide \`room-reply\`) and in the owner's daytime; where the record already answers it, it repeats another open one, or it is no decision of theirs, answer it or void it with the reason (\`forge-runner api questions/<id>/void -X POST\`) instead of asking again.`;
}
