// The master's hold on its next release cut, as a cut reads it (ISS-2279 c56, FB-1773). The hold is
// written on the draft (`draft-hold.ts:writeDraftHold`) and stood only on the release page and the
// master's reminders, so the sweep cut held work the moment its trigger was met. Here the cut door
// reads it: an unattended cut (the sweep, a schedule's tick) is refused by name while it stands, and
// a cut by hand goes through carrying the hold it went past. It stands as the page reads it
// (`release-standing.ts:holdingAt`): a condition until lifted, a date until it passes, and a dated
// hold ends early once an issue it did not hold joins the cut.

import type { ReleaseCutAs } from '@forge/contracts/releases';
import { writeRunMetadata } from '../pipeline/index.js';
import { readDraftHold } from './draft-hold.js';
import { refuseRelease } from './refuse.js';
import { type HeldStanding, holdingAt } from './release-standing.js';

/** A standing hold on the next cut: what it says, and the words for until when. */
export interface CutHold {
  why: string;
  /** `until 2026-12-31` or `while <condition>`. */
  until: string;
  actor: string;
  at: string;
}

/** The hold standing on the project's next cut of `roster` at `now`, or null. */
export async function standingCutHold(
  projectId: string,
  roster: readonly string[],
  now: Date,
): Promise<CutHold | null> {
  const draft = await readDraftHold(projectId, roster);
  if (!draft) return null;
  if (draft.hold.until && draft.joined.length > 0) return null;
  const held = holdingAt(draft.hold, now);
  return held ? cutHoldOf(draft.hold, held.until) : null;
}

function cutHoldOf(hold: HeldStanding, until: string): CutHold {
  return { why: hold.why, until, actor: hold.actor, at: hold.at };
}

/** An unattended cut refused while the hold stands; a cut by hand answers with the hold it went past. */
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

/**
 * One cut, read against the hold first: an unattended one is refused by name before anything is read
 * or claimed, and a cut by hand goes through, the hold it went past kept on its run
 * (`metadata.cutOverHold`) and said in its answer (`heldOver`).
 */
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
