/**
 * Whether a decision's words say what it waits on (ISS-1855, ISS-2072, ISS-2283 c110): a condition,
 * a role or a project member before a set act or after "waits on", or a person named the way a room
 * names them (`room-name.ts`). Pure, so the stale list and an issue's standing read one rule.
 */

import { roomNameIn } from './room-name.js';

// A master's own dated "queued" names no person, so it must not hide the issue; "owner rule" is a noun (ISS-2072, ISS-1855).
const ROLE = 'owner|orchestrator|operator|BA|vendor|customer|person';
const NEGATED = /\b(?:no|nobody|none|not|never|nor)\b[^.;]{0,20}$/i;
const ACTS =
  'opens?|answers?|decides?|confirms?|approves?|names?|says?|rules|supplies|provides?|gives?|signs?|grants?';

function waitPatterns(people: readonly string[]): { may: RegExp; until: RegExp } {
  const names = people
    .map((n) => n.trim())
    .filter((n) => n.length >= 3)
    .map((n) => n.replace(/[.*+?^$()|{}[\]\\]/g, '\\$&'));
  const person = `(?<![\\p{L}\\p{N}])(?:${[ROLE, ...names].join('|')})(?![\\p{L}\\p{N}])`;
  const subject = `${person}(?!\\s+(?:rule|ruling|policy)\\b)`;
  return {
    may: new RegExp(
      `\\bwait(?:s|ing)? (?:on|for) (?:the |an? )?${person}|${subject}[^.;]{0,30}\\b(?:decides?|answers?|supplies|provides?|confirms?|approves?|rules|owes?|must|to (?:decide|answer|supply|confirm|rule))\\b`,
      'giu',
    ),
    until: new RegExp(
      `\\b(?:until|unless|before) (?:(?:the |an? )?${person}|he|she|they) (?:${ACTS})\\b`,
      'iu',
    ),
  };
}

export const namesWhatItWaitsOn = (
  d: { condition: string | null; decision: string | null; why: string },
  people: readonly string[] = [],
  agents: readonly string[] = [],
): boolean => d.condition !== null || claimsAWait(`${d.decision ?? ''} ${d.why}`, people, agents);

// "waits only on its date", or "waits on no person, only the date: <what falls due>" (ISS-2283 c134, FB-1823).
const NOBODY = '(?:no (?:one|person|people|body)|nobody|no-one)';
const THE_DATE = '(?:the|its|that|this) (?:date|until)';
const DATE_ONLY = [
  new RegExp(
    String.raw`\bwait(?:s|ing)? (?:only |just )?(?:on|for) (?:only |just )?${THE_DATE}\b`,
    'i',
  ),
  new RegExp(
    String.raw`\bwait(?:s|ing)? (?:on|for) ${NOBODY}\b[^.;]{0,40}?\b(?:only|but|just) (?:on |for )?${THE_DATE}\b`,
    'i',
  ),
  new RegExp(
    String.raw`\bwait(?:s|ing)? (?:on|for) ${NOBODY}\b[^.;]{0,60}?\b(?:by|on|at) (?:then|${THE_DATE})\b`,
    'i',
  ),
];

/** The wording read as a hold on its date alone, which a warning or a brief line quotes to the master. */
export const DATE_ONLY_WORDS = 'waits only on its date: <what falls due by then>';

/** Whether a decision's words say it waits on no person, only on its own date or what falls due by then. */
export const waitsOnlyOnItsDate = (d: { decision: string | null; why: string }): boolean => {
  const text = `${d.decision ?? ''} ${d.why}`;
  return DATE_ONLY.some((re) => re.test(text));
};

/**
 * Whether a hold says what it waits on, as the stale list reads it: a person or a condition, or, for
 * one with a date to come, that date alone. The events door warns on a write this reads false (c135).
 */
export const holdSaysWhatItWaitsOn = (
  d: { condition: string | null; decision: string | null; why: string; until: Date | null },
  people: readonly string[] = [],
  agents: readonly string[] = [],
): boolean => namesWhatItWaitsOn(d, people, agents) || (d.until !== null && waitsOnlyOnItsDate(d));

function claimsAWait(text: string, people: readonly string[], agents: readonly string[]): boolean {
  const { may, until } = waitPatterns(people);
  if (until.test(text) || roomNameIn(text, agents) !== null) return true;
  return [...text.matchAll(may)].some((m) => !NEGATED.test(text.slice(0, m.index)));
}
