// A message the receiver placed as an exchange between people (ISS-2207): what it placed it on says nobody owes it.
// The receiver's tree already says it: a point of kind `fact`, or a point that is closed or dropped, asks nothing of
// anyone. A message is an exchange when it has placements and EVERY point it was placed on is one of those; a message
// on any other point (a wait, question, proposal, decision still open) is a wait, and one with no placement at all is
// unknown, which is owed. Core reads no author, seat or addressee: the receiver's placement is the whole fact, and it
// changes as the points do (a wait closed later settles the messages placed on it).

import { type SQL, sql } from 'drizzle-orm';
import { supportActions } from '../db/schema-support.js';

/**
 * When the receiver was first taught that a `fact` point means "nobody owes this" (guide-room-receiver v6, migration
 * 0802, served from the 16:34Z deploy of 2026-12-24). Before it a `fact` meant only a statement of fact, so a
 * placement made earlier says nothing about whether anyone owes the message: the owner's agenfold direction sat on a
 * `fact` and was on no owed list. Such a placement is read as a wait. It ends by itself: the owed read ignores a
 * message older than three days, so no pre-v6 placement is read after 2026-12-27 (`master-voice-owed.ts:STALE_AFTER_MS`).
 */
export const FACT_MEANS_EXCHANGE_FROM = new Date('2026-12-24T16:34:00Z');

type Point = {
  kind: string;
  state: string;
  placedAt?: Date | undefined;
  owedBy?: string | null | undefined;
};

/** Who a wait held with a member names: never the agent or the master, which owe the waits of the room (FB-1617). */
const OF_THE_ROOM = new Set(['', 'agent', 'master']);
export const heldWithMember = (owedBy: string | null | undefined): boolean =>
  !OF_THE_ROOM.has((owedBy ?? '').trim().toLowerCase());

/**
 * A point that asks nothing of the master: a fact placed under the v6 teaching, a point already closed or dropped, or a
 * wait one member owes another (`fields.owedBy`, guide-room-receiver v8), whose messages only move it on.
 */
export const asksNothingOfAnyone = (node: Point): boolean =>
  (node.kind === 'fact' &&
    (node.placedAt === undefined || node.placedAt >= FACT_MEANS_EXCHANGE_FROM)) ||
  (node.kind === 'wait' && heldWithMember(node.owedBy)) ||
  node.state === 'closed' ||
  node.state === 'dropped';

/** True where the points a message was placed on are all ones that ask nothing; false for no placement. */
export const isExchange = (points: readonly Point[]): boolean =>
  points.length > 0 && points.every(asksNothingOfAnyone);

const PLACED_POINTS = sql`FROM conversation_placements cp
  JOIN conversation_messages cm ON cm.id = cp.message_id AND cm.role = 'user'
  JOIN conversation_nodes cn ON cn.id = cp.node_id
 WHERE cm.conversation_id = ${supportActions.conversationId}
   AND cm.external_id = ${supportActions.externalId}`;

/** SQL over the unaliased `support_actions`: the message was placed, and only on points that ask nothing (`isExchange`). */
export const placedAsExchange: SQL = sql`(
  EXISTS (SELECT 1 ${PLACED_POINTS})
  AND NOT EXISTS (SELECT 1 ${PLACED_POINTS}
    AND (cn.kind <> 'fact' OR cp.created_at < ${FACT_MEANS_EXCHANGE_FROM.toISOString()}::timestamptz)
    AND NOT (cn.kind = 'wait' AND lower(trim(COALESCE(cn.fields->>'owedBy', ''))) NOT IN ('', 'agent', 'master'))
    AND cn.state NOT IN ('closed', 'dropped'))
)`;
