// A thread is told one matter once (ISS-2111): a post naming a matter told there is refused, naming the earlier post.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';

const POST_TOOL = 'master_post';
const DELETE_TOOL = 'master_post_delete';

export const matterKey = (matter: string) => matter.trim().toLowerCase().replace(/\s+/g, ' ');

export interface ToldMatter {
  matter: string;
  messageId: string;
  thread: string | null;
  at: Date;
}

export async function mattersTold(
  projectId: string,
  where: { rid?: string | undefined; thread?: string | undefined },
  matter?: string,
): Promise<ToldMatter[]> {
  const rows = await db
    .select({
      matter: sql<string>`${supportActions.input}->>'matter'`,
      messageId: supportActions.externalId,
      thread: supportActions.thread,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, POST_TOOL),
        sql`${supportActions.input} ? 'matter'`,
        sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`,
        matter ? sql`${supportActions.input}->>'matter' = ${matterKey(matter)}` : undefined,
        where.thread ? eq(supportActions.thread, where.thread) : undefined,
        !where.thread && where.rid ? eq(supportRooms.rid, where.rid) : undefined,
        sql`NOT EXISTS (SELECT 1 FROM support_actions d WHERE d.tool = ${DELETE_TOOL} AND d.external_id = ${supportActions.externalId})`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(20);
  return rows.flatMap((r) => (r.messageId ? [{ ...r, messageId: r.messageId }] : []));
}

export async function matterToldRefusal(
  projectId: string,
  input: SupportMasterPostRequest,
  now: Date = new Date(),
): Promise<Outcome<never> | null> {
  if (!input.matter) return null;
  const [told] = await mattersTold(projectId, input, input.matter);
  if (!told || input.followsUp === told.messageId) return null;
  const hours = Math.max(1, Math.round((now.getTime() - told.at.getTime()) / 3_600_000));
  return no(
    'SUPPORT_POST_MATTER_TOLD',
    '/matter',
    `"${matterKey(input.matter)}" was told ${input.thread ? 'in this thread' : 'in this room'} already: post ${told.messageId} (thread ${told.thread ?? 'none'}), ${hours} h ago (${told.at.toISOString()}). A thread is told one matter once: for a new version of it edit that post (PATCH /api/projects/${projectId}/support/master-posts/${told.messageId}), or, where it must stand as a new message, post naming it in \`followsUp\`. Nothing was posted.`,
  );
}

export async function toldNote(projectId: string, rid: string, thread: string): Promise<string> {
  const told = await mattersTold(projectId, { rid, thread });
  if (told.length === 0) return '';
  const seen = new Set<string>();
  const lines = told.flatMap((t) => {
    if (seen.has(t.matter)) return [];
    seen.add(t.matter);
    return [`"${t.matter}" (post ${t.messageId}, ${t.at.toISOString()})`];
  });
  return `This thread was told already: ${lines.join('; ')}; a new version of one edits its post.`;
}
