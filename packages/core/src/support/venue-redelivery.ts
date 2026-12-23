// An open product question delivered elsewhere is put again to the decision venue its project names
// later (ISS-1977 criterion 3). A question asked before the project set `decisionVenue` (or while it named
// another) stays where it was put, and the person who owes it reads the venue. Core puts it there once
// per (question, venue), through the one delivery path (`deliverToDecider`, which posts, records where
// and says why where it reached nobody). The claim is the insert of `question_venue_redeliveries`, so a
// restart or a second core never posts one twice; a put that reached nobody keeps its cause and is tried
// again at most twice more, an hour apart; a question answered, voided, owed by no one, or already in
// the venue is skipped by name in the tally.

import type { DecisionVenue } from '@forge/contracts/support-technical';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, questionVenueRedeliveries } from '../db/schema-questions.js';
import { logger } from '../lib/logger.js';
import { decisionVenueOf } from './decision-venue.js';
import { deliverToDecider } from './product-decider-delivery.js';

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 60 * 60 * 1000;
const PER_SWEEP = 50;

export const venueKeyOf = (venue: DecisionVenue): string =>
  venue.kind === 'dm' ? 'dm' : `thread:${venue.rid}:${venue.tmid}`;

/** Whether a question the venue's own delivery recorded is already where the venue says. */
export function deliveredTo(
  venue: DecisionVenue,
  q: { dmRid: string | null; threadRid: string | null; threadTmid: string | null },
): boolean {
  if (venue.kind === 'dm') return q.dmRid !== null && q.threadRid === null;
  return q.threadRid === venue.rid && q.threadTmid === venue.tmid;
}

export interface VenueRedeliveryTally {
  /** Questions put to their project's venue now. */
  put: number;
  /** Puts that reached nobody, each with its cause kept on the question's row. */
  failed: number;
  /** Open questions already in the venue, claimed before, or past their attempts. */
  skipped: number;
}

/** The open product questions delivered somewhere (a direct message or a thread), oldest first. */
async function deliveredOpenQuestions() {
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
        or(isNotNull(agentQuestions.deciderDmRid), isNotNull(agentQuestions.deciderThreadRid)),
      ),
    )
    .orderBy(agentQuestions.createdAt)
    .limit(PER_SWEEP);
}

/** Claim the (question, venue) put: true to the one caller that may post it. */
async function claim(questionId: string, venueKey: string): Promise<boolean> {
  const got = await db
    .insert(questionVenueRedeliveries)
    .values({ questionId, venueKey })
    .onConflictDoUpdate({
      target: [questionVenueRedeliveries.questionId, questionVenueRedeliveries.venueKey],
      set: {
        attempts: sql`${questionVenueRedeliveries.attempts} + 1`,
        reached: null,
        attemptedAt: sql`now()`,
      },
      setWhere: sql`${questionVenueRedeliveries.reached} = false
        and ${questionVenueRedeliveries.attempts} < ${MAX_ATTEMPTS}
        and ${questionVenueRedeliveries.attemptedAt} < now() - ${RETRY_AFTER_MS} * interval '1 millisecond'`,
    })
    .returning({ questionId: questionVenueRedeliveries.questionId });
  return got.length > 0;
}

/** Put every open delivered question to the venue its project names, once each. */
export async function redeliverToNamedVenues(): Promise<VenueRedeliveryTally> {
  const tally: VenueRedeliveryTally = { put: 0, failed: 0, skipped: 0 };
  const venues = new Map<string, DecisionVenue | null>();
  for (const q of await deliveredOpenQuestions()) {
    if (!q.askedOf) continue;
    if (!venues.has(q.projectId)) venues.set(q.projectId, await decisionVenueOf(q.projectId));
    const venue = venues.get(q.projectId);
    // a project that names no venue keeps the route its questions had: nothing to put again
    if (!venue) continue;
    if (deliveredTo(venue, q)) {
      tally.skipped++;
      continue;
    }
    const key = venueKeyOf(venue);
    if (!(await claim(q.id, key))) {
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
    await db
      .update(questionVenueRedeliveries)
      .set({ reached: delivery.reached, outcome: delivery })
      .where(
        and(
          eq(questionVenueRedeliveries.questionId, q.id),
          eq(questionVenueRedeliveries.venueKey, key),
        ),
      );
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
