// The two things a person waits on a master for, read for its pass (`masters/owed.ts`): a room agent's
// ask, and a case waiting on it (ISS-1536 phase 3). Composed here, the one place `masters` is given
// what `support` and `cases` hold; split out of `execution-ports.ts` to hold its length.

import { casesOwedMaster } from './cases/index.js';
import { readRuleLedgerCheck } from './knowledge/index.js';
import type { MastersPorts } from './masters/index.js';
import { masterAsksOf, ruleFindingsOwed } from './support/index.js';

export const asksOwedPorts: Pick<MastersPorts, 'agentAsksOwed' | 'casesOwed' | 'ruleFindingsOwed'> =
  {
    agentAsksOwed: async (projectId) => (await masterAsksOf(projectId, 'open')).asks,
    casesOwed: (projectId) => casesOwedMaster(projectId),
    ruleFindingsOwed: async (projectId) =>
      ruleFindingsOwed(projectId, await readRuleLedgerCheck(projectId)),
  };
