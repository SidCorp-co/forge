// The channel record's rules and, since ISS-1834, its notebook of decisions and waits: the reads and
// writes of `support_channel_rules`, which only the `support` domain writes. A rule is one per message;
// a decision or a wait is dated, sourced, carries its recheck, and is retired by a later entry's mark.

import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportChannelRules } from '../db/schema-support.js';
import type { RuleRow } from './channel-store.js';

/** The entries of a channel's record that are standing rules, oldest first. */
export const isRule = (r: RuleRow): boolean => r.kind === 'rule';

/** The short mark an entry is shown with and a later entry names to replace it. */
export const markOf = (id: string): string => id.slice(0, 8);

export async function rulesOf(channelId: string): Promise<RuleRow[]> {
  return db
    .select()
    .from(supportChannelRules)
    .where(and(eq(supportChannelRules.channelId, channelId), isNull(supportChannelRules.removedAt)))
    .orderBy(asc(supportChannelRules.createdAt));
}

/**
 * Add a rule; a rule already linked to the same message is that rule, read again from it: its text
 * takes this reading.
 */
export async function addRule(values: typeof supportChannelRules.$inferInsert): Promise<RuleRow> {
  if (values.messageId == null) {
    const [row] = await db.insert(supportChannelRules).values(values).returning();
    if (!row) throw new Error('support: a rule was not inserted');
    return row;
  }
  const [row] = await db
    .insert(supportChannelRules)
    .values(values)
    .onConflictDoUpdate({
      target: [supportChannelRules.channelId, supportChannelRules.messageId],
      targetWhere: sql`removed_at IS NULL AND message_id IS NOT NULL AND kind = 'rule'`,
      set: { text: values.text },
    })
    .returning();
  if (!row) throw new Error('support: a rule neither inserted nor updated');
  return row;
}

export async function removeRule(channelId: string, ruleId: string): Promise<boolean> {
  const rows = await db
    .update(supportChannelRules)
    .set({ removedAt: new Date() })
    .where(
      and(
        eq(supportChannelRules.channelId, channelId),
        eq(supportChannelRules.id, ruleId),
        isNull(supportChannelRules.removedAt),
      ),
    )
    .returning({ id: supportChannelRules.id });
  return rows.length > 0;
}

/** How many live decisions and waits the channel's notebook holds. */
export async function liveNoteCount(channelId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(supportChannelRules)
    .where(
      and(
        eq(supportChannelRules.channelId, channelId),
        isNull(supportChannelRules.removedAt),
        sql`${supportChannelRules.kind} <> 'rule'`,
      ),
    );
  return row?.n ?? 0;
}

/** The live entry of the channel whose mark (the first 8 characters of its id) is this, or null. */
export async function entryByMark(channelId: string, mark: string): Promise<RuleRow | null> {
  const [row] = await db
    .select()
    .from(supportChannelRules)
    .where(
      and(
        eq(supportChannelRules.channelId, channelId),
        isNull(supportChannelRules.removedAt),
        sql`left(${supportChannelRules.id}::text, 8) = ${mark}`,
      ),
    )
    .limit(1);
  return row ?? null;
}
