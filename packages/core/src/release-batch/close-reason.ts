// The reason a release's close writes on the issue's kernel move: short, naming the release, never the
// account (ISS-2348, ISS-2276 c64). The account goes on the issue's notice and the release's ledger;
// a free-text reason is history a reader scans, and a whole account there failed the insert.

/** The close of an issue a release its agent recorded carried. */
export function recordedCloseReason(version: string): string {
  return `Released as ${version}, recorded by the agent that performed it; its account is on the issue's notice.`;
}

/** The close of an issue into a release that shipped without closing it (`shipped-in.ts:shipInto`). */
export function shippedIntoCloseReason(version: string): string {
  return `Released as ${version}, closed into it after it shipped; why is on the issue's notice.`;
}
