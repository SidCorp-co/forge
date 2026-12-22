// What a gates page says of a failed deploy that raised the profile: one line a person reads
// (REQ-43 BC-11). Pure, so a test reads it without the database.

/**
 * What a gates page says of a failed deploy that raised the profile: the outcome, in a line a person
 * reads (REQ-43 BC-11). The deployment ids, the commits compared and the URL read stay on the run
 * the change's `ref` names, which holds the full account.
 */
export function deployFailedReason(targetLabel: string): string {
  return `The deploy of \`${targetLabel}\` failed.`;
}

/** A raise recorded before the reason was a line (ISS-496) carries the run's whole account; it reads as the line. */
const LEGACY_DEPLOY_FAILED = /^deploy of target `([^`]+)` \(deployment [^)]+\) failed: /;

/** The reason a change row is read with: a person's own as written, a failed-deploy raise as the line. */
export function gateChangeReason(cause: string, reason: string): string {
  const legacy = cause === 'deploy_failed' ? LEGACY_DEPLOY_FAILED.exec(reason) : null;
  return legacy?.[1] ? deployFailedReason(legacy[1]) : reason;
}
