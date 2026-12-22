// @direct-test-of packages/core/src/support/case-cards.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// @direct-test-of packages/core/src/support/rest-cards.ts
// ISS-1532 (FB-900, FB-901) and ISS-1553 (FB-906): the room agent answered a request for a change as
// done or Forge's to fix before it checked it could, may and need do it, and told a person to do what
// it could do itself; a master answered an ask about a supplier's scope from one of two brands. Core
// refuses nothing of an agent's behaviour: what it followed is the served text, so each sentence that
// teaches the other way is pinned, and a copy of the text with the sentence removed is planted and seen
// red naming its rule.

import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE } from '../guides/dispatch-guide.js';
import { servedGuideBody } from '../guides/index.js';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { actCard } from './act-cards.js';
import { masterToldNote } from './master-tell.js';
import { SUPPORT_REST_CARDS } from './rest-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (s: string) => s.split(/\s+/).join(' ');

const GUIDE = flat(servedGuideBody(ROOM_AGENT_GUIDE));
const MASTER = flat(DISPATCH_GUIDE.body);
const card = (act: Parameters<typeof actCard>[0]) => flat(JSON.stringify(actCard(act)));
const rest = (route: keyof typeof SUPPORT_REST_CARDS) =>
  flat(JSON.stringify(SUPPORT_REST_CARDS[route]));

/** Each rule, the served text that carries it, and the sentence whose removal turns it red. */
const RULES = [
  {
    rule: 'check-before-a-change-is-answered',
    text: GUIDE,
    says: "check from a read of this turn that it can be made (the route or tool exists), may be made (the person's role, your grant, the project's rules) and needs making (it is not already as asked)",
  },
  {
    rule: 'not-confirmed-is-said',
    text: GUIDE,
    says: 'What no read of this turn reached you say as not confirmed, once, in one line',
  },
  {
    rule: 'do-the-act-never-tell-a-person-to',
    text: GUIDE,
    says: 'Where you hold the tool for the act, make it yourself and tell it from its result; never tell a person to do what you can do',
  },
  {
    rule: 'never-forge-will-fix-it-to-one-who-asked-how',
    text: GUIDE,
    says: 'never "Forge will fix it, you need do nothing" to one who asked how to do it themselves',
  },
  {
    rule: 'never-under-way-before-a-read',
    text: GUIDE,
    says: "never say a change is under way, implemented or done until a read of this turn or the act's own answer says so",
  },
  {
    rule: 'read-every-brand-and-supplier-and-stg',
    text: GUIDE,
    says: 'read every brand and every supplier in scope and the stg data, each with a read of this turn',
  },
  {
    rule: 'reply-card-checks-a-change',
    text: card('reply'),
    says: 'before you answer, a read this turn shows it can, may and need be made; where you hold the tool, make the act and tell its result, never tell a person to do it',
  },
  {
    rule: 'record-card-checks-then-acts',
    text: card('record'),
    says: 'first read, this turn, that it can, may and need be made (what no read reached is said as not confirmed), then make the act yourself and tell its result',
  },
  {
    rule: 'case-card-names-every-brand',
    text: card('case_say'),
    says: 'carries every brand and supplier in scope and the stg data to read',
  },
  {
    rule: 'releases-card-checks-a-change',
    text: card('releases'),
    says: 'A deploy or change asked for is answered only after a read this turn shows it can, may and need be made',
  },
  {
    rule: 'master-reads-every-brand-and-supplier-and-stg',
    text: MASTER,
    says: 'read every brand and every supplier in scope and the stg data, with reads of this turn, and name each read in your message',
  },
  {
    rule: 'master-corrects-in-the-same-case',
    text: MASTER,
    says: 'is corrected in the same case, with another say that names what changed and what you read this time',
  },
  {
    rule: 'master-tells-card-reads-every-brand',
    text: rest('POST /api/projects/:id/support/master-tells'),
    says: 'State what a supplier covers only after reading every brand, supplier and the stg data this turn',
  },
  {
    rule: 'master-tells-card-corrects-a-resolved-case',
    text: rest('POST /api/projects/:id/support/master-tells'),
    says: 'correct a wrong fact here once the case is resolved, else say again in the case',
  },
];

/** The rules a text no longer teaches. */
const unheld = (texts: Map<string, string>): string[] =>
  RULES.filter((r) => !flat(texts.get(r.rule) ?? '').includes(flat(r.says))).map((r) => r.rule);

describe('each sentence the room agent and the master follow is pinned', () => {
  it.each(RULES)('$rule', ({ text, says }) => {
    expect(text).toContain(flat(says));
  });

  it('planted: a text with its sentence removed goes red naming its own rule', () => {
    const served = new Map(RULES.map((r) => [r.rule, r.text]));
    expect(unheld(served)).toEqual([]);
    for (const r of RULES) {
      const without = new Map(served);
      without.set(r.rule, r.text.replace(flat(r.says), ''));
      expect(unheld(without), r.rule).toEqual([r.rule]);
    }
  });
});

describe('a master’s corrected facts reach the room agent as a correction', () => {
  it('stands the facts in an untrusted frame and teaches an only-what-changed reply', () => {
    const note = masterToldNote('Both brands, read on stg: Brand B has no service attached.');
    expect(note).toContain('Both brands, read on stg: Brand B has no service attached.');
    expect(note).toContain('They are what you now know of the case');
  });
});
