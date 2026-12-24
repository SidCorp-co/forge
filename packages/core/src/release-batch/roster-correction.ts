// A shipped release's roster corrected after the fact (ISS-1671, ISS-1594, REQ-119): the issues whose
// landing a tagged release's head already holds, omitted from its recorded roster, are recorded as
// shipped in it, in one call that says who and why. With `from`, issues a release lists and did not
// carry are moved onto the release that did, the reason kept in both releases' history (ISS-2204). Each issue passes every check a single
// shipped-in record passes (`shipped-in.ts:recordShippedIn`: a release that shipped, cut no earlier
// than the landing) and is settled one by one: one a record refuses is named with its refusal and the
// rest still settle, so the correction is never silent about the issue it did not place.

import { isRefusal, refusalCodeOf } from '../lib/refusal.js';
import { reasonOf } from './refuse.js';
import { recordShippedIn } from './shipped-in.js';
import { correctShippedIn } from './shipped-in-correct.js';

export interface RosterCorrectionResult {
  version: string;
  settled: string[];
  refused: Array<{ issueId: string; code: string | null; reason: string }>;
}

export async function correctRoster(args: {
  projectId: string;
  version: string;
  userId: string;
  issueIds: readonly string[];
  /** Why the recorded roster was incomplete. */
  reason: string;
  /** What shows the head holds each landing: the git command and its answer. */
  evidence: string;
  /** The release that lists the issues now and did not carry them: each is moved off it onto `version`, closed as it is (ISS-2204). */
  from?: string | undefined;
}): Promise<RosterCorrectionResult> {
  const settled: string[] = [];
  const refused: RosterCorrectionResult['refused'] = [];
  const evidence = `roster correction by ${args.userId}: ${args.reason}; ${args.evidence}`;
  for (const issueId of new Set(args.issueIds)) {
    try {
      if (args.from !== undefined) {
        await correctShippedIn({
          projectId: args.projectId,
          issueId,
          version: args.version,
          corrects: args.from,
          reason: args.reason,
          evidence: args.evidence,
          userId: args.userId,
        });
        settled.push(issueId);
        continue;
      }
      await recordShippedIn({
        projectId: args.projectId,
        issueId,
        version: args.version,
        evidence,
        userId: args.userId,
      });
      settled.push(issueId);
    } catch (err) {
      if (!isRefusal(err)) throw err;
      refused.push({ issueId, code: refusalCodeOf(err), reason: reasonOf(err) });
    }
  }
  return { version: args.version, settled, refused };
}
