// A room's receiver is one row for its channel (ISS-2118 criterion 2): the sessions of one channel fold under the newest,

import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';

const marker = sql.raw(`'${CONVERSATION_AGENT_MARKER}'`);
const channelOf = (alias: ReturnType<typeof sql.raw> | typeof agentSessions) =>
  sql`${alias}.metadata->${marker}->>'conversationId'`;

export const foldedReceiverSql = sql`(${agentSessions.metadata}->${marker}->'receiver' IS NOT NULL AND EXISTS (
  SELECT 1 FROM agent_sessions newer
  WHERE newer.project_id = ${agentSessions.projectId}
    AND newer.metadata->${marker}->'receiver' IS NOT NULL
    AND newer.metadata->${marker}->>'conversationId' = ${agentSessions.metadata}->${marker}->>'conversationId'
    AND (newer.created_at, newer.id) > (${agentSessions.createdAt}, ${agentSessions.id})))`;

export interface ReceiverGroup {
  sessions: number;
  turns: number;
}

export async function receiverGroups(
  projectIds: readonly string[],
  conversationIds: readonly string[],
): Promise<Map<string, ReceiverGroup>> {
  const out = new Map<string, ReceiverGroup>();
  if (conversationIds.length === 0 || projectIds.length === 0) return out;
  const found = (await db.execute(sql`
    SELECT ${channelOf(sql.raw('s'))} AS conversation,
           count(DISTINCT s.id)::int AS sessions,
           count(t.id) FILTER (WHERE t.role = 'user')::int AS turns
    FROM agent_sessions s
    LEFT JOIN agent_session_turns t ON t.agent_session_id = s.id
    WHERE s.project_id IN (${sql.join(
      projectIds.map((p) => sql`${p}::uuid`),
      sql`, `,
    )})
      AND s.metadata->${marker}->'receiver' IS NOT NULL
      AND ${channelOf(sql.raw('s'))} IN (${sql.join(
        conversationIds.map((c) => sql`${c}`),
        sql`, `,
      )})
    GROUP BY 1
  `)) as unknown as { conversation: string; sessions: number; turns: number }[];
  for (const r of found) out.set(r.conversation, { sessions: r.sessions, turns: r.turns });
  return out;
}
