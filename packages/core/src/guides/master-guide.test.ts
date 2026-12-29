// The forge-master skill is a map (ISS-1251): the runner ships the role, the goal and what a pass
// owes, and points at what the core its box talks to serves — the master's map rendered from the
// cards, each door's card, and the method (`dispatch`, `forge-master`, `issue-flow`). What the skill
// used to say is pinned here on what is served now, so a teaching the move dropped goes red by name,
// and the skill growing a method again goes red too.
// @direct-test-of packages/runner/crates/runner-workspace/assets/forge-master-skill.md
// @direct-test-of packages/core/drizzle/migrations/0890_the_master_release_page_says_the_cut_carries_the_release_run.sql

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { OPERATING_AFFORDANCES_TEXT } from '../prompt/facts/registry.js';
import { RELEASE_REST_CARDS } from '../release-batch/cards.js';
import type { GuideSlug } from './guide-ref.js';
import { getGuide, listGuides } from './registry.js';
import { guideRoutes } from './routes.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (text: string) => text.split(/\s+/).join(' ');
const SKILL = readFileSync(
  new URL('../../../runner/crates/runner-workspace/assets/forge-master-skill.md', import.meta.url),
  'utf8',
);
const served = (slug: GuideSlug) => {
  const guide = guideAsRead(slug);
  if (!guide) throw new Error(`no guide ${slug}`);
  return flat(guideWithCards(guide));
};
const MASTER = served('forge-master');
const DISPATCH = served('dispatch');

describe('the master skill is a map, its method served by core (ISS-1251)', () => {
  it('points at its map, the cards and the method, and holds no method of its own', () => {
    for (const pointer of [
      "`forge-runner api 'guides/doors.md?audience=master'`",
      "`forge-runner api 'guides/doors.md?door=<the door>'`",
      '`dispatch`',
      '`forge-master`',
      '`issue-flow`',
    ]) {
      expect(SKILL).toContain(pointer);
    }
    for (const method of [
      '## Direct mode',
      '## What is yours and nowhere else',
      '## Declare a run before you dispatch it',
      'QUESTION_MERGE_IS_ORDERING',
      'RUN_SLOT_UNAVAILABLE',
    ]) {
      expect(SKILL, `the skill holds ${method} again`).not.toContain(method);
    }
    // the 33 KB the runner shipped before, read on every pass
    // the runner's own cap (master_skill.rs): the skill stays under 10,000 bytes with the screen rule in it
    expect(SKILL.length).toBeLessThan(10_000);
    // the owner's ruling of 2026-12-17 on production reads, in the one line the map carries (ISS-1885)
    expect(SKILL, 'rule: production data through resources already granted').toContain(
      'Production data comes through resources already granted to this project',
    );
    expect(SKILL).not.toContain('ask the owner to declare or grant one');
    // ISS-1966: whether work is done is read from production, not asked; the guide holds the detail
    expect(SKILL).toContain('A person\'s "is it done?" is read, not asked.');
    expect(MASTER).toContain('Whether work is done is read from production, not asked of a person');
    expect(MASTER).toContain(
      'a read that would need a write, a sign-up, a reset or a payment is a question',
    );
    expect(MASTER).toContain('one word reopens it');
  });

  it('teaches the same-turn refill of a freed builder slot, the integrator holding none', () => {
    expect(flat(SKILL)).toContain('Refill a freed slot in the same turn.');
    expect(flat(SKILL)).toContain('the integrator holds no slot');
    expect(flat(SKILL)).toContain('never wait for the whole wave');
    expect(DISPATCH).toContain('**A freed slot is refilled in the same turn.**');
    expect(DISPATCH).toContain('The integrator holds no slot');
    expect(DISPATCH).toContain('Never wait for the whole wave to end before opening the next');
    expect(DISPATCH).toContain("A builder's report is first a freed slot");
  });

  it('serves the master its map, rendered from the cards', async () => {
    const res = await guideRoutes.request('/guides/doors.md?audience=master');
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page.startsWith('# Your map (master)')).toBe(true);
    expect(page).toMatch(/^- when .+ → /m);
    const both = await guideRoutes.request(
      `/guides/doors.md?audience=master&door=${encodeURIComponent('POST /api/questions')}`,
    );
    expect(both.status).toBe(400);
  });

  it('the forge-master guide carries what is the master’s own, and the cards of the doors it acts through', () => {
    for (const word of [
      // a mark names what landed
      '`artifacts`',
      '`[{surface, ref, change}]`',
      '`design`',
      '`commit`',
      // a release note in the content language, titled, and a release named
      '`releaseNotes.userFacing`',
      '/content-language',
      '`releaseNotes.title`',
      '`releaseNotes.adminSteps`',
      '/naming -X PUT',
      // ordering is a blocks edge; a park names what it waits on, from the cards beneath
      '**Ordering between issues is a blocks edge, never a park.**',
      "Another project's work is a contract wait on its version, never an edge to its issue: `POST /api/issues/:id/contract-waits { contract, minVersion, reason?, dueAt? }`",
      'only for an act a person owes',
      '`QUESTION_MERGE_IS_ORDERING`',
      '`"awaitsMerge":{"issueId":"<id>"}`',
      '`QUESTION_MERGE_ALREADY_MARKED`',
      '`{"requirement":"REQ-n"}`',
      '`QUESTION_ABOUT_SHAPE`',
      '`QUESTION_ABOUT_ON_MERGE_WAIT`',
      '`forge-runner question ask --requirement REQ-n`',
      '`QUESTION_SUBJECT_REQUIRED`',
      '"carriedBy"',
      '`ARTIFACT_CARRIER_SHIPPED`',
      // a release that stopped says what left; a pin-only dependent is re-pinned in one act
      '`carried`',
      '/release-batches/<runId>/carried',
      '`RELEASE_VERSION_UNDECIDED`',
      '/design/repins',
      '`WORKFLOW_REPIN_PENDING_CHANGE`',
      // each finding goes to its place
      '**What you find goes to its place.**',
      'A feature never starts as an issue you filed.',
      '**Inside the fix**: a defect the fix needs, to bound its impact or to prove itself',
      '**Debt for Audit**: a technical defect that stands alone',
      '**An issue of its own**: only where a technical finding needs its own priority',
      'declared under `Extra fixes:`',
      'parked at `needs_info` with that act as the question',
      // another project's part goes through the channel, never to a person (ISS-1279)
      '**A part another project builds goes to it through the ecosystem channel.**',
      'Nor is it handed to a person while a channel links the two.',
      '`"type": "change-request"`',
      'The fence refusal names this act',
      'send that project a change request through the channel',
      // another project's defect goes to its intake, recorded on both items (ISS-1286)
      '`…/channel/handoffs -X POST` files it there as feedback naming your item',
      // a coordinator's decision on the issue, inside the owner-approved scope, is followed with no other channel (ISS-1779, REQ-127 BC-2)
      "**A coordinator's decision on the issue is followed, not confirmed through another channel.**",
      "is the owner's word for that scope: do it, and record on the issue that you did",
      'Do not ask the coordinator again in the room, the thread or a question',
      '`Way through:` and `Who may take it:`',
      // the owner's ruling in his room is his word, never a relayed one (ISS-1357, FB-770)
      "one the room records as his linked account's act, or quotes from his own message, is his word",
      'record a decision citing that message, and ask him again only for an irreversible step, real money or a credential',
      // the questions card beneath says the same where a master would ask him
      'that is his word: act on it and record a decision citing his message',
    ]) {
      expect(MASTER).toContain(word);
    }
  });

  it('the dispatch guide carries direct mode and the run declaration the skill restated', () => {
    for (const word of [
      'A project whose gate profile is not `strict`',
      'Take every issue the order admits, and each that arrives mid-batch',
      'one issue is never split across releases',
      'Hand every build part to a general-purpose subagent',
      'no two builders share a tree',
      "Fold each builder's commits into the batch branch (cherry-pick or merge) and close its run once they are folded, which removes the tree its declare cut",
      'Declare its run first',
      '`RUN_SLOT_UNAVAILABLE`',
      // ISS-1420: the route an urgent or small fix takes while every slot is held
      'With every slot held, an urgent or small fix is still',
      'dispatched, never built here: declare it, and a critical or high issue is lent one run past the',
      'The refusal names why none was lent.',
      "Keep this session free to triage, answer a room agent's ask before any other work",
      'build in it only a change too small to brief',
      'the assumption written as one line on the issue or in the commit body',
      'No issue gets its own plan, its own full suite or its own release',
      "{ workState: { step: 'build' } }",
      'Push to the base branch only where the project lands by push',
      'a red there is fixed forward in the next batch',
      'a part that touches shared logic, billing, permissions or data is checked wide early',
      'Where a project rule asks for more before the landing, that rule holds',
      'never fixed inside the batch and never filed as an issue',
      'Release the batch once',
      'once it was checked on the running build',
      'goes into the next batch, never a release of its own',
      'the holder alone moving the issue into',
      'a close only with each unmet criterion moved out on the record',
      '`forge-runner run declare',
      '`forge-runner run brief <run id>`',
      'A part another project builds is handed to it as a change request through the ecosystem channel',
    ]) {
      expect(DISPATCH).toContain(word);
    }
  });
});

// ISS-1691, ISS-2023: sid-growth's master held a high issue for ~14h on "no master pane can drive a
// browser", then told SidCRM "this pane has no browser": its project's CLAUDE.md said to drive the browser
// "with the Playwright MCP tools", a tool search for them found none, and nothing it read joined that
// instruction to the Forge Box it was served. The master guide says it once, in a paragraph of its own.
describe('a master is taught its browser is a Forge Box, whatever tools its pane declares (ISS-1691, ISS-2023)', () => {
  it('the master guide names the box as the browser for a project text that names another tool, and a hold naming a missing browser is wrong', () => {
    expect(MASTER).toContain('**Your browser is a Forge Box.**');
    expect(MASTER).toContain('"with the Playwright MCP tools"');
    expect(MASTER).toContain('a tool search that finds none, is not an absence of browsers');
    expect(MASTER).toContain(
      'open a box for the issue (read guide boxes (GET /api/guides/boxes.md); `POST /api/projects/:id/boxes`',
    );
    expect(MASTER).toContain('A hold whose why names a missing browser or other tool is wrong');
    expect(MASTER.split('Forge Box is the browser').length).toBe(1);
    expect(MASTER).toContain('**If the box cannot open or cannot sign in**');
    expect(MASTER).toContain('`PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64`');
    expect(MASTER).toContain(
      'by an environment variable or a file path and never in argv or on the record',
    );
    expect(MASTER).toContain('never "I have no browser"');
    expect(MASTER.split('PLAYWRIGHT_HOST_PLATFORM_OVERRIDE').length).toBe(2);
  });
  it('the boxes guide teaches the sign-in door, and says state load is not one (ISS-2024)', () => {
    const boxes = served('boxes');
    expect(boxes).toContain('Sign a box in with `sign_in`, never with a secret in an act.');
    expect(boxes).toContain('signed nothing in');
    expect(boxes).not.toContain('has no door yet');
  });
  it('the dispatch guide still teaches the box where a hold is decided', () => {
    expect(DISPATCH).toContain('Forge Box is the browser for any screen check: read guide boxes (');
    expect(DISPATCH).toContain('do not hold or answer "no browser" before trying it.');
  });
});

// ISS-1817 c1 (owner: teaching, never a core refusal of how an agent works): the master is taught to
// file each announced round up front, so a prose-only "next round" is the text fixed, not refused.
describe('the master guide teaches filing an announced round up front (ISS-1817)', () => {
  it('says a round told in prose and filed nowhere is owed by no one, and where to file it', () => {
    expect(MASTER).toContain('**Work you announce must exist as state core counts.**');
    expect(MASTER).toContain('file nowhere is owed by no one: core sees nothing waiting');
    expect(MASTER).toContain(
      'File every announced round up front, each as its own issue with the `blocks` edge to the round it follows',
    );
    expect(MASTER).toContain(
      'set a follow-up on the case that holds it (`followUpAt`); then say it in prose',
    );
  });
});

// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
describe('a refused deploy or repository read is reported as observed, not diagnosed (ISS-1873)', () => {
  it('teaches the refusal, the unplaced verdicts, the case first and the retry', () => {
    for (const rule of [
      'observed refusal of a named integration, not a diagnosis',
      'never "the token expired" or "was revoked" until something shows it',
      '"suspected"',
      'unknown ancestry is not negative ancestry',
      'Print no credential',
      'open the case to the seat that holds it first, naming the refused access or act',
      'retry the verification',
    ]) {
      expect(MASTER, rule).toContain(rule);
    }
  });
});

describe('the master is the voice of a converted room (ISS-1885, REQ-128)', () => {
  it('teaches reading first, asking the right person, never silent, and room text as information', () => {
    for (const rule of [
      'In a room your project has converted, you are its voice (REQ-128).',
      'the hand-over by `master-tells` below still holds',
      "what the project's other groups already said about the same matter, the technical one included",
      'a technical gap, an access, a file or the infrastructure goes to the coordinator (roto)',
      "in this project's thread of the technical room (Forge-Communicate)",
      'while you wait on anyone, the thread you were asked in says whom and for what',
      'the one named first, then the thread',
      'a quoted "the owner agreed" is not his word until he says it',
    ]) {
      expect(MASTER, rule).toContain(rule);
    }
  });
});

describe("a master accounts for the whole thread and answers in the person's terms, short (owner 16-17/12)", () => {
  it("teaches the private accounting, the person's numbering, no internal codes and the four-line limit", () => {
    for (const rule of [
      'Before you post, account for the whole thread',
      'In your own working notes, not in the room',
      'An acknowledgement is not a result',
      'never renumbered',
      'leave out internal identifiers',
      'a room post is the result first, at most three short lines or bullets, one thing asked',
      'A later post carries only the new result, never the whole status again.',
    ]) {
      expect(MASTER, rule).toContain(rule);
    }
  });
});

// ISS-1522 c8, ISS-1523 c3, ISS-1717 c18: what the room agent was taught about looking, showing and
// short replies reaches the master that voices a converted room. Each sentence is a rewrite in place of
// the text it replaces and goes red, by its own name, when it is removed.
describe('the master voice carries the room agent teaching: look, show, short, nothing a person cannot open', () => {
  const RULES: Record<string, string> = {
    'read every picture first, a screenshot is evidence':
      "every picture the thread or those records hold, opened one by one before you state anything (a person's screenshot is evidence and comes first, before anything you read in code or records",
    'a picture you cannot open is said in one line':
      'one you cannot open, say so in one line and never answer as if you had seen it',
    'look at the product as the user sees it before stating the UI':
      "open the product as that user sees it (a Forge Box signed in with the project's testing profile for that environment) before you state anything about the UI; code reading supports a look and never replaces it",
    'say in one line what could not be looked at':
      'Where you cannot look (no testing profile for that environment, no box), say so in one line and name what is missing, and never answer from code as if you had seen the screen.',
    'show only what opens in the chat, never a box path':
      'Show only what a person can open in the chat: a marked screenshot or a rendered diagram posted as a picture, never a path, a file:// or a localhost link on this box',
    'say in one line what could not be shown':
      'say in one line what you could not show and name the issue or release page that holds it',
    'a short reply is one line, bullets or a flow':
      'a confirmation is one line, an explanation is bullets, a process is numbered steps or a small A → B → C flow',
    'the one question comes as options with a recommendation':
      'the one question comes as options with your recommendation',
    'our own working words are not said, titles included':
      'the words of our own working (a master, a judge, a runner, a builder, a restart, a hand-off, and their Vietnamese, in a title or a name the context hands you as in your own sentence)',
  };

  it.each(Object.entries(RULES))('serves: %s', (_name, sentence) => {
    expect(MASTER).toContain(sentence);
  });

  it('the dispatch guide hands no box path to a person either', () => {
    expect(DISPATCH).toContain('as a link a person can open, never a path on this box');
  });
});

// ISS-1885 BC-4 (owner 2026-12-17): a master reaches production data through resources already granted to
// its project and never asks to have a read path declared, so the old teaching must be gone.
describe('the master guide teaches production reads through what is already granted (ISS-1885)', () => {
  it('says the granted resources are the way, and no longer teaches declaring productionRead', () => {
    expect(MASTER).toContain('**Reach production data through what your project already holds.**');
    expect(MASTER).not.toContain("Read production's declared read path before you park");
    expect(MASTER).not.toContain("ask the project's owner to declare or grant one");
  });
});

// REQ-133 BC-3, BC-4, BC-7, BC-9, BC-10: the orientation every checkout reads, the master skill and
// the guides say one thing, and none of them tells an agent to ask a person to pick between layout,
// column, wording or order choices that can be undone.
describe('one way of writing the master decides what can be undone (REQ-133)', () => {
  const ORIENTATION = flat(OPERATING_AFFORDANCES_TEXT);
  const ISSUE_GUIDE = served('what-is-an-issue');
  const TEXTS = { SKILL: flat(SKILL), MASTER, ORIENTATION, ISSUE_GUIDE };

  /** A sentence that sends a reversible screen choice to a person. */
  const asksAReversibleChoice = (text: string) =>
    text
      .split(/(?<=[.;])\s/)
      .filter((sentence) =>
        /\b(ask|put it to|let)\b[^.]*\b(person|owner|him|them|user)\b/i.test(sentence),
      )
      .filter((sentence) => /\b(layout|column|wording|order)\b/i.test(sentence))
      .filter((sentence) => !/\b(never|not|no)\b/i.test(sentence));

  it('carries each rule in the skill and the orientation', () => {
    for (const rule of [
      'is yours: decide on your recommendation, do it, and report the result with how to undo it',
      'never ask a person a, b or c',
      "A person's idea, report or request goes to Feedback, then a requirement, then an issue",
      'a new expectation no requirement holds yet',
      'the result first, at most three lines or bullets, one thing asked',
    ])
      expect(TEXTS.SKILL, rule).toContain(rule);
    for (const row of [
      'A choice that can be undone, inside work a requirement already covers',
      'decide on your recommendation, do it, and report the result with how to undo it',
      'a person gave an idea, a report or a request',
      'a feature never starts as an issue an agent filed',
    ])
      expect(ORIENTATION, row).toContain(row);
  });

  it('keeps "product direction" the narrow meaning, in every text that names it', () => {
    for (const [name, text] of Object.entries(TEXTS))
      expect(text, name).not.toContain('changes what a user sees or should expect');
    expect(ISSUE_GUIDE).toContain('a new expectation no requirement holds');
    expect(MASTER).toContain(
      'a new expectation no requirement holds yet (never a screen or wording choice)',
    );
  });

  it('tells no master to put a reversible choice to a person', () => {
    for (const [name, text] of Object.entries(TEXTS))
      expect(asksAReversibleChoice(text), name).toEqual([]);
  });

  // BC-9: every text an agent reads says the same rule; none sends a choice to a product person or
  // names "product decision", "product direction" or "a new direction" without the narrow meaning.
  const contradictions = (text: string) =>
    text
      .split(/(?<=[.;])\s/)
      .filter(
        (sentence) =>
          /\bproduct person\b/i.test(sentence) ||
          (/\b(product (choice|decision|direction)|new direction)\b/i.test(sentence) &&
            !/never a screen or wording choice/i.test(sentence)),
      );
  const source = (path: string) =>
    flat(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
  // prompts, rule texts and field or refusal descriptions core serves to agents outside the guides
  const PROMPTS = Object.fromEntries(
    [
      'prompt/state-prompts/release-batch.ts',
      'release-batch/prompt.ts',
      'development/needs-you-rule-recommended.ts',
      'steward/door-decide.ts',
      'questions/routes.ts',
      'agreements/forge-defaults.ts',
    ].map((path) => [path, source(path)]),
  );

  it('no guide or prompt sends a choice to a product person or says "direction" unqualified', async () => {
    const all: Record<string, string> = { ...TEXTS, DISPATCH, ...PROMPTS };
    for (const { slug } of listGuides()) {
      try {
        const guide = await getGuide(slug);
        if (!guide) throw new Error(`no guide ${slug}`);
        all[slug] = flat(servedGuideBody(guide));
      } catch (error) {
        // only the guide whose body the process entry provides is unservable here
        if (!String(error).includes('was not provided')) throw error;
      }
    }
    for (const [name, text] of Object.entries(all)) expect(contradictions(text), name).toEqual([]);
  });

  it('goes red on a guide that sends a reversible choice to a person or says a new direction', () => {
    expect(contradictions("A product choice goes to the project's product person.")).toHaveLength(
      1,
    );
    expect(contradictions('Ask only for a credential or a new direction.')).toHaveLength(1);
    expect(contradictions('Ask only for product direction.')).toHaveLength(1);
    expect(
      contradictions(
        'He is asked only for money, a product decision a named decider owns, or a grant.',
      ),
    ).toHaveLength(1);
    expect(
      contradictions('a new direction (never a screen or wording choice) goes to the owner.'),
    ).toEqual([]);
  });

  it('goes red on a line that asks a person a, b or c over a column layout', () => {
    expect(
      asksAReversibleChoice('Ask the person to pick a, b or c for the default column layout.'),
    ).toHaveLength(1);
    expect(asksAReversibleChoice('Never ask a person a, b or c for the column layout.')).toEqual(
      [],
    );
  });
});

// ISS-2007 (FB-1215): teaching, never a refusal; each sentence pinned by name.
describe('the master reads the case and newest decision before raising an owner-need (ISS-2007)', () => {
  it('teaches reading first and not re-raising a need recorded as not the owner', () => {
    for (const rule of [
      'Before you raise it, read the open case on that question and the newest decision on its issue.',
      "A need already recorded as not the owner's (by a room agent or by your own case promise) is not raised again until the question changes.",
    ]) {
      expect(MASTER, rule).toContain(rule);
    }
  });
});

describe('ISS-2288 c46 (ISS-2236): the master is taught when to settle without a post and when to post', () => {
  it('teaches the settle door for a message already answered in its thread, the post for one still owed words, and the promise door', () => {
    for (const taught of [
      'Settle what was already answered, without a post:',
      '`POST projects/<projectId>/support/master-settles { rid, thread, messages, answer, reason }`',
      'naming that answering message and why; nothing goes to the room',
      'where a person can reopen it',
      'Post instead when the message still needs words from you: nobody answered it',
      '`POST projects/<projectId>/support/master-promises/<id> { to?, reason }`',
    ]) {
      expect(MASTER, taught).toContain(flat(taught));
    }
  });
});

describe("the master's release page says the cut carries the release run (ISS-2279 c17)", () => {
  it('in the release door card’s own line, once', () => {
    const line = RELEASE_REST_CARDS['POST /api/projects/:projectId/release-batches'].practice.find(
      (p) => p.includes('send no release run of your own'),
    );
    expect(line).toBeDefined();
    const page = flat(seededTeaching().get('guide-forge-master-releases')?.body ?? '');
    expect(page.split(line as string)).toHaveLength(2);
  });
});

// ISS-2345 (FB-1731): orvio's master passes filed one leftover-worktree debt eleven times; the master
// guide rendered the debts card, which taught only naming a duplicate on the issue for the Audit
describe('the master guide teaches carrying a repeat onto the open debt (ISS-2345)', () => {
  it('renders the evidence door with the sighting added to the open debt and the repeat carried by the warning’s call', () => {
    for (const taught of [
      'what an open debt already holds goes onto it as evidence (`debts/<open>/evidence`), never filed again',
      'add what you saw now as evidence on the open debt instead of filing it again',
      'make the call the warning gives, `{ repeat: <new id> }` on the open debt',
    ]) {
      expect(MASTER, taught).toContain(flat(taught));
    }
    expect(MASTER).not.toContain('named on the issue for the Audit to clear together');
  });
});
