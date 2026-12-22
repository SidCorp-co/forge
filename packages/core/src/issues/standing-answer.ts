import type { IssueAttentionGroup } from '@forge/contracts/issue-standing';
import { type Said, say } from '@forge/contracts/said';
import { holdersWho, nobodyHoldsAct } from '@forge/contracts/standing';
import type { IssueStandingInput, IssueWaitingOn } from './standing.js';
import { wait } from './standing-wait.js';

const NO_ACT = say('standing.act.none');
const NOBODY = say('standing.who.nobody');

/**
 * A question a person owes, as the issue reads it: it waits on the answer (or the decision, or what is
 * supplied), never on a person's act and never naming who gives it. The question is asked where it
 * lives, as a decision in Needs you on the requirement or feedback item it is about, else as the
 * project's question (REQ-68 BC-4, BC-6; ISS-687's judge at dev.485 read "orchestrator, qa · answer
 * a question" on four parked rows). Queued while someone holds project.write, the answer route's
 * floor (`questions/routes.ts`); stuck where nobody does, the rule naming where it is granted. A question
 * asked of one member alone (a product decider, ISS-1978) waits on that member by name.
 */
export function answerTurn(
  people: Pick<IssueStandingInput, 'writers' | 'askedOf'>,
  owed: Said,
  rule: Said,
): { group: IssueAttentionGroup; waitingOn: IssueWaitingOn } {
  const permission = 'project.write' as const;
  if (people.askedOf) {
    return {
      group: 'queued',
      waitingOn: wait('person', holdersWho([people.askedOf]), NO_ACT, rule),
    };
  }
  if (people.writers.length === 0) {
    return {
      group: 'stuck',
      waitingOn: wait(
        'answer',
        owed,
        NO_ACT,
        say('issues.rule.noWriter', { rule, perm: permission }),
      ),
    };
  }
  return { group: 'queued', waitingOn: wait('answer', owed, NO_ACT, rule) };
}

/**
 * A person's act the release owes, by its holders' names, grouped `queued` as a wait on them, never on
 * the viewer; else nobody's, said with where the permission is granted, never "A project writer"
 * naming no one (FB-104). It asks project.write.
 */
export function forPerson(
  people: Pick<IssueStandingInput, 'writers'>,
  act: Said,
  rule: Said,
): { group: IssueAttentionGroup; waitingOn: IssueWaitingOn } {
  const permission = 'project.write' as const;
  const holders = people.writers;
  if (holders.length === 0) {
    return {
      group: 'stuck',
      waitingOn: wait(
        'none',
        NOBODY,
        nobodyHoldsAct(act, permission),
        say('issues.rule.noWriter', { rule, perm: permission }),
      ),
    };
  }
  return { group: 'queued', waitingOn: wait('person', holdersWho(holders), act, rule) };
}
