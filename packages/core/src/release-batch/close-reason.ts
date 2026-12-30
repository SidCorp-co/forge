// The reason a release's close writes on the issue's kernel move: short, naming the release, never the
// account (ISS-2348, ISS-2276 c64). The account goes on the issue's notice and the release's ledger;
// a free-text reason is history a reader scans, and a whole account there failed the insert.

import type { Db } from '../db/client.js';
import { unjudgedAtRelease } from '../issues/index.js';
import { criteriaList } from './landing-coverage.js';

/** The close of an issue a release its agent recorded carried. */
export function recordedCloseReason(version: string): string {
  return `Released as ${version}, recorded by the agent that performed it; its account is on the issue's notice.`;
}

/** The close of an issue into a release that shipped without closing it (`shipped-in.ts:shipInto`). */
export function shippedIntoCloseReason(version: string): string {
  return `Released as ${version}, closed into it after it shipped; why is on the issue's notice.`;
}

/**
 * A release's close reason naming the criteria it closes unjudged (ISS-2383): their landing claims
 * them, and they are judged after the ship (REQ-45 BC-2). An unbuilt one never closes
 * (`issues/release-close-unbuilt.ts`). `reason` as given where none goes out unjudged.
 */
export async function withUnjudgedSaid(
  executor: Pick<Db, 'execute'>,
  issueId: string,
  runId: string,
  reason: string | undefined,
): Promise<string | undefined> {
  const { unjudged } = await unjudgedAtRelease(executor, issueId, runId);
  if (unjudged.length === 0) return reason;
  const said = `Went out unjudged: ${criteriaList(unjudged)}, built by its landing and judged after the ship.`;
  return reason ? `${reason} ${said}` : said;
}
