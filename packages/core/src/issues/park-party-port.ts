// Whom a park's own questions are put to (ISS-2282 c36, c54): the questions context owns the rows and
// the issue kernel imports no domain, so the composition root fills this at boot (`work-ports.ts`).

import type { SQL, SQLWrapper } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { portSlot } from '../lib/port-slot.js';

export interface ParkParty {
  blockerKind: 'human' | 'machine' | 'master_or_peer';
  askedOfUserId: string | null;
  waitsOnName: string | null;
}

const slot = portSlot<{
  openParkParties: (
    executor: Tx,
    issueId: string,
  ) => Promise<
    Array<ParkParty & { questionId: string; awaitsDesign: unknown; awaitsMerge: unknown }>
  >;
  readdressParkQuestions: (
    executor: Tx,
    args: ParkParty & { issueId: string; questionIds: readonly string[] },
  ) => Promise<string[]>;
  outsiderAwaitedOf: (issueId: SQLWrapper) => SQL;
}>('issues park-party', 'provideParkPartyPort');
export const provideParkPartyPort = slot.provide;
export const openParkParties = slot.port('openParkParties');
export const readdressParkQuestions = slot.port('readdressParkQuestions');
export const outsiderAwaitedOf = slot.port('outsiderAwaitedOf');
