// The session holds one token across its turns (ISS-1202), so the turn is its own row, never the token.

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { boxSessionOfToken } from '../agent-sessions/index.js';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { agentSessions } from '../db/schema.js';
import { terminalAgentSessionStatuses } from '../db/session-vocabulary.js';
import { openTurnOf } from './session-turns.js';

export interface ActTurn {
  sessionId: string | null;
  turnId: string | null;
}

const NO_TURN: ActTurn = { sessionId: null, turnId: null };

export async function turnOfRequest(): Promise<ActTurn> {
  const tokenId = currentPatScope()?.tokenId;
  if (!tokenId) return NO_TURN;
  const sessionId = await boxSessionOfToken(tokenId);
  return sessionId ? { sessionId, turnId: await openTurnOf(sessionId) } : NO_TURN;
}

export async function masterSessionOfPost(action: {
  tool?: string | null;
  projectId: string;
  input?: unknown;
}): Promise<ActTurn> {
  if (!action.tool?.startsWith('master_post')) return NO_TURN;
  const input = (action.input ?? {}) as { by?: unknown; for?: unknown };
  if (typeof input.by !== 'string') return NO_TURN;
  const project = typeof input.for === 'string' ? input.for : action.projectId;
  const [session] = await db
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.userId, input.by),
        eq(agentSessions.projectId, project),
        eq(agentSessions.kind, MASTER_SESSION_KIND),
        notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
      ),
    )
    .orderBy(desc(agentSessions.createdAt))
    .limit(1);
  return session ? { sessionId: session.id, turnId: null } : NO_TURN;
}
