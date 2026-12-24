// An open product question is put once to the venue its project names later (ISS-1977 c3), and one
// that was written without ever being delivered (a park for a decision, ISS-2112 c5/c7) is put once
// to the venue its project names, or the default route where it names none.

import type { DecisionVenue } from '@forge/contracts/support-technical';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { logger } from '../lib/logger.js';
import { claimVenueRedelivery, settleVenueRedelivery } from '../questions/index.js';
import { decisionVenueOf } from './decision-venue.js';
import { deliverToDecider } from './product-decider-delivery.js';

const PER_SWEEP = 50;
/** A question younger than this may still be on its way through the door that asked it. */
const UNDELIVERED_AFTER_MS = 2 * 60 * 1000;
export const DEFAULT_VENUE_KEY = 'default';

export const venueKeyOf = (venue: DecisionVenue): string =>
  venue.kind === 'dm' ? 'dm' : `thread:${venue.rid}:${venue.tmid}`;

export function deliveredTo(
  venue: DecisionVenue,
  q: { dmRid: string | null; threadRid: string | null; threadTmid: string | null },
): boolean {
  if (venue.kind === 'dm') return q.dmRid !== null && q.threadRid === null;
  return q.threadRid === venue.rid && q.threadTmid === venue.tmid;
}

export interface VenueRedeliveryTally {
  put: number;
  failed: number;
  skipped: number;
}

async function openQuestionsToPut() {
  return db
    .select({
      id: agentQuestions.id,
      projectId: agentQuestions.projectId,
      askedOf: agentQuestions.askedOfUserId,
      dmRid: agentQuestions.deciderDmRid,
      threadRid: agentQuestions.deciderThreadRid,
      threadTmid: agentQuestions.deciderThreadTmid,
    })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.status, 'open'),
        isNotNull(agentQuestions.askedOfUserId),
        or(
          isNotNull(agentQuestions.deciderDmRid),
          isNotNull(agentQuestions.deciderThreadRid),
          // written, never delivered, and not already given up: a park holds no delivery of its own
          and(
            eq(agentQuestions.blockerKind, 'human'),
            isNull(agentQuestions.deciderDmRid),
            isNull(agentQuestions.deciderThreadRid),
            sql`${agentQuestions.createdAt} < now() - ${UNDELIVERED_AFTER_MS} * interval '1 millisecond'`,
            sql`not exists (select 1 from question_venue_redeliveries r where r.question_id = ${agentQuestions.id}
              and (r.reached = true or r.attempts >= 3))`,
          ),
        ),
      ),
    )
    .orderBy(agentQuestions.createdAt)
    .limit(PER_SWEEP);
}

export async function redeliverToNamedVenues(): Promise<VenueRedeliveryTally> {
  const tally: VenueRedeliveryTally = { put: 0, failed: 0, skipped: 0 };
  const venues = new Map<string, DecisionVenue | null>();
  for (const q of await openQuestionsToPut()) {
    if (!q.askedOf) continue;
    if (!venues.has(q.projectId)) venues.set(q.projectId, await decisionVenueOf(q.projectId));
    const venue = venues.get(q.projectId);
    const neverDelivered = q.dmRid === null && q.threadRid === null;
    if (!venue && !neverDelivered) continue;
    if (venue && deliveredTo(venue, q)) {
      tally.skipped++;
      continue;
    }
    const key = venue ? venueKeyOf(venue) : DEFAULT_VENUE_KEY;
    if (!(await claimVenueRedelivery(q.id, key))) {
      tally.skipped++;
      continue;
    }
    const delivery = await deliverToDecider({
      projectId: q.projectId,
      questionId: q.id,
      deciderId: q.askedOf,
    }).catch((err: unknown) => ({
      reached: false as const,
      cause: `delivery threw: ${err instanceof Error ? err.message : String(err)}`,
      restoredBy: 'core',
    }));
    await settleVenueRedelivery(q.id, key, delivery);
    if (delivery.reached) tally.put++;
    else {
      tally.failed++;
      logger.warn(
        { questionId: q.id, venue: key, cause: delivery.cause },
        'venue-redelivery: a question was not put to its project venue',
      );
    }
  }
  return tally;
}
