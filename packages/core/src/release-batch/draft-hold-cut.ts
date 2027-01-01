// The master's hold on its next cut stops unattended cuts; a cut by hand says it went past (ISS-2279 c56).
import type { ReleaseCutAs } from '@forge/contracts/releases';
import { writeRunMetadata } from '../pipeline/index.js';
import { readDraftHold } from './draft-hold.js';
import { refuseRelease } from './refuse.js';
import { type HeldStanding, holdingAt } from './release-standing.js';

export interface CutHold {
  why: string;
  until: string;
  actor: string;
  at: string;
}

export async function standingCutHold(
  projectId: string,
  roster: readonly string[],
  now: Date,
): Promise<CutHold | null> {
  const draft = await readDraftHold(projectId, roster);
  if (!draft) return null;
  // work landing under a dated hold is held too: a judge phase is not broken by a landing (ISS-2279 c28)
  const held = holdingAt(draft.hold, now);
  return held ? cutHoldOf(draft.hold, held.until) : null;
}

function cutHoldOf(hold: HeldStanding, until: string): CutHold {
  return { why: hold.why, until, actor: hold.actor, at: hold.at };
}

async function admitPastCutHold(args: {
  projectId: string;
  issueIds: readonly string[];
  cutAs?: ReleaseCutAs | undefined;
}): Promise<CutHold | null> {
  const hold = await standingCutHold(args.projectId, args.issueIds, new Date());
  if (!hold || args.cutAs !== 'automatic') return hold;
  throw refuseRelease(
    'RELEASE_DRAFT_HELD',
    `The master holds the next release cut ${hold.until}: ${hold.why}. No unattended cut takes the work it holds; the cut resumes once the hold is lifted (POST /api/projects/${args.projectId}/releases/<version>/standing with \`decision: "lift"\`) or its date passes. A cut asked for by hand still goes through.`,
  );
}

export async function withCutHold<
  A extends { projectId: string; issueIds: readonly string[]; cutAs?: ReleaseCutAs | undefined },
  R extends { runId: string },
>(args: A, cut: (args: A) => Promise<R>): Promise<R & { heldOver?: CutHold }> {
  const hold = await admitPastCutHold(args);
  const made = await cut(args);
  if (!hold) return made;
  await writeRunMetadata(made.runId, { merge: { cutOverHold: hold }, touch: false });
  return { ...made, heldOver: hold };
}
