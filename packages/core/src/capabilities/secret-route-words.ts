// How a stored secret is read, as the capability check words it (ISS-2219): acting, testing or neither.

import { readersHow } from '../project-config/index.js';
import type { SecretRoute } from './holdings.js';

const READER_NAMES = { master: "the project's master", runs: 'a declared run' } as const;

export function secretWhat(route: SecretRoute | undefined): string {
  if (route?.acting) {
    return `an acting secret, read by ${route.acting.map((r) => READER_NAMES[r]).join(' or ')} with no testing profile`;
  }
  if (route && route.profiles.length > 0) {
    return `a testing secret, read through testing profile ${route.profiles.join(', ')}`;
  }
  return 'a stored project secret that no acting declaration and no testing profile names: held, and no agent reads its value';
}

export function secretDoor(projectId: string, ref: string, route: SecretRoute | undefined): string {
  if (route?.acting) return readersHow(projectId, ref, route.acting);
  if (route && route.profiles.length > 0) {
    return `read it as an actor of testing profile ${route.profiles.join(', ')}: forge-runner api 'jobs/self/testing-profiles/<profile>/secrets?actor=<actor>'`;
  }
  return `no read route: a project owner declares it in the project document's \`actingSecrets\` or names it in a testing profile (GET, then PUT /api/projects/${projectId}/config)`;
}
