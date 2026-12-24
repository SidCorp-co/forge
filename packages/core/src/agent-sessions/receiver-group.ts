// A room's receiver is one row for its room (ISS-2118 criterion 2): the receiver sessions of one room, whatever thread conversation each was opened for, fold under the one that worked last,

import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';

const marker = sql.raw(`'${CONVERSATION_AGENT_MARKER}'`);
const roomOf = (alias: ReturnType<typeof sql.raw> | typeof agentSessions) =>
  sql`${alias}.metadata->${marker}->'receiver'->>'roomId'`;

export const foldedReceiverSql = sql`(${agentSessions.metadata}->${marker}->'receiver' IS NOT NULL AND EXISTS (
  SELECT 1 FROM agent_sessions newer
  WHERE newer.project_id = ${agentSessions.projectId}
    AND newer.metadata->${marker}->'receiver' IS NOT NULL
    AND ${roomOf(sql.raw('newer'))} = ${roomOf(agentSessions)}
    AND (newer.updated_at, newer.id) > (${agentSessions.updatedAt}, ${agentSessions.id})))`;

export interface ReceiverGroup {
  sessions: number;
  turns: number;
}

export async function receiverGroups(
  projectIds: readonly string[],
  roomIds: readonly string[],
): Promise<Map<string, ReceiverGroup>> {
  const out = new Map<string, ReceiverGroup>();
  if (roomIds.length === 0 || projectIds.length === 0) return out;
  const found = (await db.execute(sql`
    SELECT ${roomOf(sql.raw('s'))} AS room,
           count(DISTINCT s.id)::int AS sessions,
           count(t.id) FILTER (WHERE t.role = 'user')::int AS turns
    FROM agent_sessions s
    LEFT JOIN agent_session_turns t ON t.agent_session_id = s.id
    WHERE s.project_id IN (${sql.join(
      projectIds.map((p) => sql`${p}::uuid`),
      sql`, `,
    )})
      AND s.metadata->${marker}->'receiver' IS NOT NULL
      AND ${roomOf(sql.raw('s'))} IN (${sql.join(
        roomIds.map((c) => sql`${c}`),
        sql`, `,
      )})
    GROUP BY 1
  `)) as unknown as { room: string; sessions: number; turns: number }[];
  for (const r of found) out.set(r.room, { sessions: r.sessions, turns: r.turns });
  return out;
}
