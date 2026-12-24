// The receiver's placement of a recorded room message, planted for a test (ISS-2207): the boot sweep reads which
// project a message is owed to from the points the receiver placed it on, so a seeded `message_in` row is placed
// the way the `place` door leaves it: a conversation message, one open point of the named kind per project, and
// the placement joining them.

import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';
import { rows } from './factories.js';

export async function placeMessage(
  actionId: string,
  projects: readonly (string | null)[],
  point: { kind?: string; state?: string } = {},
): Promise<void> {
  const [row] = await rows<{
    conversation_id: string | null;
    external_id: string | null;
    text: string | null;
  }>(
    sql`SELECT conversation_id, external_id, input->>'text' AS text FROM support_actions WHERE id = ${actionId}::uuid`,
  );
  if (!row?.external_id) throw new Error(`placeMessage: row ${actionId} has no external id`);
  let conversation = row.conversation_id;
  if (!conversation) {
    const [c] = await rows<{ id: string }>(
      sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', ${`placed-${actionId}`}, 'group') RETURNING id`,
    );
    conversation = String(c?.id);
    await db.execute(
      sql`UPDATE support_actions SET conversation_id = ${conversation}::uuid WHERE id = ${actionId}::uuid`,
    );
  }
  const [m] = await rows<{ id: string }>(
    sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_key)
        VALUES (${conversation}::uuid, (SELECT COALESCE(MAX(seq), 0) + 1 FROM conversation_messages WHERE conversation_id = ${conversation}::uuid), 'user', ${row.text ?? ''}, ${row.external_id}, 'u-x') RETURNING id`,
  );
  let ord = 0;
  for (const project of projects.length > 0 ? projects : [null]) {
    const [node] = await rows<{ id: string }>(
      sql`INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
          VALUES (${conversation}::uuid, ${point.kind ?? 'wait'}, ${point.state ?? 'open'}, ${row.text ?? ''}, 'group', ${m?.id}::uuid, ${project}::uuid) RETURNING id`,
    );
    await db.execute(
      sql`INSERT INTO conversation_placements (conversation_id, message_id, revision, ord, act, node_id, fingerprint)
          VALUES (${conversation}::uuid, ${m?.id}::uuid, 1, ${ord}, 'open', ${node?.id}::uuid, 'x')`,
    );
    ord += 1;
  }
}
