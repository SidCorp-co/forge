// A message the receiver placed as an exchange between people (ISS-2207): what it placed it on says nobody owes it.
// The receiver's tree already says it: a point of kind `fact`, or a point that is closed or dropped, asks nothing of
// anyone. A message is an exchange when it has placements and EVERY point it was placed on is one of those; a message
// on any other point (a wait, question, proposal, decision still open) is a wait, and one with no placement at all is
// unknown, which is owed. Core reads no author, seat or addressee: the receiver's placement is the whole fact, and it
// changes as the points do (a wait closed later settles the messages placed on it).

import { type SQL, sql } from 'drizzle-orm';
import { supportActions } from '../db/schema-support.js';

/** A point that asks nothing: a recorded fact, or a point already closed or dropped. */
export const asksNothingOfAnyone = (node: { kind: string; state: string }): boolean =>
  node.kind === 'fact' || node.state === 'closed' || node.state === 'dropped';

/** True where the points a message was placed on are all ones that ask nothing; false for no placement. */
export const isExchange = (points: readonly { kind: string; state: string }[]): boolean =>
  points.length > 0 && points.every(asksNothingOfAnyone);

const PLACED_POINTS = sql`FROM conversation_placements cp
  JOIN conversation_messages cm ON cm.id = cp.message_id AND cm.role = 'user'
  JOIN conversation_nodes cn ON cn.id = cp.node_id
 WHERE cm.conversation_id = ${supportActions.conversationId}
   AND cm.external_id = ${supportActions.externalId}`;

/** SQL over the unaliased `support_actions`: the message was placed, and only on points that ask nothing (`isExchange`). */
export const placedAsExchange: SQL = sql`(
  EXISTS (SELECT 1 ${PLACED_POINTS})
  AND NOT EXISTS (SELECT 1 ${PLACED_POINTS} AND cn.kind <> 'fact' AND cn.state NOT IN ('closed', 'dropped'))
)`;
