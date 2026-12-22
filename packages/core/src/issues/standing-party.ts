// Whom a park's words or a kept hold place a wait on, by name (ISS-1863, ISS-1936): the member a park
// names, the project's members for a role, the owner only where he is the one stated or asked.

import type { WaitsOnParty } from '@forge/contracts/questions';
import { holdHolders, partyOfWords } from './park-owed.js';
import type { IssueStandingInput } from './standing.js';

type Roster = Pick<IssueStandingInput, 'writers' | 'ownerName' | 'memberNames'>;

/** The project's members other than its owner, by name; the writers less the owner where the read gave none. */
export function membersOf(input: Roster): readonly string[] {
  const names = input.memberNames ?? input.writers.filter((w) => w !== input.ownerName);
  return names.length > 0 ? names : input.writers;
}

/** The names an `on_hold` park's reason places its wait on, or null where it names the master's side. */
export function parkedOnNames(input: Roster, reason: string): readonly string[] | null {
  const party = partyOfWords(reason, membersOf(input));
  if (party?.kind === 'member') return [party.name];
  return party?.kind === 'role' ? membersOf(input) : null;
}

/** The names a kept hold asks, or null where every writer may supply it. */
export function keptOnNames(
  input: Roster,
  hold: { reason: string; waitsOn?: WaitsOnParty | undefined },
): string[] | null {
  return holdHolders(hold, { owner: input.ownerName, members: membersOf(input) });
}
