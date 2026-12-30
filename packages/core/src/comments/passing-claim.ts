// A comment that words its issue as passing or ready while a criterion has no runtime verdict (ISS-2093
// c14) is answered with a warning naming each unrun criterion, read as the master's self-audit reads
// them (`issues/unrun-criteria.ts`). Agent wording is no kernel input: it is warned, never refused.

import { unrunCriteriaOf } from '../issues/index.js';

/** The words of a passing or ready claim, in English and Vietnamese. */
const PASSING_RE =
  /\bpass(?:es|ed|ing)?\b(?!\s+(?:to|it|on|along|through|over|back)\b)|\b(?:all\s+)?green\b|\bready\b|\b(?:criteria|criterion|all)\s+(?:\S+\s+){0,3}?(?:met|hold|holds)\b|(?<![\p{L}])(?:đạt|sẵn\s+sàng)(?![\p{L}])/giu; // i18n-allow: the Vietnamese "passing" and "ready" being read
/** What, earlier in the same clause, makes the claim a denial, a condition or a question. */
const NOT_SO =
  /\b(?:not|never|no|unrun|until|once|if|whether|when|before|after|nothing|none)\b|n['’]t\b|(?<![\p{L}])(?:chưa|không|khi|nếu|sau\s+khi)(?![\p{L}])/iu; // i18n-allow: the Vietnamese denial and condition words
const CLAUSE_START = /[.;!?\n](?!\d)/g;

/** The first passing or ready claim `body` asserts, or null where it asserts none. */
export function passingClaimIn(body: string): string | null {
  for (const found of body.matchAll(PASSING_RE)) {
    const before = body.slice(0, found.index);
    const starts = [...before.matchAll(CLAUSE_START)];
    const last = starts.at(-1);
    const from = last ? last.index + 1 : 0;
    if (NOT_SO.test(before.slice(from))) continue;
    if (
      body
        .slice(found.index + found[0].length)
        .trimStart()
        .startsWith('?')
    )
      continue;
    return found[0];
  }
  return null;
}

/**
 * The warning a comment on `issueId` is answered with where its body words the issue as passing or
 * ready and a criterion has no runtime verdict; null otherwise.
 */
export async function unrunPassingWarning(issueId: string, body: string): Promise<string | null> {
  const claim = passingClaimIn(body);
  if (!claim) return null;
  const unrun = await unrunCriteriaOf(issueId);
  if (!unrun) return null;
  return `COMMENT_UNRUN_CRITERIA: "${claim}" words this issue as passing or ready. ${unrun.say}`;
}
