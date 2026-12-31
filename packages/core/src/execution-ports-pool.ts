// What a pool prepare needs from above `jobs` (ISS-1651): the steward token it mints under its
// hold, the revoke of a never-started job's tokens when its hold is given back, and the master
// session check a box's `/fail` of a job it could not prepare is admitted by. Split out of
// `execution-ports.ts` to hold its length.

import { assertMasterSessionHeld } from './devices/index.js';
import type { provideJobsPorts } from './jobs/index.js';
import { maskSensitiveValues, orgSecretValuesForScrub } from './project-config/index.js';
import { revokeUnstartedJobTokens, stewardJobCredential } from './steward/index.js';

type JobsPorts = Parameters<typeof provideJobsPorts>[0];

export const poolPreparePorts: Pick<
  JobsPorts,
  | 'stewardJobCredential'
  | 'revokeUnstartedJobTokens'
  | 'assertMasterSessionHeld'
  | 'orgSecretValues'
  | 'maskSensitiveValues'
> = {
  stewardJobCredential,
  revokeUnstartedJobTokens,
  assertMasterSessionHeld,
  // a claimed job's prompt and output are masked by these (REQ-146 BC-1)
  orgSecretValues: orgSecretValuesForScrub,
  maskSensitiveValues,
};
