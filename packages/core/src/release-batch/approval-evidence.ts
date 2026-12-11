// ISS-1769 (FB-1076): the environment an approval's evidence names, checked against the project
// document. On a project that requires approval and declares no environment before production, the
// refusal names the config fix: nothing can satisfy the check there, so the owner must act on it.

import { releaseApprovalRequired, releaseThroughChangeRequests } from '@forge/contracts/releases';
import { bindingOf, environmentsOf } from '../project-config/promotion-path.js';
import type { ReleasePath } from '../project-config/release-path.js';
import { refuseRelease } from './refuse.js';

export const NO_PRE_PRODUCTION_FIX =
  'the project declares no environment before production, so approval has no reading to rest on: declare a pre-production environment in the project document, or turn approval.required off';

/**
 * The environment the evidence was read on, checked against the project: one before production on a
 * project that deploys, and none on one that releases by merging change requests (REQ-63), whose
 * approval rests on each request's head rather than on a deployed reading.
 */
export function evidenceEnvironmentOf(path: ReleasePath, name: string | undefined): string | null {
  const { document } = path;
  if (releaseThroughChangeRequests(document)) {
    if (name === undefined) return null;
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      `evidence names environment ${JSON.stringify(name)}, and this project releases by merging its change requests: nothing is deployed before the merge, so the approval rests on the requests' heads and names no environment. Send the evidence without \`environment\`.`,
      '/evidence/environment',
    );
  }
  // a promotion release (REQ-63 BC-11) rests on its request's head, judged where work lands
  const promotion =
    path.production !== null && bindingOf(path.production) === null && path.crossing !== null;
  if (name === undefined && promotion) return null;
  const envs = environmentsOf(document);
  const before = envs.filter((e) => e.declaration.tier !== 'production').map((e) => e.name);
  // with no environment before production there is no reading to name, so the fix is the message
  const fix =
    before.length === 0 && releaseApprovalRequired(document) ? `; ${NO_PRE_PRODUCTION_FIX}` : '';
  if (name === undefined) {
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      `evidence names no environment, and approval on this project rests on a reading from an environment before production: name the one it was read on${fix}.`,
      '/evidence/environment',
    );
  }
  const env = envs.find((e) => e.name === name);
  if (!env || env.declaration.tier === 'production') {
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      `evidence names environment ${JSON.stringify(name)}, which ${env ? 'is production itself' : 'the project document does not declare'}; approval rests on a reading from an environment before production (declared: ${before.join(', ') || 'none'})${fix}`,
    );
  }
  return name;
}
