// What became of a master's hand-over of facts to a room's bot (ISS-1585). `master-tells` used to
// answer `told: true` once the facts were recorded and the turn offered, whether or not the bot ever
// posted: a tell left in a settle window, one given to a session with no box, one a turn read and
// answered with no word (a turn that completed holding a master's hand-over is never handed again,
// `turn-retry.ts:isMasterAnswer`), one the bot chose silence for, and one its post door refused
// (`interim-post.ts`, the process-word screen, the member-thread refusals) all ended the same way, with
// nothing in the room and nothing on the record the master could read.
//
// The hand-over's own row (`master-tell.ts`) is its turn id. This file reads that row's state from the
// room's ledger and answers it on `GET /:id/support/master-tells/:tellId`: queued, woken, posted,
// stayed_silent with its reason, edited (only an earlier post of its own was edited, which notifies nobody; ISS-1588), or failed with its refusal's name. A turn that ended without a post
// for a hand-over writes a `tell_unposted` record on the room (`recordUnpostedTells`), so the silence
// is on the record and the reply bars count it (`reply-metrics.ts`, rule `tell_unposted`). Core posts
// nothing and decides nothing here: it only says what happened.

import type { SupportTellOutcome, SupportTellState } from '@forge/contracts/support-master-tell';
import { and, asc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { sessionRowById } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import type { DeliverOutcome } from './dispatch.js';
import { EDIT_TOOL } from './edit-tool.js';
import { no, type Outcome } from './outcome.js';
import { TELL_ENDED, TELL_UNPOSTED } from './reply-unposted-tells.js';
import { type ActionRow, insertAction, type RoomRow, roomById } from './store.js';
import { ANSWERED_ELSEWHERE } from './thread-answer.js';
import { HELD_MESSAGE_MAX_AGE_MS } from './turn-retry.js';

/** The tool a master's hand-over is recorded under (`master-tell.ts:TELL_TOOL`). */
const TELL = 'master_tell';

/** How long after a turn ends its record may still be on its way before a missing one is a missing one. */
const RECORD_GRACE_MS = 60_000;

/** The reason of a turn that ended with the facts read and nothing said, no stated silence in the thread. */
export const ENDED_WITHOUT_POST = 'ended_without_post';

/** What `deliverWaiting` answered when a hand-over was offered, said as the reason it still waits. */
const OFFERED: Partial<Record<DeliverOutcome, string>> = {
  'nothing-waiting':
    "the room has no session to hand the facts to, so the bot's turn was never started",
  'turn-running': "the bot's turn is running and has not taken the facts yet",
  'no-box': "no paired box of the project can run the bot's session",
  elsewhere:
    "another core process owns the box the bot's session runs on and takes the facts on its next drain",
  held: "the session's checkout failed its last turn and the binding still names it, so no turn starts",
  'dispatch-failed': 'the turn did not reach its box; the facts are tried again with a back-off',
  settling: 'held for the case’s quiet window, taken as one turn when it ends',
  'backing-off': 'held for the case’s quiet window or a back-off, taken when it ends',
};

type Field = Record<string, unknown> | null;
const fieldOf = (v: unknown, key: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Stamp what the offer answered on the hand-over's row, for the reason it waits where it does. */
export async function noteOffer(tellId: string, offered: DeliverOutcome): Promise<void> {
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || ${JSON.stringify({ offered })}::jsonb`,
    })
    .where(eq(supportActions.id, tellId));
}

/** The state a hand-over stands in, with what says why. */
interface Derived {
  state: SupportTellState;
  reason?: string;
  refusal?: string;
  messageId?: string;
}

/**
 * The hand-over's state from the room's ledger. `ended` is whether the turn that took it is over:
 * until it is, a hand-over with no post yet is `woken`, and once it is, the same ledger reads as
 * silence or a refusal.
 */
async function derive(
  row: ActionRow,
  room: RoomRow,
  ended: boolean,
  endedAt?: Date,
  settled = false,
): Promise<Derived> {
  const recorded = await unpostedRecordOf(row.id);
  if (recorded) return recorded;
  const out = row.output as Field;
  const dropped = fieldOf(out, 'dropped');
  if (dropped) {
    return {
      state: 'failed',
      refusal: 'HELD_TOO_LONG',
      reason: `the facts waited more than ${HELD_MESSAGE_MAX_AGE_MS / 3_600_000} hours with no turn taking them, and were dropped (${str(fieldOf(dropped, 'why')) ?? 'held too long'})`,
    };
  }
  if (!row.deliveredAt) return { state: 'queued', reason: queuedWhy(row, room) };
  // a turn that ended writes a record for what it took; a hand-over with none, read after the turn
  // ended long ago, predates the record, and a later reply in its thread proves nothing about it
  if (settled) {
    return {
      state: 'not_recorded',
      reason:
        'this hand-over was made before outcomes were recorded, and nothing says whether the bot posted for it; read the thread, and hand the bot the facts again if unsure',
    };
  }
  const since = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, row.roomId),
        eq(supportActions.thread, row.thread),
        gte(supportActions.createdAt, row.deliveredAt),
        // a reply counts for this hand-over only from the turn that took it: one after that turn
        // ended answers a later message, not these facts
        ...(ended && endedAt ? [lte(supportActions.createdAt, endedAt)] : []),
        or(
          and(
            eq(supportActions.actorKind, 'session'),
            sql`${supportActions.kind} IN ('reply', 'silent', 'refused')`,
          ),
          and(eq(supportActions.kind, 'routed'), eq(supportActions.tool, ANSWERED_ELSEWHERE)),
          // an edit of an earlier post of its own: no new post, and notifies nobody (ISS-1588)
          and(
            eq(supportActions.actorKind, 'session'),
            eq(supportActions.kind, 'operation'),
            eq(supportActions.tool, EDIT_TOOL),
          ),
        ),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const posted = since.find((a) => a.kind === 'reply' || a.kind === 'routed');
  if (posted)
    return { state: 'posted', ...(posted.externalId ? { messageId: posted.externalId } : {}) };
  const silent = since.find((a) => a.kind === 'silent');
  if (silent) {
    return {
      state: 'stayed_silent',
      reason: str(fieldOf(silent.input, 'reason')) ?? 'the bot stayed silent and gave no reason',
    };
  }
  // handed to a turn that has not ended: the post may still come
  if (!ended) return { state: 'woken' };
  const edit = since.find((a) => a.kind === 'operation');
  if (edit) {
    return {
      state: 'edited',
      reason:
        'the bot only edited an earlier post of its own and posted nothing new: an edit notifies nobody and keeps the post’s old time, so the reader was probably not notified; hand the bot the facts again as a new post',
      ...(edit.externalId ? { messageId: edit.externalId } : {}),
    };
  }
  const refusals = since.filter((a) => a.kind === 'refused');
  const last = refusals[refusals.length - 1];
  if (last) {
    const code = str(fieldOf(last.output, 'code')) ?? last.tool ?? 'REFUSED';
    return {
      state: 'failed',
      refusal: code,
      reason:
        `the bot's turn ended with its act ${last.tool ?? ''} refused ${code}, and nothing was posted`.replace(
          '  ',
          ' ',
        ),
    };
  }
  return {
    state: 'stayed_silent',
    reason: `${ENDED_WITHOUT_POST}: the bot's turn read the facts and ended with no post and no stated silence`,
  };
}

function queuedWhy(row: ActionRow, room: RoomRow): string {
  const out = row.output as Field;
  const settleAt = str(fieldOf(out, 'settleAt'));
  if (settleAt && new Date(settleAt).getTime() > Date.now()) {
    return `held for the case's quiet window until ${settleAt}, then taken as one turn`;
  }
  const retryAt = str(fieldOf(out, 'retryAt'));
  const cause = str(fieldOf(out, 'lastCause'));
  if (cause) {
    return `a turn that took it failed (${cause}); it is tried again${retryAt ? ` after ${retryAt}` : ''}`;
  }
  if (!room.sessionId) return OFFERED['nothing-waiting'] as string;
  const offered = str(fieldOf(out, 'offered')) as DeliverOutcome | undefined;
  return (
    (offered && OFFERED[offered]) ||
    "waiting for the room's session to take a turn; the drain offers it every few seconds"
  );
}

/** The record a turn left for a hand-over it ended without a post for, as a state. */
async function unpostedRecordOf(tellId: string): Promise<Derived | null> {
  const [rec] = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'refused'),
        inArray(supportActions.tool, [TELL_UNPOSTED, TELL_ENDED]),
        sql`${supportActions.output}->>'tell' = ${tellId}`,
      ),
    )
    .limit(1);
  if (!rec) return null;
  const state = str(fieldOf(rec.output, 'state')) as SupportTellState | undefined;
  if (state !== 'stayed_silent' && state !== 'failed' && state !== 'edited' && state !== 'posted')
    return null;
  const refusal = str(fieldOf(rec.output, 'refusal'));
  const reason = str(fieldOf(rec.output, 'reason'));
  const messageId = str(fieldOf(rec.output, 'messageId'));
  return {
    state,
    ...(reason ? { reason } : {}),
    ...(refusal ? { refusal } : {}),
    ...(messageId ? { messageId } : {}),
  };
}

function answerOf(
  row: ActionRow,
  room: RoomRow,
  d: Derived,
  projectId: string,
): SupportTellOutcome {
  return {
    tellId: row.id,
    state: d.state,
    told: d.state === 'posted',
    rid: room.rid,
    thread: row.thread,
    ...(d.reason ? { reason: d.reason } : {}),
    ...(d.refusal ? { refusal: d.refusal } : {}),
    ...(d.messageId ? { messageId: d.messageId } : {}),
    outcome: `GET /api/projects/${projectId}/support/master-tells/${row.id}`,
  };
}

/** The hand-over `tellId` of `projectId`'s, read as it stands now. */
export async function tellOutcomeOf(
  projectId: string,
  tellId: string,
): Promise<Outcome<SupportTellOutcome>> {
  const unknown = () =>
    no<SupportTellOutcome>(
      'SUPPORT_TELL_UNKNOWN',
      '/tellId',
      `no master-tells record ${tellId} of this project: the id is the \`tellId\` a master-tells answer carried`,
    );
  const [row] = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.id, tellId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.tool, TELL),
      ),
    )
    .limit(1);
  // the room's project holds the row; a project handing facts to another's room is named in `for`
  if (!row || (row.projectId !== projectId && fieldOf(row.input, 'for') !== projectId))
    return unknown();
  const room = await roomById(row.roomId);
  if (!room) return unknown();
  const session = room.sessionId ? await sessionRowById(room.sessionId) : null;
  const ended = Boolean(row.deliveredAt) && session?.status !== 'running';
  const endedAt = ended ? session?.updatedAt : undefined;
  const settled = Boolean(endedAt) && Date.now() - (endedAt as Date).getTime() > RECORD_GRACE_MS;
  const d = await derive(row, room, ended, endedAt, settled);
  return { ok: true, value: answerOf(row, room, d, projectId) };
}

/**
 * A turn of `sessionId` completed: each hand-over it took (delivered since the age bound, none already
 * recorded) that stands with no post is recorded on its thread as `tell_unposted`, with its state and
 * reason. A post, once there, is its own record and nothing is added.
 */
export async function recordUnpostedTells(roomId: string, endedAt: Date): Promise<number> {
  const room = await roomById(roomId);
  if (!room) return 0;
  const taken = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.tool, TELL),
        sql`${supportActions.deliveredAt} IS NOT NULL`,
        gte(supportActions.deliveredAt, new Date(endedAt.getTime() - HELD_MESSAGE_MAX_AGE_MS)),
        lte(supportActions.deliveredAt, endedAt),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  let recorded = 0;
  for (const row of taken) {
    if (fieldOf(row.output, 'dropped') || (await unpostedRecordOf(row.id))) continue;
    const d = await derive(row, room, true, endedAt);
    if (d.state === 'woken' || d.state === 'queued') continue;
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: row.conversationId,
      thread: row.thread,
      kind: 'refused',
      actorKind: 'core',
      tool: d.state === 'edited' || d.state === 'posted' ? TELL_ENDED : TELL_UNPOSTED,
      input: { tell: row.id },
      output: {
        tell: row.id,
        state: d.state,
        ...(d.reason ? { reason: d.reason } : {}),
        ...(d.refusal ? { refusal: d.refusal } : {}),
        ...(d.messageId ? { messageId: d.messageId } : {}),
        // the project whose master handed the facts, where it is not the room's own
        ...(fieldOf(row.input, 'for') ? { for: fieldOf(row.input, 'for') } : {}),
      },
    });
    recorded += 1;
  }
  return recorded;
}

const tellParam = zValidator(
  'param',
  z.object({ id: z.uuid(), tellId: z.uuid() }),
  invalid('invalid path: a project uuid and the `tellId` a master-tells answer carried'),
);

/** `GET /:id/support/master-tells/:tellId`: what became of a master's hand-over. */
export function mountMasterTellOutcomeRoute(routes: Hono<{ Variables: AuthVars }>): void {
  routes.get(
    '/:id/support/master-tells/:tellId',
    tellParam,
    requiresOnParam('project.read', 'id'),
    noQuery,
    async (c) => {
      const { id, tellId } = c.req.valid('param');
      const out = await tellOutcomeOf(id, tellId);
      if (!out.ok) return refused(c, out.refusals, 'SUPPORT_REFUSED');
      return c.json(out.value);
    },
  );
}
