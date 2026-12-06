// A room whose turn ends on a login failure is not healthy (ISS-1525). Claude Code answers every
// turn with `Login expired · Please run /login` once the box's login it reads has run out, and the
// session still reads `running` or `completed`: a failed turn that looked like a healthy room. Core
// names it where it reads rooms (`health.ts`) and raises it once in the project's technical channel
// when the turn ends (`dispatch.ts:onSupportTurnEnded`). It restarts nothing and blocks no reply.

import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessionTurns } from '../db/schema.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { loginFailedIn } from './login-failure-text.js';
import { insertAction, type RoomRow } from './store.js';
import { postTechnical, technicalChannelOf } from './technical-channel.js';
import { TOP_LEVEL } from './thread.js';

/** The tool a raised login failure is recorded under, and what holds a second raise back. */
export const LOGIN_FAILED_TOOL = 'login_failed';
const RAISE_AGAIN_AFTER_MS = 6 * 60 * 60_000;

/**
 * Whether the session's last assistant entry is the login failure (`login-failure-text.ts`): the
 * last one only, and the failure itself, never a reply that mentions /login, so a session that
 * answered after the login was renewed reads clear while the failure stays in its history.
 */
export async function lastTurnFailedLogin(sessionId: string): Promise<boolean> {
  const [last] = await db
    .select({ content: agentSessionTurns.content })
    .from(agentSessionTurns)
    .where(
      and(eq(agentSessionTurns.agentSessionId, sessionId), eq(agentSessionTurns.role, 'assistant')),
    )
    .orderBy(desc(agentSessionTurns.turnIndex))
    .limit(1);
  return last ? loginFailedIn(last.content) : false;
}

export const LOGIN_EXPIRED_DETAIL =
  "the box's Claude login has expired, so the room's last turn ended asking for a login and nothing answers; sign in to Claude Code on the box (or let its token refresh), then end the room's session so it restarts on the new login";

/**
 * The turn that ended on a login failure is raised once in the project's technical channel, and
 * recorded on the room naming whether it reached there; a second one within hours is held back.
 */
export async function raiseLoginFailure(room: RoomRow, sessionId: string): Promise<void> {
  if (!(await lastTurnFailedLogin(sessionId))) return;
  const since = new Date(Date.now() - RAISE_AGAIN_AFTER_MS);
  const [held] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.tool, LOGIN_FAILED_TOOL),
        gt(supportActions.createdAt, since),
        sql`${supportActions.input} ->> 'sessionId' = ${sessionId}`,
      ),
    )
    .limit(1);
  if (held) return;
  const text = `The room's turns are ending on a login failure ("Login expired · Please run /login"), so it is not answering. ${LOGIN_EXPIRED_DETAIL}.`;
  const raised = await postTechnical(room, text, '/need').catch((err) => {
    logger.error({ err, roomId: room.id }, 'support: raising a room login failure failed');
    return null;
  });
  // ISS-1623: refused by name where there is no thread, recorded below, never sent to a direct message
  const channel = await technicalChannelOf(room.projectId);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: raised?.ok ? (raised.value.thread ?? TOP_LEVEL) : TOP_LEVEL,
    kind: 'operation',
    actorKind: 'core',
    tool: LOGIN_FAILED_TOOL,
    input: { sessionId, channel: channel.ok ? channel.value.kind : null },
    output: raised?.ok
      ? { raised: true, ...raised.value }
      : {
          raised: false,
          code:
            (raised && !raised.ok && raised.refusals[0]?.code) || 'SUPPORT_TECHNICAL_RAISE_FAILED',
        },
  });
}
