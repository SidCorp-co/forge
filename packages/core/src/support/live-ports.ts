// What the live-work acts need from modules a support file may not import (ISS-1516): the runs that
// stand now and the wake of a project's masters. The process entry hands them in at boot from
// `support-ports.ts`; they are read inside a call, so this file loads neither module.

import type { RunStandingList } from '@forge/contracts/run-standing';
import type { ServerDataReadRequest, ServerDataReadView } from '@forge/contracts/server-data-reads';
import { portSlot } from '../lib/port-slot.js';

export interface SupportLivePorts {
  /** The runs standing in a project, as its Runs screen lists them, read for no viewer. */
  listLiveRuns(projectId: string, limit: number): Promise<RunStandingList>;
  /** Wake the masters a project's machines hold; how many boxes and how many heard it. */
  wakeProjectMasters(projectId: string): Promise<{ boxes: number; delivered: number }>;
  readServerData(
    projectId: string,
    actor: { id: string; agency: 'agent' },
    request: ServerDataReadRequest,
  ): Promise<
    | { ok: true; data: ServerDataReadView }
    | { ok: false; refusals: readonly { code: string; path: string; detail: string }[] }
  >;
  /** The deploy state of the project's own services on server-agent machines, read-only. */
  serviceDeployStates(projectId: string): Promise<readonly object[]>;
  /** Why a person may not decide this held server order (not in its machine's set), or null. */
  orderApproverFault(
    projectId: string,
    commandId: string,
    userId: string,
  ): Promise<{ code: string; path: string; detail: string } | null>;
}

const slot = portSlot<SupportLivePorts>('support', 'provideSupportLivePorts');
export const provideSupportLivePorts = slot.provide;
export const supportLive = slot.get;
