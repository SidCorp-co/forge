// The hold on a drafted release (ISS-2156): a joiner brings the reminder back; a dated hold over a roster also stops holding the cut.

import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerProject } from '../db/read-memo.js';
import { releaseDraftHolds } from '../db/schema-release-ledger.js';
import { issueDisplayIds } from '../issues/index.js';
import { refuseRelease } from './refuse.js';
import type { HeldStanding } from './release-standing.js';

export interface DraftHold {
  hold: HeldStanding;
  joined: string[];
  /** Taken before anything waited (a judge phase declared ahead): what lands under it is what it holds. */
  ahead: boolean;
}

const standingOf = (projectId: string) =>
  and(eq(releaseDraftHolds.projectId, projectId), isNull(releaseDraftHolds.liftedAt));

export async function readDraftHold(
  projectId: string,
  roster: readonly string[],
): Promise<DraftHold | null> {
  const [row] = await rowsPerProject(
    'draftHold',
    projectId,
    (ids) =>
      db
        .select()
        .from(releaseDraftHolds)
        .where(and(inIds(releaseDraftHolds.projectId, ids), isNull(releaseDraftHolds.liftedAt))),
    (r) => r.projectId,
  );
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
    ahead: given.size === 0,
  };
}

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
