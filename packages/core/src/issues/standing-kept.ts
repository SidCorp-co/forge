import type { Said } from '@forge/contracts/said';
import { say } from '@forge/contracts/said';
import type { AnsweredWait } from './answered-wait.js';
import type { IssueStandingInput } from './standing.js';
import { answerTurn } from './standing-answer.js';
import { wait } from './standing-wait.js';

const NO_ACT = say('standing.act.none');

// a kept hold on a person names only the one it waits on, never every writer (ISS-1936)
export function keptPersonTurn(
  w: AnsweredWait,
  p: Pick<IssueStandingInput, 'writers' | 'askedOf' | 'projectOwner'>,
  rule: Said,
  otherParty: (people: typeof p, act: Said, rule: Said) => ReturnType<typeof answerTurn>,
): ReturnType<typeof answerTurn> {
  const supply = say('issues.standing.who.supply');
  if (p.askedOf) return answerTurn(p, supply, rule);
  if (w.party) {
    const who = say('standing.who.named', { name: w.party });
    return { group: 'queued', waitingOn: wait('person', who, NO_ACT, rule) };
  }
  if (w.otherParty) return otherParty(p, NO_ACT, rule);
  if (!w.orchestrator && p.projectOwner) {
    return answerTurn({ ...p, askedOf: p.projectOwner }, supply, rule);
  }
  return answerTurn(p, supply, rule);
}
