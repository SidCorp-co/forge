// What the release replay needs from a module a support file may not import (ISS-1528): the issues
// domain's way of sending a room-agent issue back to `reopen` where a check core ran failed on its
// work. The process entry hands it in at boot from `support-ports.ts`.

import { portSlot } from '../lib/port-slot.js';

export interface SupportReplayPorts {
  /** Send the issue a failed release check names back to `reopen`, or say the failure on it; whether it moved. */
  reopenOnCheckFail(input: {
    issueId: string;
    what: string;
  }): Promise<'reopened' | 'stays' | 'unknown'>;
}

const slot = portSlot<SupportReplayPorts>('support', 'provideSupportReplayPorts');
export const provideSupportReplayPorts = slot.provide;
export const supportReplay = slot.get;
