// A stale-issue notice closes by a post told after it or by the record, never by a word that nothing stands (ISS-1855 c2).

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { STALE_OWNER_HOURS, staleIssuesOf } from '../issues/index.js';
import { no, type Outcome } from './outcome.js';

const STALE_NOTICE = 'stale-issues';

interface NoticeFiring {
  at: Date;
  projectId: string;
  issueIds: string[];
}

async function staleNoticeOf(rid: string, thread: string): Promise<NoticeFiring | null> {
  const [row] = await db
    .select({ at: supportActions.createdAt, input: supportActions.input })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
      ),
    )
    .limit(1);
  const notice = (row?.input as { ownerNotice?: Record<string, unknown> } | null)?.ownerNotice;
  if (!row || notice?.kind !== STALE_NOTICE || typeof notice.projectId !== 'string') return null;
  const ids = Array.isArray(notice.issueIds) ? notice.issueIds : [];
  return {
    at: row.at,
    projectId: notice.projectId,
    issueIds: ids.filter((i): i is string => typeof i === 'string'),
  };
}

export async function noticeStandingRefusal(
  rid: string,
  thread: string,
  toldAt: Date | null,
  now: Date = new Date(),
): Promise<Outcome<never> | null> {
  const firing = await staleNoticeOf(rid, thread);
  if (!firing || firing.issueIds.length === 0) return null;
  if (toldAt && toldAt.getTime() >= firing.at.getTime()) return null;
  const listed = new Set(firing.issueIds);
  const standing = (await staleIssuesOf(firing.projectId, now, STALE_OWNER_HOURS)).filter((s) =>
    listed.has(s.issueId),
  );
  if (standing.length === 0) return null;
  return no(
    'SUPPORT_NOTICE_LINES_STANDING',
    '/check',
    `Forge still counts ${standing.length} issue${standing.length === 1 ? '' : 's'} of this notice stale at ${STALE_OWNER_HOURS} hours (${standing.map((s) => `${s.key} ${s.hours} h`).join('; ')}), so the owner has not been told and nothing settles it. Post the lines in the project's thread, then settle the notice naming that post; or settle each issue in the record first (move it, dispatch it, or park it at \`on_hold\` with the reason and the date that ends the hold), and it stops being counted. Nothing was settled and nothing was posted.`,
  );
}
