// @direct-test-of packages/core/src/support/reply-shape.ts
// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql

import { describe, expect, it } from 'vitest';
import { FORGE_MASTER_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { getGuide } from '../guides/registry.js';
import { guideRoutes } from '../guides/routes.js';
import { operationsBrief } from './ops-prompt.js';
import { supportBrief } from './prompt.js';
import { PLANTED, REPLAYED } from './reply-shape.fixture.js';
import { formatMeasure, measureReplay, replyShapeIn } from './reply-shape.js';
import { SIGNATURES } from './tool-signatures.js';

describe('a room post keeps the shape the guide room-reply teaches (REQ-112)', () => {
  it.each(Object.entries(PLANTED))('names %s', (_, { text, rule }) => {
    expect(replyShapeIn(text).join(' | ')).toMatch(rule);
  });

  it('an operations room reads its own, lower bar', () => {
    expect(replyShapeIn('a\nb\nc\nd', 3).join()).toMatch(/runs 4 lines, the bar is 3/);
  });

  it('the guide teaches the numbers the reading counts', async () => {
    const body = (await getGuide('room-reply'))?.body;
    expect(body).toContain('At most 5 lines');
    expect(body).toContain('I recommend 1');
  });
});

describe('every writer to a room is sent to the guide (ISS-2045 criterion 1)', () => {
  it('serves the guide, and the room brief, the operations brief and the master guide each name it', async () => {
    expect((await getGuide('room-reply'))?.body).toContain(
      '## Room reply: short, visual, once per matter',
    );
    const support = supportBrief({ projectName: 'P', product: null, tools: [] });
    const operations = operationsBrief({
      role: { name: 'ops', persona: 'You are ops.', grants: ['read'] } as unknown as Parameters<
        typeof operationsBrief
      >[0]['role'],
      scope: 'org',
      reach: [],
    });
    for (const text of [support, operations]) expect(text).toContain('the guide room-reply');
    expect(FORGE_MASTER_GUIDE.body).toContain('guides/room-reply.md');
  });
});

const CHORE_STAYS: Record<string, RegExp> = {
  'never tells the asker to open another session': /never tell the asker to open another session/,
  'never sends them to the owner': /never to ask the owner/,
  'shows it is checking': /shows you are checking/,
  'escalates internally':
    /to the project's master in a case \(a master: to the coordinator, roto\)/,
  'answers in the thread once it has the data': /answer in that thread once the data is in/,
};

/** ISS-2040: the agent said it had no path to a fact already on an issue note and in another thread (AdminHub, 2026-12-23). */
const RECORDED_FIRST: Record<string, RegExp> = {
  "searches the project's issues and their notes":
    /issues and their latest notes \(`support\.issues`\)/,
  "searches the room's other threads":
    /this room's other threads \(`support\.search` with `in: 'rooms'`\)/,
  'answers from what is recorded and cites it':
    /already recorded is your answer: give it and cite it/,
  "cites by a person's names, no issue keys in a users' room":
    /by the names a person uses, no issue keys in a users' room/,
  'never defers what is already found': /never "I can check later" about something already found/,
};

describe('a room agent answers from what is already recorded (ISS-2040)', () => {
  it.each(Object.entries(RECORDED_FIRST))('the served guide %s', async (rule, said) => {
    const res = await guideRoutes.request('/guides/room-reply.md');
    expect(res.status).toBe(200);
    expect(await res.text(), `room-reply, search before you answer: ${rule}`).toMatch(said);
  });

  it('names acts the room agent holds', () => {
    const acts = SIGNATURES.map((line) => line.split(' ')[0]);
    expect(acts).toEqual(expect.arrayContaining(['issues', 'search']));
  });
});

/** ISS-2040, owner 2026-12-23: "answer by the person's role; do not answer technically to a product role". */
const BY_ROLE: Record<string, RegExp> = {
  "reads the asker's role where the turn hands it":
    /by the asker's role \(`from\.roles` on their message\)/,
  'keeps the technical detail for an engineer':
    /`technical` or `maintenance` alone may get the technical detail/,
  'reads an unknown role as product':
    /`product`, `user`, the product decider, the owner or `unknown`, reads product terms only/,
  'says is it live, what they see, when': /is it live, what they see, when;/,
  'leaves out codes and internal states':
    /no commit, run id, file name, issue key or internal state/,
  'puts the detail on the issue': /detail goes in a comment on the issue, never the room/,
};

describe('a room agent answers by the role of who asks (ISS-2040)', () => {
  it.each(Object.entries(BY_ROLE))('the served guide %s', async (rule, said) => {
    const res = await guideRoutes.request('/guides/room-reply.md');
    expect(res.status).toBe(200);
    expect(await res.text(), `room-reply, answer by the asker's role: ${rule}`).toMatch(said);
  });
});

describe('a room agent that cannot answer keeps the chore (ISS-2040)', () => {
  it.each(Object.entries(CHORE_STAYS))('the served guide %s', async (rule, said) => {
    const res = await guideRoutes.request('/guides/room-reply.md');
    expect(res.status).toBe(200);
    expect(await res.text(), `room-reply, the chore stays with us: ${rule}`).toMatch(said);
  });

  it('the brief gives no other way out: hand it on, never "cannot", never send them to look', () => {
    expect(supportBrief({ projectName: 'P', product: null, tools: [] })).toContain(
      'hand it on in a case (support.case_say) and never answer "cannot" or send the person to look it up',
    );
  });
});

describe('the replay set through the guide', () => {
  const measure = measureReplay(REPLAYED);
  process.stdout.write(`${formatMeasure(measure)}\n`);

  it('is twenty replies with a median under 5 lines and none over', () => {
    expect(measure.replies).toBe(20);
    expect(measure.medianLines).toBeLessThan(5);
    expect(measure.overLimit).toBe(0);
  });

  it('puts every question in the block shape and breaks no rule', () => {
    expect(measure.questions).toBeGreaterThan(0);
    expect(measure.questionsInShape).toBe(measure.questions);
    expect(measure.broken).toEqual([]);
  });

  it('carries a marked screenshot per screen answer and a diagram or table per flow or choice', () => {
    expect(measure.screens.marked).toBe(measure.screens.total);
    expect(measure.flowsAndChoices.pictured).toBe(measure.flowsAndChoices.total);
  });

  it('goes red on the planted set: every planted reply is found', () => {
    const planted = measureReplay(
      Object.entries(PLANTED).map(([id, p]) => ({ id, text: p.text, about: 'plain', images: [] })),
    );
    expect(planted.broken).toHaveLength(Object.keys(PLANTED).length);
    expect(planted.questionsInShape).toBeLessThan(planted.questions);
  });

  it('counts a screen answer with no marked screenshot as uncovered', () => {
    const bare = measureReplay([
      { id: 's', text: 'It is top right.', about: 'screen', images: [] },
    ]);
    expect(bare.screens).toEqual({ total: 1, marked: 0 });
  });
});
