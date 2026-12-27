// ISS-1769 (FB-1076), ISS-1775: the environment an approval's evidence names, checked against the
// project document. A project that declares no environment before production has no reading to
// name, so its approval rests on the commit and the reading alone and names none (as a release that
// merges change requests does); naming an environment there is refused by name, with what to declare.

import { releaseThroughChangeRequests } from '@forge/contracts/releases';
import { RefusalError } from '../lib/refusal.js';
import { bindingOf, environmentsOf, type ReleasePath } from '../project-config/index.js';
import { refuseRelease } from './refuse.js';

export const NO_PRE_PRODUCTION_FIX =
  'the project declares no environment before production, so its approval rests on the commit and the reading alone and names no environment: send the evidence without `environment`, or declare a pre-production environment in the project document to name one';

/**
 * The environment the evidence was read on, checked against the project: one before production on a
 * project that deploys and declares one, and none on one that releases by merging change requests
 * (REQ-63), whose approval rests on each request's head, or that declares no environment before
 * production (ISS-1775), whose approval rests on the commit and the reading.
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
  // with no environment before production there is no reading to name: the approval names none
  if (before.length === 0 && name === undefined) return null;
  const fix = before.length === 0 ? `; ${NO_PRE_PRODUCTION_FIX}` : '';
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

/** Whether an approval on this path is asked with no environment in its evidence. */
export function namesNoEnvironment(path: ReleasePath): boolean {
  try {
    return evidenceEnvironmentOf(path, undefined) === null;
  } catch (err) {
    if (err instanceof RefusalError) return false;
    throw err;
  }
}
