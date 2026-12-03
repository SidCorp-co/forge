// A rule with no spec card, found by the daily run (ISS-1539, REQ-117 BC-1: "a planted rule with no card
// makes the check go red naming the rule"). `knowledge/rule-ledger.ts:readRuleLedgerCheck` says which
// rules hold no card; the daily run (`reply-bars-daily.ts`) records each as an observe-only finding named
// by its slug, one row per project, rule slug and day, never a refusal (a rule write is policy input) and
// never a reopen. The master is owed each finding still standing (`masters/owed.ts`), and the project
// status reads them back beside its unheld rules (`project-status/unheld-rules.ts`).

import type { StatusRuleCheck } from '@forge/contracts/project-status';
import type { RuleLedgerCheck } from '@forge/contracts/rule-card';
import { and, eq, max, min } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportReplyBarDays } from '../db/schema-support-replay.js';

/** The rule the daily run names these findings under; the room column holds the unheld rule's slug. */
export const RULE_CARD_RULE = 'rule_without_card';

/** One finding per rule with no card, named by its slug: what the daily run records. */
export function ruleCardFindings(
  check: RuleLedgerCheck,
): { room: string; rule: typeof RULE_CARD_RULE; detail: string }[] {
  return check.unheld.map((r) => ({
    room: r.slug,
    rule: RULE_CARD_RULE,
    detail: `the rule ${r.slug} (${r.origin}) holds no spec card, so only a prompt line or a memory holds it; the bar is a card on every rule`,
  }));
}

/** The findings the daily run has recorded: each slug with the day first seen, and when one was last recorded. */
export async function readRuleCheckRecords(
  projectId: string,
): Promise<{ firstSeen: Map<string, string>; lastFoundAt: string | null }> {
  const rows = await db
    .select({
      slug: supportReplyBarDays.room,
      first: min(supportReplyBarDays.day),
      last: max(supportReplyBarDays.createdAt),
    })
    .from(supportReplyBarDays)
    .where(
      and(
        eq(supportReplyBarDays.projectId, projectId),
        eq(supportReplyBarDays.rule, RULE_CARD_RULE),
      ),
    )
    .groupBy(supportReplyBarDays.room);
  const lasts = rows.map((r) => r.last).filter((d): d is Date => d !== null);
  return {
    firstSeen: new Map(rows.flatMap((r) => (r.first ? [[r.slug, r.first] as const] : []))),
    lastFoundAt:
      lasts.length === 0
        ? null
        : new Date(Math.max(...lasts.map((d) => d.getTime()))).toISOString(),
  };
}

/**
 * The check as a read serves it: red, naming each rule with no card now, with the day the daily run
 * first recorded it (null until a run has). `lastFoundAt` is when the run last recorded one.
 */
export async function ruleCheckOf(
  projectId: string,
  check: RuleLedgerCheck,
): Promise<StatusRuleCheck> {
  const { firstSeen, lastFoundAt } = await readRuleCheckRecords(projectId);
  return {
    check: RULE_CARD_RULE,
    lastFoundAt,
    red: check.unheld.map((r) => ({ slug: r.slug, firstSeen: firstSeen.get(r.slug) ?? null })),
  };
}

/** The findings the master is owed: recorded by the daily run and still standing (the rule still holds no card). */
export async function ruleFindingsOwed(
  projectId: string,
  check: RuleLedgerCheck,
): Promise<{ slug: string; firstSeen: string }[]> {
  const { firstSeen } = await readRuleCheckRecords(projectId);
  return check.unheld.flatMap((r) => {
    const seen = firstSeen.get(r.slug);
    return seen ? [{ slug: r.slug, firstSeen: seen }] : [];
  });
}
