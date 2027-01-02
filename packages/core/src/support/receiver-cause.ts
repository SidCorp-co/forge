import { resolveFailureCause } from '@forge/contracts/failure-causes';
import type { RoomReceiverEnd } from '../conversations/index.js';
import { classifyFailure } from '../pipeline/index.js';

const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157)}…` : s);

/** A receiver turn's end as the room records it: a named cause and the box's words, never `unclassified` (ISS-2288 c184). */
export function receiverEndCause(
  end: Pick<RoomReceiverEnd, 'status' | 'failureReason' | 'failureDetail'>,
): string {
  if (end.status === 'completed') return 'the receiver ended its turn with the message unplaced';
  const said = end.failureDetail?.trim();
  const detail = said ? clip(said) : null;
  const recorded = resolveFailureCause(end.failureReason);
  const cause =
    recorded === 'unclassified' && detail ? classifyFailure({ error: detail }).cause : recorded;
  const named =
    cause !== 'unclassified'
      ? cause
      : detail
        ? 'an error no known cause matches'
        : 'no cause its box reported';
  return `the receiver turn ended ${end.status} (${named})${detail && detail !== cause ? `: ${detail}` : ''}`;
}

/** A turn that failed is the receiver's outage, not its messages' fault: they stay owed until it answers again. */
export const receiverDown = (end: Pick<RoomReceiverEnd, 'status'>): boolean =>
  end.status === 'failed';
