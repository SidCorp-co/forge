import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';

const DAY_MS = 86_400_000;

export interface UntrackedTake {
  projectId: string;
  conversation: string;
  message: string;
  thread: string;
  node: string;
  revision: number;
  what: string;
  askedAt: Date;
  answeredAt: Date | null;
}

const WHAT_MAX = 100;

const takesWhere = (where: SQL, since: Date, answered: boolean) => sql`
  SELECT DISTINCT ON (cm.id, cn.project_id) cn.project_id::text AS project_id, cm.conversation_id::text AS conversation,
         cm.id::text AS message, m.thread,
         left(regexp_replace(cm.content, '[[:space:]]+', ' ', 'g'), ${WHAT_MAX + 1}::int) AS what, cn.id::text AS node, m.created_at AS asked_at, p.created_at AS answered_at,
         (SELECT max(r.revision) + 1 FROM conversation_placements r WHERE r.message_id = cm.id)::int AS revision
    FROM conversation_messages cm
    JOIN support_actions m ON m.kind = 'message_in' AND m.conversation_id = cm.conversation_id
     AND m.external_id = cm.external_id
    JOIN conversation_placements cp ON cp.message_id = cm.id
    JOIN conversation_nodes cn ON cn.id = cp.node_id AND cn.kind = 'wait'
     AND cn.state NOT IN ('closed', 'dropped') AND cn.project_id IS NOT NULL
    ${answered ? sql`JOIN` : sql`LEFT JOIN`} LATERAL (
      SELECT a.created_at FROM support_actions a
       WHERE a.room_id = m.room_id AND a.thread = m.thread AND a.kind = 'routed' AND a.tool = 'master_post'
         AND a.input->>'report' IS NULL AND a.created_at > m.created_at
         AND COALESCE(a.input->>'for', a.project_id::text) = cn.project_id::text
       ORDER BY a.created_at LIMIT 1) p ON true
   WHERE cm.role = 'user' AND m.created_at >= ${since.toISOString()}::timestamptz AND ${where}
     AND NOT EXISTS (SELECT 1 FROM support_actions k
           WHERE k.room_id = m.room_id AND k.thread = m.thread AND k.created_at >= m.created_at
             AND (k.tool = 'master_promise'
                  OR (k.tool = 'master_post' AND (k.input ? 'tookAsk' OR k.input ? 'promise'))))
     AND NOT EXISTS (SELECT 1 FROM support_owner_asks o
           WHERE o.project_id = cn.project_id AND o.created_at >= m.created_at
             AND strpos(COALESCE(o.source, ''), m.thread) > 0)
   ORDER BY cm.id, cn.project_id, cn.created_at`;

type Row = {
  project_id: string;
  conversation: string;
  message: string;
  thread: string;
  node: string;
  revision: number;
  what: string | null;
  asked_at: string | Date;
  answered_at: string | Date | null;
};

const cut = (text: string) => (text.length > WHAT_MAX ? `${text.slice(0, WHAT_MAX - 1)}…` : text);

const rowsOf = async (where: SQL, since: Date, answered = true): Promise<UntrackedTake[]> =>
  ((await db.execute(takesWhere(where, since, answered))) as unknown as Row[])
    .map((r) => ({
      projectId: r.project_id,
      conversation: r.conversation,
      message: r.message,
      thread: r.thread,
      node: r.node,
      revision: Number(r.revision),
      what: cut(String(r.what ?? '').trim()),
      askedAt: new Date(r.asked_at),
      answeredAt: r.answered_at ? new Date(r.answered_at) : null,
    }))
    .sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime());

export const untrackedTakesOf = (projectId: string, now: Date) =>
  rowsOf(sql`cn.project_id = ${projectId}::uuid`, new Date(now.getTime() - DAY_MS));

export const untrackedTakeProjects = async (now: Date) => [
  ...new Set((await rowsOf(sql`true`, new Date(now.getTime() - DAY_MS))).map((t) => t.projectId)),
];

export async function untrackedInThread(
  projectId: string,
  rid: string,
  thread: string,
  now = new Date(),
): Promise<UntrackedTake[]> {
  return rowsOf(
    sql`cn.project_id = ${projectId}::uuid AND m.thread = ${thread}
      AND m.room_id IN (SELECT r.id FROM support_rooms r WHERE r.rid = ${rid})`,
    new Date(now.getTime() - DAY_MS),
    false,
  );
}

const NOTE_TAKES_MAX = 5;

const closeCall = (t: UntrackedTake) =>
  `POST /api/conversations/${t.conversation}/tree/place {"message":"${t.message}","revision":${t.revision},"acts":[{"act":"close","node":"${t.node}","state":"closed"}]}`;

/** Each ask by its words, time and own close call, so a master can take or close the one meant (FB-1640, ISS-2288 c128). */
export function untrackedTakeNote(takes: readonly UntrackedTake[]): string {
  const first = takes[0];
  if (!first) return '';
  const what = takes.length === 1 ? 'an ask' : `${takes.length} asks`;
  const shown = takes.slice(0, NOTE_TAKES_MAX);
  const each = shown
    .map((t) => `"${t.what}" (${t.askedAt.toISOString().slice(11, 16)} UTC): ${closeCall(t)}`)
    .join('; ');
  const more =
    takes.length > shown.length
      ? ` ${takes.length - shown.length} more show once these are closed or taken.`
      : '';
  return `This thread holds ${what} a person made of your project, placed as an open wait with no take mark, promise or record. Taking it: post marked \`tookAsk\` with a \`promise\` and its due, or record it (POST /api/projects/:id/support/owner-asks with \`source\` naming thread ${first.thread}). Finished: close its point, ${each}.${more} Otherwise the owner's evening message lists it as an ask with no record.`;
}
