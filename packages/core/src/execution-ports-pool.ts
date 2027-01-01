// What a pool prepare needs from above `jobs` (ISS-1651): the steward token it mints under its
// hold, the revoke of a never-started job's tokens when its hold is given back, and the master
// session check a box's `/fail` of a job it could not prepare is admitted by; and a stopped steward
// job's asked retry (ISS-2420), which only the steward module can queue. Split out of
// `execution-ports.ts` to hold its length.

import { assertMasterSessionHeld } from './devices/index.js';
import type { provideJobsPorts } from './jobs/index.js';
import { provideSensitiveMask } from './lib/sensitive-mask.js';
import { maskSensitiveValues, orgSecretValuesForScrub } from './project-config/index.js';
import {
  retryStewardJob,
  revokeUnstartedJobTokens,
  stewardJobCredential,
} from './steward/index.js';

type JobsPorts = Parameters<typeof provideJobsPorts>[0];

export const poolPreparePorts: Pick<
  JobsPorts,
  | 'stewardJobCredential'
  | 'revokeUnstartedJobTokens'
  | 'assertMasterSessionHeld'
  | 'orgSecretValues'
  | 'retryStewardJob'
> = {
  stewardJobCredential,
  retryStewardJob,
  revokeUnstartedJobTokens,
  assertMasterSessionHeld,
  orgSecretValues: orgSecretValuesForScrub,
};

export const wireSensitiveMask = () => provideSensitiveMask(maskSensitiveValues);
