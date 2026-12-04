// A master's words in a room are posted only as a named report a record backs (ISS-1568): a master
// answers no one in a room, its facts go to the room's agent (master-tells), and `report` names a
// release of the project or a day its daily review fired. Tests of the post door's mechanics post each
// as the report of a release of its own, which this seeds, since one report key updates its own earlier
// post in place.

import { createTestRelease } from './factories.js';

let n = 0;

/** A report key of a release of `projectId` no earlier post of the run named, recorded now. */
export async function reportKeyFor(projectId: string): Promise<{ report: string }> {
  const version = `0.9.${++n}`;
  await createTestRelease(projectId, version, [], new Date());
  return { report: `release ${version}` };
}

/** `body` as a report of its own, unless it names one. */
export async function reportedFor(
  projectId: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  return { ...(await reportKeyFor(projectId)), ...(body as Record<string, unknown>) };
}
