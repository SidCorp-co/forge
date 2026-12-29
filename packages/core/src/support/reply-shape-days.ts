// The measured result of the room-reply teaching (ISS-2045): per day, how many posts to a project's rooms
// kept the shape, and which named rule the rest broke. Read from the posts the record holds (a room
// agent's replies and a master's posts, as written), flagged on nothing and refused nowhere: a person
// reads it to see whether the guide, the check tool and the posting door's advice are working.

import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { type ShapeDay, shapeDays } from './reply-shape.js';

const DAY_MS = 86_400_000;

export interface ReplyShapeReport {
  days: ShapeDay[];
  /** Whose posts: both voices are counted, each day once. */
  note: string;
}

export async function replyShapeReport(
  projectId: string,
  windowDays: number,
  now = new Date(),
): Promise<ReplyShapeReport> {
  const since = new Date(now.getTime() - windowDays * DAY_MS);
  const rows = await db
    .select({
      at: supportActions.createdAt,
      text: sql<string>`${supportActions.input}->>'text'`,
      // a room agent's reply names its pictures in `shots`, a master's post records what it attached
      pictured: sql<number>`(coalesce(jsonb_array_length(case when jsonb_typeof(${supportActions.input}->'shots') = 'array' then ${supportActions.input}->'shots' end), 0) + coalesce(jsonb_array_length(case when jsonb_typeof(${supportActions.input}->'attachments') = 'array' then ${supportActions.input}->'attachments' end), 0))::int`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.projectId, projectId),
        gte(supportActions.createdAt, since),
        inArray(supportActions.kind, ['reply', 'routed', 'announced']),
        sql`(${supportActions.kind} = 'reply' OR ${supportActions.tool} = 'master_post')`,
        sql`${supportActions.input}->>'text' IS NOT NULL`,
      ),
    );
  return {
    days: shapeDays(rows.map((r) => ({ at: r.at, text: r.text, pictured: Number(r.pictured) }))),
    note: `Posts of the last ${windowDays} days read against the guide room-reply (outcome first, at most 5 lines, a question as one block with a recommendation). Nothing is flagged on a room's record and nothing is refused: \`share\` is met / posts, and \`broke\` counts each named rule.`,
  };
}
