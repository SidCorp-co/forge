// A seat waits in a case for the next message (ISS-1536 phase 2): the room agent holds one turn's
// tool call on `case_wait` instead of polling, and the call ends on the first message past the one it
// has read, or at the bound, never later. The wait reads the record; it wakes nothing and writes nothing.

import type { CaseRefusal, CaseView } from '@forge/contracts/cases';
import { SUPPORT_CASE_WAIT_SECONDS } from '@forge/contracts/support-case';
import { type CaseActor, caseReader } from './access.js';
import { caseRowOf, caseView, projectsOfCase, seatOfRow, seatsOf } from './read.js';

/** How long one wait holds before it answers that nothing came: the bound a tool call can afford. */
export const CASE_WAIT_TIMEOUT_MS = SUPPORT_CASE_WAIT_SECONDS * 1000;

/** How often a held wait reads the case's last message number. */
export const CASE_WAIT_POLL_MS = 500;

export interface CaseWait {
  /** Whether a message past `after` was said before the bound. */
  arrived: boolean;
  /** True when the bound passed with nothing said: read again, or wait again from the same `after`. */
  timedOut: boolean;
  /** The case with only the messages past `after`. */
  case: CaseView;
}

export type CaseWaitOutcome =
  | { ok: true; value: CaseWait }
  | { ok: false; refusals: CaseRefusal[] };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Hold until the case has a message past `after`, or is resolved, or the bound passes. A case the
 * caller may not read is absent, as every case read answers it.
 */
export async function waitInCase(
  actor: CaseActor,
  caseId: string,
  after: number,
  bound: { timeoutMs?: number; pollMs?: number } = {},
): Promise<CaseWaitOutcome> {
  const timeoutMs = bound.timeoutMs ?? CASE_WAIT_TIMEOUT_MS;
  const pollMs = bound.pollMs ?? CASE_WAIT_POLL_MS;
  const started = Date.now();
  for (;;) {
    const row = await caseRowOf(caseId);
    const seats = row ? (await seatsOf(caseId)).map(seatOfRow) : [];
    if (!row || !(await caseReader(actor, projectsOfCase(row, seats)))) {
      return {
        ok: false,
        refusals: [
          {
            code: 'CASE_NOT_FOUND',
            path: '/caseId',
            detail: `no case ${caseId} is readable with this credential`,
          },
        ],
      };
    }
    const arrived = row.lastSeq > after;
    const elapsed = Date.now() - started;
    if (arrived || row.state === 'resolved' || elapsed >= timeoutMs) {
      return {
        ok: true,
        value: {
          arrived,
          timedOut: !arrived && row.state !== 'resolved',
          case: await caseView(row, after),
        },
      };
    }
    await sleep(Math.min(pollMs, timeoutMs - elapsed));
  }
}
