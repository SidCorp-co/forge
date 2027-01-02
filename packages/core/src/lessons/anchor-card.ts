import { LESSON_ANCHOR_SHAPE, lessonAnchorKind } from '@forge/contracts/lessons';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { requirementCriteria, requirements } from '../db/schema-requirements.js';
import { lessonsPorts } from './ports.js';
import { refuse } from './refuse.js';

const BC = /^REQ-(\d+) (BC-\d+)$/;

async function behaviourHeld(projectId: string, anchor: string): Promise<boolean> {
  const m = BC.exec(anchor);
  if (!m) return false;
  const [row] = await db
    .select({ id: requirementCriteria.id })
    .from(requirementCriteria)
    .innerJoin(requirements, eq(requirements.id, requirementCriteria.requirementId))
    .where(
      and(
        eq(requirements.projectId, projectId),
        eq(requirements.reqSeq, Number(m[1])),
        eq(requirementCriteria.code, m[2] ?? ''),
        isNull(requirementCriteria.retiredRevision),
      ),
    )
    .limit(1);
  return row !== undefined;
}

// An anchor no change could ever move never invalidates its lesson (ISS-1251 c4, ISS-2290).
export async function refuseUnknownAnchor(
  projectId: string,
  anchor: string | undefined,
  path: string,
): Promise<void> {
  const kind = anchor ? lessonAnchorKind(anchor) : null;
  if (!anchor || kind === 'code') return;
  if (kind === 'bc') {
    if (await behaviourHeld(projectId, anchor)) return;
    throw refuse(
      'LESSON_ANCHOR_UNKNOWN',
      `${anchor} names no live behaviour of this project's requirements, so no change could invalidate the lesson; name a criterion the requirement holds now, or another anchor: ${LESSON_ANCHOR_SHAPE}`,
      path,
    );
  }
  const id = anchor.slice('card:'.length);
  if (await lessonsPorts().cardOf(id)) return;
  throw refuse(
    'LESSON_ANCHOR_UNKNOWN',
    `${anchor} names no capability card a door carries, so no change could invalidate the lesson and no card could take it in; name the card of the door the lesson is about, by the id forge_find answers, or another anchor: ${LESSON_ANCHOR_SHAPE}`,
    path,
  );
}
