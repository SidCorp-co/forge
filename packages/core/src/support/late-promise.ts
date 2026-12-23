// A later day promised on work nothing blocks, told to the owner (REQ-130 BC-7, ISS-2042).

import { and, eq, gt, isNotNull, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { comments } from '../db/schema-comments.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportOwnerAsks } from '../db/schema-support-owner-asks.js';
import { issueDisplayIds } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { emitNotification } from '../notifications/index.js';
import type { OwnerAskRow } from './owner-ask-store.js';
import { handOwnerNotice, ownerBellOf } from './owner-notice.js';
import { issueWaits, type PromiseFlag, promiseFlagOf } from './promise-flag.js';
import { laterDayPromised } from './promise-words.js';
import { MASTER_POST } from './thread-answer.js';

interface LatePromise {
  projectId: string;
  issueId: string | null;
  day: string;
  said: string;
  key: string;
}

async function tell(p: LatePromise): Promise<boolean> {
  const line = `${p.said} and named nothing that blocks or waits`;
  const owner = await ownerBellOf(p.projectId);
  if (owner) {
    await emitNotification({
      userId: owner,
      projectId: p.projectId,
      ...(p.issueId ? { issueId: p.issueId } : {}),
      type: 'ops_alert',
      severity: 'warning',
      title: `A promise for ${p.day} names nothing that blocks`,
      body: line,
      dedupeKey: `late-promise:${p.key}`,
    });
  }
  return handOwnerNotice({
    projectId: p.projectId,
    kind: 'late-promise',
    key: `late-promise:${p.key}`,
    lines: [line],
    ask: 'An agent promised a later day on work nothing blocks. Put it to the owner in one line, in his language and your own words: what was promised and that a later day needs a stated blocker, which the agent owes or drops.',
  });
}

const quoted = (text: string) => `"${text.replace(/\s+/g, ' ').trim().slice(0, 160)}"`;

export const tellLatePromise = (projectId: string, ask: OwnerAskRow, flag: PromiseFlag) =>
  tell({
    projectId,
    issueId: ask.issueId,
    day: flag.day,
    said: `${ask.carriedBy} promised ${flag.day} for ${quoted(ask.what)}`,
    key: `${ask.id}:${ask.dueAt.toISOString()}`,
  });

export async function flagCommentPromise(p: {
  projectId: string;
  issueId: string;
  commentId: string;
  authored: 'human' | 'agent';
  body: string;
}): Promise<boolean> {
  if (p.authored !== 'agent') return false;
  const [written] = await db
    .select({ at: comments.createdAt })
    .from(comments)
    .where(eq(comments.id, p.commentId));
  const day = laterDayPromised(p.body, written?.at ?? new Date());
  if (!day || (await issueWaits(p.issueId))) return false;
  const key = (await issueDisplayIds([p.issueId])).get(p.issueId) ?? p.issueId;
  return tell({
    projectId: p.projectId,
    issueId: p.issueId,
    day,
    said: `An agent's comment on ${key} promised ${day}: ${quoted(p.body)}`,
    key: `comment:${p.commentId}`,
  });
}

const POSTS_READ_BACK_MS = 3_600_000;

async function roomPromises(now: Date): Promise<LatePromise[]> {
  // joined through the rooms, so the read walks each room's (room, time) index
  const posts = await db
    .select({ action: supportActions })
    .from(supportRooms)
    .innerJoin(supportActions, eq(supportActions.roomId, supportRooms.id))
    .where(
      and(
        gt(supportActions.createdAt, new Date(now.getTime() - POSTS_READ_BACK_MS)),
        isNotNull(supportActions.externalId),
        or(
          eq(supportActions.kind, 'reply'),
          and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, MASTER_POST)),
        ),
      ),
    );
  return posts.flatMap(({ action }) => {
    const text = (action.input as { text?: unknown } | null)?.text;
    const day = typeof text === 'string' ? laterDayPromised(text, action.createdAt) : null;
    if (typeof text !== 'string' || !day) return [];
    return [
      {
        projectId: action.projectId,
        issueId: null,
        day,
        said: `A room post promised ${day}: ${quoted(text)}`,
        key: `post:${action.id}`,
      },
    ];
  });
}

export async function retryLatePromises(now: Date = new Date()): Promise<number> {
  const asks = await db
    .select()
    .from(supportOwnerAsks)
    .where(and(eq(supportOwnerAsks.status, 'open'), gt(supportOwnerAsks.dueAt, now)));
  let told = 0;
  const tried = async (of: string, act: () => Promise<boolean>) => {
    try {
      if (await act()) told += 1;
    } catch (err) {
      logger.error({ err, of }, 'late-promise: the notice failed');
    }
  };
  for (const ask of asks) {
    await tried(ask.id, async () => {
      const flag = await promiseFlagOf({ ...ask, now });
      return flag !== null && (await tellLatePromise(ask.projectId, ask, flag));
    });
  }
  for (const promise of await roomPromises(now)) await tried(promise.key, () => tell(promise));
  return told;
}
