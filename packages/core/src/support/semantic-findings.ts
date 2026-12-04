// The semantic judge's findings for a day (ISS-1534, ISS-1540): per room and test, how many of the day's
// judged replies failed it and the reason of the first, named `semantic_<test>` like a computational rule
// (`reply-bars-daily.ts`). A finding is a room's, never a reply's words. It goes by the daily ladder as
// `observed` the first day, then `warned`; only a judge the owner has calibrated reopens (`semantic-judge-store.ts:judgeMayReopen`).

import { SEMANTIC_TEST_NAMES, type SemanticTest } from '@forge/contracts/support-judge';
import type { StoredVerdict } from './semantic-judge-store.js';

export type SemanticRule = `semantic_${SemanticTest}`;

export const semanticRuleOf = (t: SemanticTest): SemanticRule => `semantic_${t}`;
export const isSemanticRule = (rule: string): rule is SemanticRule =>
  SEMANTIC_TEST_NAMES.some((t) => semanticRuleOf(t) === rule);

export interface SemanticBreach {
  room: string;
  rule: SemanticRule;
  detail: string;
}

/** The rooms and tests a day's readings fail, each with its count and the first reason; a room that fails none is left out. */
export function semanticBreaches(verdicts: readonly StoredVerdict[]): SemanticBreach[] {
  const rooms = [...new Set(verdicts.map((v) => v.room))].sort();
  const out: SemanticBreach[] = [];
  for (const room of rooms) {
    const mine = verdicts.filter((v) => v.room === room);
    for (const test of SEMANTIC_TEST_NAMES) {
      const failed = mine.filter((v) => v.readings[test]?.verdict === 'fail');
      if (failed.length === 0) continue;
      const reason = failed[0]?.readings[test]?.reason ?? '';
      out.push({
        room,
        rule: semanticRuleOf(test),
        detail: `${failed.length} of ${mine.length} judged replies failed ${test}${reason ? `: ${reason}` : ''}`,
      });
    }
  }
  return out;
}
