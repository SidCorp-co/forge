// Whether a hold's condition still waits on what Forge reads (ISS-2343), which the stale clock asks
// before it counts a held row (`stale.ts:decidedWaits`): the masters context owns the reading and the
// issue kernel imports no domain, so the composition root fills this at boot (`work-ports.ts:provideHeldEventsPort`).

import { portSlot } from '../lib/port-slot.js';

const slot = portSlot<{
  /** The issues of `conditions` (id to its hold's condition) waiting on what Forge reads, none of it happened (`masters/hold-watch.ts`). */
  heldOnReadableEvents: (
    projectId: string,
    conditions: ReadonlyMap<string, string>,
  ) => Promise<ReadonlySet<string>>;
}>('issues held-events', 'provideHeldEventsPort');
export const provideHeldEventsPort = slot.provide;
export const heldOnReadableEvents = slot.port('heldOnReadableEvents');
