// Whether a seat a case would wait on has anybody to take it (FB-1531): a converted room has no room
// agent, so a wait on room_agent there is owed by nobody. The answer is the support domain's, handed in
// at boot (`support-ports.ts`); read inside a call, so this file loads no other domain.

import type { CaseRole } from '@forge/contracts/cases';

/** Why nobody takes `role` for `projectId`, or null where someone does. */
export type SeatAbsence = (projectId: string, role: CaseRole) => Promise<string | null>;

let absence: SeatAbsence = async () => null;

export function provideCaseSeatAbsence(read: SeatAbsence): void {
  absence = read;
}

export const seatAbsence: SeatAbsence = (projectId, role) => absence(projectId, role);
