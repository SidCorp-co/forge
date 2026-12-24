// A shipped release's roster corrected after the fact (ISS-1671, ISS-1594, REQ-119): the issues whose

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
  reason: string;
  evidence: string;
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
