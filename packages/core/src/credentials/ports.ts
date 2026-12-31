// What the credentials module needs from the kernel above it, handed in by the process entry at
// boot: a platform module may not import the outbox, so a token change reaches it through here, nor
// the sessions a box runs, so the session a box credential's act was made in is named through here, and the seat a token
// arrived from is read by the permission kernel through here.

import { portSlot } from '../lib/port-slot.js';
import type { PatPrincipal } from '../middleware/require-pat.js';
import type { CallerSeat, NamedRun } from './pat-scope.js';

interface CredentialsPorts {
  /** Writes the `credential.tokenChanged` outbox event the WebSocket door pushes from. */
  tokenChanged(change: {
    userId: string;
    tokenId: string;
    change: 'created' | 'revoked' | 'used' | 'fenced';
    ts: string;
  }): Promise<void>;
  /**
   * The session a box credential's act was made in, named as its reads are
   * (`run-context-ports.ts:runOfCall`); null where none can be named (ISS-1251).
   */
  actSessionOf(caller: {
    deviceId: string;
    tokenId: string;
    projectId: string;
    fence: readonly string[] | null;
    asked: string | null;
  }): Promise<string | null>;
  /** The seat an agent's token arrived from (`permissions/caller-seat.ts:callerSeatOf`, ISS-2095). */
  callerSeatOf(
    caller: PatPrincipal,
    said: { job: string | undefined; run: string | undefined; seat?: string | undefined },
  ): Promise<CallerSeat | undefined>;
  /** The open run a write's `x-forge-run` names, refused by name where none (`permissions/call-run.ts`). */
  runNamedByCall(
    caller: Pick<PatPrincipal, 'deviceId' | 'boundProjectId' | 'projectIds'>,
    asked: string,
  ): Promise<NamedRun>;
}

const slot = portSlot<CredentialsPorts>('credentials', 'provideCredentialsPorts');
export const provideCredentialsPorts = slot.provide;
export const tokenChanged = slot.port('tokenChanged');
export const actSessionOf = slot.port('actSessionOf');
export const callerSeatOf = slot.port('callerSeatOf');
export const runNamedByCall = slot.port('runNamedByCall');
