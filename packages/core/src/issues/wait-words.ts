// What a decision's words say it waits on (ISS-1855, ISS-2072, ISS-2283 c110, c134), one rule for the stale list, a standing and the events door.

import { roomNameIn } from './room-name.js';

export const STATUSES_THAT_HOLD_A_WAIT = [
  'open',
  'reopen',
  'approved',
  'in_progress',
  'needs_info',
  'on_hold',
] as const;

const ROLE = 'owner|orchestrator|operator|BA|vendor|customer|person';
const NEGATED = /\b(?:no|nobody|none|not|never|nor)\b[^.;]{0,20}$/i;
const ACTS =
  'opens?|answers?|decides?|confirms?|approves?|names?|says?|rules|supplies|provides?|gives?|signs?|grants?';

const AHEAD = String.raw`(?:[^.;:,]{1,30}?(?:,\s*(?:then |and |or )?|\s+(?:then|and|or)\s+)){0,3}`;

function waitPatterns(people: readonly string[]): { may: RegExp; until: RegExp } {
  const names = people
    .map((n) => n.trim())
    .filter((n) => n.length >= 3)
    .map((n) => n.replace(/[.*+?^$()|{}[\]\\]/g, '\\$&'));
  const person = `(?<![\\p{L}\\p{N}])(?:${[ROLE, ...names].join('|')})(?![\\p{L}\\p{N}])`;
  const subject = `${person}(?!\\s+(?:rule|ruling|policy)\\b)`;
  return {
    may: new RegExp(
      `\\bwait(?:s|ing)? (?:on|for) ${AHEAD}(?:the |an? )?${person}|${subject}[^.;]{0,30}\\b(?:decides?|answers?|supplies|provides?|confirms?|approves?|rules|owes?|must|to (?:decide|answer|supply|confirm|rule))\\b`,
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

export const DATE_ONLY_WORDS = 'waits only on its date: <what falls due by then>';

export const WAITER_WHO =
  "<who> a member, creator, org owner or admin, chat member or other team's bot of its rooms, by name, mailbox, handle or chat username, or a role like the owner";

export const AGENT_WAITER =
  "another team's bot in the project's rooms is a waiter by the name its rooms know it by (\"waits on Jarvis\"), shown as an agent; the project's own master or room bot is none";

export const waitsOnlyOnItsDate = (d: { decision: string | null; why: string }): boolean => {
  const text = `${d.decision ?? ''} ${d.why}`;
  return DATE_ONLY.some((re) => re.test(text));
};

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
