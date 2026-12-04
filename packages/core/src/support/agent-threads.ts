// The open threads of a project's rooms, as its master reads them (ISS-1243 item 20, owner 2026-11-15:
// the agent and the master stay in step, so neither tells the person what the other contradicts):
// who asked, whether a person waits on a reply, and the promises and items open in each. A need a
// room agent works with its master is a case (`cases/`), read through the case door.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { roomsOfProject } from './store.js';
import { TOP_LEVEL } from './thread.js';

/** One open thread of a room, as its project's master reads it. */
interface AgentThread {
  rid: string;
  roomKind: string;
  thread: string;
  asker: string | null;
  lastMemberAt: string | null;
  lastPostAt: string | null;
  /** A person wrote after the agent's last post, or the agent never posted. */
  awaitingReply: boolean;
  openPromises: { issue: string; environment: string; asker: string | null }[];
  openItems: string[];
}

/**
 * The open threads of the rooms `projectId` binds, last week's, newest first: where a person waits on
 * a reply, a promise stands, or an item filed there is not yet told its result. The master reads it before it posts or answers in a room, and never repeats or contradicts
 * what was promised there.
 */
export async function agentThreadsOf(projectId: string): Promise<{ threads: AgentThread[] }> {
  const rooms = await roomsOfProject(projectId);
  const threads: AgentThread[] = [];
  for (const room of rooms) {
    const rows = (await db.execute(sql`
      WITH recent AS (
        SELECT a.thread,
               (array_agg(a.actor_label ORDER BY a.created_at)
                  FILTER (WHERE a.kind = 'message_in' AND a.actor_kind = 'member'))[1] AS asker,
               max(a.created_at) FILTER (WHERE a.kind = 'message_in' AND a.actor_kind = 'member') AS last_member_at,
               max(a.created_at) FILTER (WHERE a.kind = 'reply') AS last_post_at
          FROM support_actions a
         WHERE a.room_id = ${room.id} AND a.created_at > now() - interval '7 days'
           AND a.thread <> ${TOP_LEVEL}
         GROUP BY a.thread
      )
      SELECT r.thread, r.asker, r.last_member_at, r.last_post_at,
             COALESCE((SELECT json_agg(json_build_object(
                         'issue', COALESCE(ip.issue_prefix, 'ISS') || '-' || i.iss_seq,
                         'environment', p.environment, 'asker', p.asker_label))
                         FROM support_promises p JOIN issues i ON i.id = p.issue_id
                         JOIN projects ip ON ip.id = i.project_id
                        WHERE p.room_id = ${room.id} AND p.thread = r.thread AND p.state = 'open'), '[]') AS open_promises,
             COALESCE((SELECT array_agg('FB-' || f.fb_seq ORDER BY f.fb_seq)
                         FROM support_feedback_links l JOIN feedback f ON f.id = l.feedback_id
                        WHERE l.room_id = ${room.id} AND l.thread = r.thread AND l.closed_at IS NULL), '{}') AS open_items
        FROM recent r
       ORDER BY greatest(r.last_member_at, r.last_post_at) DESC NULLS LAST
       LIMIT 100
    `)) as unknown as {
      thread: string;
      asker: string | null;
      last_member_at: Date | string | null;
      last_post_at: Date | string | null;
      open_promises: AgentThread['openPromises'];
      open_items: string[];
    }[];
    for (const r of rows) {
      const member = r.last_member_at ? new Date(r.last_member_at) : null;
      const post = r.last_post_at ? new Date(r.last_post_at) : null;
      const awaitingReply = member !== null && (post === null || member > post);
      const open = awaitingReply || r.open_promises.length > 0 || r.open_items.length > 0;
      if (!open) continue;
      threads.push({
        rid: room.rid,
        roomKind: room.kind,
        thread: r.thread,
        asker: r.asker,
        lastMemberAt: member?.toISOString() ?? null,
        lastPostAt: post?.toISOString() ?? null,
        awaitingReply,
        openPromises: r.open_promises,
        openItems: r.open_items,
      });
    }
  }
  return { threads };
}
