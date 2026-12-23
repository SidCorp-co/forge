import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { questionVenueRedeliveries } from '../db/schema-questions.js';

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 60 * 60 * 1000;

/** Claim the (question, venue) put: true to the one caller that may post it. */
export async function claimVenueRedelivery(questionId: string, venueKey: string): Promise<boolean> {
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

/** Keep what the put came to on its claimed row. */
export async function settleVenueRedelivery(
  questionId: string,
  venueKey: string,
  delivery: { reached: boolean },
): Promise<void> {
  await db
    .update(questionVenueRedeliveries)
    .set({ reached: delivery.reached, outcome: delivery })
    .where(
      and(
        eq(questionVenueRedeliveries.questionId, questionId),
        eq(questionVenueRedeliveries.venueKey, venueKey),
      ),
    );
}
