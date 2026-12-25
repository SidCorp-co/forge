import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessionTurns } from '../db/schema.js';
import { supportActions } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import { logger } from '../lib/logger.js';
import { loginFailedIn } from './login-failure-text.js';
import { handOwnerNoticeOutcome, type NoticeHanding } from './owner-notice.js';
import { insertAction, type RoomRow } from './store.js';
import { technicalChannelOf } from './technical-channel.js';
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
        sql`${supportActions.output} ->> 'raised' = 'true'`,
      ),
    )
    .limit(1);
  if (held) return;
  // facts for the channel agent, who writes the line in its readers' language (ISS-2228)
  const handing = await handOwnerNoticeOutcome({
    projectId: room.projectId,
    kind: 'room-login',
    key: `room-login:${room.id}:${sessionId}`,
    lines: [
      `room: ${room.rid}`,
      'what happened: the last turn of the room session ended on a login failure ("Login expired · Please run /login"), so the room is not answering',
      `cause and fix: ${LOGIN_EXPIRED_DETAIL}`,
    ],
    ask: "Tell the project's technical channel once, in its readers' language and your own words, that the room is not answering and what fixes it; finding null where the record shows the room answering again.",
  }).catch((err: unknown): NoticeHanding => {
    logger.error({ err, roomId: room.id }, 'support: handing a room login failure failed');
    return {
      handed: false,
      why: 'unrouted',
      code: 'SUPPORT_TECHNICAL_RAISE_FAILED',
      detail: err instanceof Error ? err.message : String(err),
    };
  });
  // ISS-1623: refused by name where there is no thread, recorded below, never sent to a direct message
  const channel = await technicalChannelOf(room.projectId);
  // the real cause, as the refusal gave it; a firing handed before is a raise that already reached the channel
  const failure =
    handing.handed || handing.why === 'firedBefore'
      ? null
      : {
          code: 'code' in handing ? handing.code : 'SUPPORT_TECHNICAL_RAISE_FAILED',
          ...('detail' in handing ? { detail: handing.detail } : {}),
        };
  const output = failure ? { raised: false, ...failure } : { raised: true };
  // a failure is recorded once per run of failures; the next turn's end tries the raise again.
  // The check and the insert hold one lock: two turn ends racing each read "none yet" otherwise.
  await db.transaction(async (tx) => {
    if (failure) {
      await lockXact(tx, 'supportRoom', `login-failed:${room.id}:${sessionId}`);
      if (await failedAlready(tx, room.id, sessionId, since, failure.code)) return;
    }
    await insertAction(
      {
        roomId: room.id,
        projectId: room.projectId,
        conversationId: null,
        thread: TOP_LEVEL,
        kind: 'operation',
        actorKind: 'core',
        tool: LOGIN_FAILED_TOOL,
        input: { sessionId, channel: channel.ok ? channel.value.kind : null },
        output,
      },
      tx,
    );
  });
}

async function failedAlready(
  exec: Pick<typeof db, 'select'>,
  roomId: string,
  sessionId: string,
  since: Date,
  code: string,
): Promise<boolean> {
  const [row] = await exec
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.tool, LOGIN_FAILED_TOOL),
        gt(supportActions.createdAt, since),
        sql`${supportActions.input} ->> 'sessionId' = ${sessionId}`,
        sql`${supportActions.output} ->> 'code' = ${code}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}
