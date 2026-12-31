// A park asking a person is held to the ask door's class rule (REQ-133 BC-4, `questions/owed.ts:owedBlockerOf`).

import type { QuestionRefusalCode } from '@forge/contracts/questions';
import { SERIOUS } from '@forge/contracts/who-owes';
import { refuser } from '../lib/refusal.js';
import type { ParkOwed } from './park-owed.js';

const refuse = refuser<QuestionRefusalCode>('QUESTION_REFUSED');

/** Refuses, writing nothing, an agent's park that would ask a person what the agent may decide. */
export function refuseRoutinePark(
  owed: Pick<ParkOwed, 'blockerKind' | 'because'>,
  serious: true | undefined,
): void {
  if (owed.blockerKind !== 'human' || serious) return;
  throw refuse(
    'QUESTION_AGENT_DECIDES',
    `this park would ask a person (${owed.because}), and an agent asks a person, on any project, only what only a person owns (${SERIOUS}), marked \`serious: true\`; nothing was written. A choice inside the work is yours: decide it, record the decision on the issue and carry on, or park on the master with \`waitsOn: "master"\`. Where it is one only a person owns, park again with \`serious: true\`; where a rule of this project names the person's act, ask it at POST /api/questions naming \`rule\`, then park with no \`needs\``,
    '/serious',
  );
}
