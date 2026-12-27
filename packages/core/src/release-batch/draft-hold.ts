// The hold on a drafted release (ISS-2156, ISS-2262). A condition hold stands until it is lifted, and
// names whoever joined the draft after it; a dated one gives the reminder back when an issue joins.

import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { releaseDraftHolds } from '../db/schema-release-ledger.js';
import { issueDisplayIds } from '../issues/index.js';
import { refuseRelease } from './refuse.js';
import type { HeldStanding } from './release-standing.js';

export interface DraftHold {
  hold: HeldStanding;
  /** The keys of the issues in the draft that the hold was not given on. */
  joined: string[];
}

const standingOf = (projectId: string) =>
  and(eq(releaseDraftHolds.projectId, projectId), isNull(releaseDraftHolds.liftedAt));

export async function readDraftHold(
  projectId: string,
  roster: readonly string[],
): Promise<DraftHold | null> {
  const [row] = await db.select().from(releaseDraftHolds).where(standingOf(projectId)).limit(1);
  if (!row) return null;
  const given = new Set(row.issueIds);
  const added = roster.filter((id) => !given.has(id));
  const keys = added.length > 0 ? await issueDisplayIds(added) : new Map<string, string>();
  return {
    hold: {
      act: row.act,
      why: row.why,
      until: row.until?.toISOString() ?? null,
      condition: row.condition,
      actor: row.heldByUser,
      at: row.heldAt.toISOString(),
    },
    joined: added.map((id) => keys.get(id) ?? id),
  };
}

/** A new hold closes the one standing, so the history keeps both. */
export async function writeDraftHold(
  projectId: string,
  hold: HeldStanding,
  roster: readonly string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(releaseDraftHolds)
      .set({
        liftedAt: new Date(),
        liftedByUser: hold.actor,
        liftedWhy: 'replaced by a later hold',
      })
      .where(standingOf(projectId));
    await tx.insert(releaseDraftHolds).values({
      projectId,
      act: hold.act,
      why: hold.why,
      until: hold.until ? new Date(hold.until) : null,
      condition: hold.condition,
      issueIds: [...roster],
      heldByUser: hold.actor,
    });
  });
}

export async function liftDraftHold(args: {
  projectId: string;
  version: string;
  userId: string;
  why: string;
}): Promise<void> {
  const lifted = await db
    .update(releaseDraftHolds)
    .set({ liftedAt: new Date(), liftedByUser: args.userId, liftedWhy: args.why })
    .where(standingOf(args.projectId))
    .returning({ id: releaseDraftHolds.id });
  if (lifted.length === 0) {
    throw refuseRelease('RELEASE_HOLD_NONE', `Release ${args.version} carries no hold to lift.`);
  }
}
