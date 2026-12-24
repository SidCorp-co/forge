import type { SensitiveDataLevel } from '@forge/contracts/data-policy';
import type { ActorAgency } from '@forge/contracts/permissions';
import { EGRESS_WITHHELD_TEXT, type EgressReader, egressReading } from '../lib/data-egress.js';

export const WITHHELD = EGRESS_WITHHELD_TEXT;

export type ReadDoor = Pick<EgressReader, 'providerBound'>;

// Every provider-bound feedback read passes `lib/data-egress.ts:egressReading`
export function feedbackEgress(
  level: SensitiveDataLevel,
  agency: ActorAgency,
  door: ReadDoor = {},
) {
  return egressReading(level, { agency, providerBound: door.providerBound }, 'feedback');
}
