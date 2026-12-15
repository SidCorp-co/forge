// What a person waits on a master for, read for its pass (`masters/owed.ts`): a case waiting on it
// (ISS-1536 phase 3), and the rule findings the daily run owes it. Composed here, the one place `masters`
// is given what `support`, `cases` and `knowledge` hold; split out of `execution-ports.ts` to hold its length.

import { casesOwedMaster } from './cases/index.js';
import { readRuleLedgerCheck } from './knowledge/index.js';
import type { MastersPorts } from './masters/index.js';
import { roomAsksOwed, ruleFindingsOwed, workOrdersOwed } from './support/index.js';

export const casesOwedPorts: Pick<
  MastersPorts,
  'casesOwed' | 'roomAsksOwed' | 'workOrdersOwed' | 'ruleFindingsOwed'
> =
  {
    casesOwed: (projectId) => casesOwedMaster(projectId),
    roomAsksOwed: (projectId) => roomAsksOwed(projectId),
    workOrdersOwed: (projectId) => workOrdersOwed(projectId),
    ruleFindingsOwed: async (projectId) =>
      ruleFindingsOwed(projectId, await readRuleLedgerCheck(projectId)),
  };
