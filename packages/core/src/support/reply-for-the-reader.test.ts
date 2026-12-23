// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/reply-card.ts
// @direct-test-of packages/core/src/support/work-cards.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/support/room-conduct.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// ISS-1534 (owner 2026-12-03): 109 replies in the users' rooms ran a median 350 characters, a fifth of
// them hedged on what the agent had not checked, 21 cited a version or the release ledger, 28 opened on
// "according to the record I read", and one person was answered six times in 22 minutes, after
// ISS-1414, ISS-1522 and ISS-1524 had closed. The texts the agent reads taught provenance: "cites each
// source in brackets", "quoting the version it returns", "said dated". Each is rewritten in place here
// and each new sentence is pinned: remove one and the test names the surface and the sentence.

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { REPLY_CARD } from './reply-card.js';
import { ROOM_ACT_CARDS } from './room-cards.js';
import { SHOW_HOW } from './room-conduct.js';
import { WORK_ACT_CARDS } from './work-cards.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');

type Surface = { name: string; text: string };
/** ISS-1611: the one teaching of the read-this-turn class, in the guide's read-this-turn paragraph. */
const MERGED_RULE =
  'A status, result, gap, count or time is stated only from a read or run of this turn: the status and scope of an MR from its diff and base, each gap of a test review re-checked against the code, a completion time from `date -u` or the CI log, never an estimate, a count from the read that gave it; what you did not read is not stated, and is said plainly as not confirmed now.';

type Taught = { surface: string; sentence: string };

/** The sentences each surface must still say, and the ones no surface may say again. */
const TAUGHT: Taught[] = [
  {
    surface: 'guide',
    sentence:
      'A reply is written for the person reading it, never as a log of your work. Its first line is the outcome: done, not done, or what they must do.',
  },
  {
    surface: 'guide',
    sentence:
      "Say only what the person needs: a confirmation is one line, an explanation is bullets, a process or a screen is a picture or a small A → B → C flow with numbered steps, in the plain words the person used and never the records' or the product's internal terms",
  },
  {
    surface: 'guide',
    sentence:
      'Steps are numbered lines; a decision is numbered options with your recommendation in bold.',
  },
  {
    surface: 'guide',
    sentence:
      'A doubt is said only where it changes what the person must do, once, as the last line; never a doubt beside a fact you hold.',
  },
  {
    surface: 'guide',
    sentence:
      'A room reads what is so, never where you read it: no source in brackets, no "according to the record I read", no time you read it and no version, release or ledger line.',
  },
  {
    surface: 'guide',
    sentence:
      'and told to a person only as live, not live yet, or when, never its version number unless they asked which version runs (then the number from that read, in one line);',
  },
  {
    surface: 'guide',
    sentence:
      'a later thought is folded into your next answer: never "one more thing" or "to add" after it; a second message to the same person within fifteen minutes goes only where it changes what they must do now',
  },
  {
    surface: 'guide',
    sentence:
      "A picture in place of words (a screen, a flow, numbers) is taught by the render tool's card",
  },
  { surface: 'guide', sentence: 'A check handed you this turn is said as what was checked' },
  {
    surface: 'guide',
    sentence: MERGED_RULE,
  },
  {
    surface: 'guide',
    sentence: 'with no clock time to a person, never who made it',
  },
  // ISS-1534, ISS-1535 (release 0.4.0-dev.978 replay, 2026-12-08): replies that said what a screen shows with no look, an outcome
  // that said "I read the record" with no read in its turn, and a case answer that posted anew inside the budget
  {
    surface: 'guide',
    sentence:
      'Without a look a step names where to go and what to do ("open Mapping, then set the field"), never what is there or not there ("you will see", "the item shows", "the button is not showing"): that a thing shows is for a look to say.',
  },
  // ISS-1534 (release 0.4.0-dev.982 replay, 2026-12-08): five replies repeated back what a person said they see, one sent a
  // person to press a named control; no look stood behind either
  {
    surface: 'guide',
    sentence:
      'What a person tells you they see is theirs, no look of yours: never repeat it back as the screen\'s state ("the Mapping item is not showing"), and where you need to know, ask them in a question ("do you see a Mapping item?").',
  },
  {
    surface: 'guide',
    sentence:
      'Without a look, no step sends them to press or click a named control (press "Save"): say what you will do and that you have not looked at the screen yet.',
  },
  {
    surface: 'card support.reply',
    sentence:
      'Never press or click a named control; what a person says they see is theirs, not a look.',
  },
  {
    surface: 'guide',
    sentence:
      'Every outcome you post follows a read, a look, a search or a case answer made in the same turn: saying you read or checked something never stands in for the read',
  },
  {
    surface: 'guide',
    sentence:
      'a case answer that lands within ten minutes of your last post (the edit window) with the person silent is an edit of that post (support.edit) where it corrects or completes it, never where it carries a new fact',
  },
  {
    surface: 'card support.reply',
    sentence:
      'Without a look a step names where to go and what to do, never what is or is not there.',
  },
  { surface: 'card support.reply', sentence: 'outcome first, only what they need in plain words' },
  {
    surface: 'card support.reply',
    sentence: 'Never its version (unless asked), source or read time.',
  },
  {
    surface: 'card support.releases',
    sentence:
      'Read the version for yourself; to a person say only live, not live yet, or when, never its number unless they asked which version runs.',
  },
  {
    surface: 'card support.deployment',
    sentence:
      'as live or not live yet, never its revision to a room of the product’s users unless they asked which version runs',
  },
  {
    surface: 'card support.audit',
    sentence: 'or one opening on what you read or which version, never for its length',
  },
  { surface: 'card support.search', sentence: "keeping each hit's `cite` in the post's `why`" },
  {
    surface: 'brief line',
    sentence:
      'the outcome first, only what they need; no version unless asked, source or read time',
  },
];

const GONE = [
  'cites each source it used in brackets',
  'Quote the version it returns',
  'quoting the version it returns',
  'quoting the revision',
  'is said dated',
  'said dated and never whose',
  '(dated)',
  'a few lines on what was asked',
  // owner 2026-12-04: the character and line count is the wrong measure of a reply
  'five lines at most',
  'no paragraph runs past 3 lines',
  'Short is the rule',
  'a reply past five',
];

const surfaces = (): Surface[] => [
  { name: 'guide', text: ROOM_AGENT_GUIDE.body },
  { name: 'card support.reply', text: JSON.stringify(REPLY_CARD) },
  { name: 'card support.releases', text: JSON.stringify(WORK_ACT_CARDS.releases) },
  { name: 'card support.deployment', text: JSON.stringify(WORK_ACT_CARDS.deployment) },
  { name: 'card support.audit', text: JSON.stringify(ROOM_ACT_CARDS.audit) },
  { name: 'card support.search', text: JSON.stringify(ROOM_ACT_CARDS.search) },
  { name: 'brief line', text: SHOW_HOW },
];

/** Every way the served texts leave the rewrite: a sentence lost from its surface, or an old one back. */
function violations(on: readonly Surface[]): string[] {
  const out: string[] = [];
  const text = (name: string) => flat(on.find((s) => s.name === name)?.text ?? '');
  for (const t of TAUGHT) {
    // a JSON-held card text carries escaped quotes: compare on the unescaped form
    const held = text(t.surface).split('\\"').join('"').split("\\'").join("'");
    if (!held.includes(flat(t.sentence))) out.push(`${t.surface} lost: "${t.sentence}"`);
  }
  for (const s of on) {
    for (const old of GONE) {
      if (flat(s.text).includes(old)) out.push(`${s.name} still says: "${old}"`);
    }
  }
  return out;
}

describe('a reply is written for the reader, not as a log of the work (ISS-1534)', () => {
  it('every served surface carries each sentence of the rewrite and none of the wording it replaced', () => {
    expect(violations(surfaces())).toEqual([]);
  });

  it('goes red naming the surface and the sentence when one is removed', () => {
    for (const t of TAUGHT) {
      const cut = surfaces().map((s) =>
        s.name === t.surface ? { ...s, text: s.text.split(t.sentence.slice(0, 40)).join('') } : s,
      );
      expect(violations(cut).some((v) => v.startsWith(`${t.surface} lost`))).toBe(true);
    }
  });

  it('goes red when the old provenance wording is put back beside the new', () => {
    const back = surfaces().map((s) =>
      s.name === 'guide'
        ? { ...s, text: `${s.text} An answer cites each source it used in brackets.` }
        : s,
    );
    expect(violations(back)).toContain('guide still says: "cites each source it used in brackets"');
  });

  it('keeps every practice line of the cards within its 300-character cap', () => {
    for (const card of [REPLY_CARD, WORK_ACT_CARDS.releases, ROOM_ACT_CARDS.audit]) {
      for (const line of card.practice) expect(line.length).toBeLessThanOrEqual(300);
    }
  });
});

// REQ-113 (owner): a person's need is understood and written as the logic it means, never kept as a
// quote of them; the source is given as who and when. Each sentence is pinned: remove it and this
// names it.
describe('a person’s need is written as its logic, never a quote (REQ-113)', () => {
  const NEED = [
    {
      surface: 'guide',
      sentence:
        "goes into the record or a product agent's brief as the need you understood, written as the logic it means (the entities, the rules, the states and who acts), never as a quote;",
    },
    {
      surface: 'guide',
      sentence:
        'where the mapping is unsure you ask the person to confirm it first, and the source is given as who said it and when.',
    },
    {
      surface: 'guide',
      sentence: 'citing their message by who wrote it and when, their word an alias and no quote',
    },
    {
      surface: 'card support.rule',
      sentence:
        'the instruction understood and written as the logic it means (entities, rules, states, who acts), never a quote, asking them to confirm where the mapping is unsure, the source who and when',
    },
  ];
  const on = (): Surface[] => [
    ...surfaces(),
    { name: 'card support.rule', text: JSON.stringify(ROOM_ACT_CARDS.rule) },
  ];
  const lacking = (list: readonly Surface[]) =>
    NEED.filter(
      (t) => !flat(list.find((s) => s.name === t.surface)?.text ?? '').includes(t.sentence),
    );

  it('serves each sentence, and none of the lines that kept a person’s own words', () => {
    expect(lacking(on())).toEqual([]);
    const text = flat(
      on()
        .map((s) => s.text)
        .join(' '),
    );
    expect(text).not.toContain(
      "goes into the record or a product agent's brief in their own words",
    );
    expect(text).not.toContain('their words quoted');
    expect(text).not.toContain('support.rule { thread, message, text } in their words');
  });

  it('goes red naming a sentence when it is removed', () => {
    for (const t of NEED) {
      const cut = on().map((s) =>
        s.name === t.surface ? { ...s, text: s.text.split(t.sentence).join('') } : s,
      );
      expect(lacking(cut).map((n) => n.sentence)).toEqual([t.sentence]);
    }
  });
});
