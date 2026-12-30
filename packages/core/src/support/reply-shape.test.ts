// @direct-test-of packages/core/src/support/reply-shape.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0921_the_room_reply_guide_keeps_one_numbered_question_per_thread.sql

import { describe, expect, it } from 'vitest';
import { FORGE_MASTER_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { getGuide } from '../guides/registry.js';
import { guideRoutes } from '../guides/routes.js';
import { NUDGE } from '../masters/pass-order.js';
import { operationsBrief } from './ops-prompt.js';
import { supportBrief } from './prompt.js';
import { PLANTED, REPLAYED } from './reply-shape.fixture.js';
import { formatMeasure, measureReplay, replyShapeIn } from './reply-shape.js';
import { SIGNATURES } from './tool-signatures.js';

describe('a room post keeps the shape the guide room-reply teaches (REQ-112)', () => {
  it.each(Object.entries(PLANTED))('names %s', (_, { text, rule }) => {
    expect(replyShapeIn(text).join(' | ')).toMatch(rule);
  });

  it('a statement holding or/either is no choice, a question offering options is (ISS-2045 c1)', () => {
    expect(replyShapeIn('It can go either way; the export is live or the fix is queued.')).toEqual(
      [],
    );
    expect(replyShapeIn('Xong hoặc gần xong rồi, bản mới đã chạy.')).toEqual([]); // i18n-allow: a Vietnamese statement holding hoặc
    expect(replyShapeIn('Archive them or keep them? I recommend keep.').join()).toMatch(
      /choice inside a paragraph/,
    );
  });

  it('a question with no question mark is an ask (ISS-2045 c1-c3, the judged 02:38Z and 04:28Z cases)', () => {
    expect(
      replyShapeIn(
        /* i18n-allow: a Vietnamese ask without a question mark */ 'Anh chọn một trong hai: duyệt hay giữ lại.',
      ).join(),
    ).toMatch(/choice inside a paragraph/);
    expect(replyShapeIn('Anh duyệt bản này giúp em.').join()).toMatch(/option block/); // i18n-allow: a one-sentence ask, no block
    expect(replyShapeIn('Do you want me to ship it now').join()).toMatch(/option block/);
    expect(replyShapeIn('Which build should we ship').join()).toMatch(/option block/);
    expect(replyShapeIn('Xong hoặc gần xong rồi, bản mới đã chạy.')).toEqual([]); // i18n-allow: a statement holding hoặc stays clean
    expect(replyShapeIn('The report which you asked for is ready, either build works.')).toEqual(
      [],
    );
  });

  it('a numbered status is no option block (ISS-2045 c2)', () => {
    expect(
      replyShapeIn(
        'Landed:\n1. ISS-1 merged, a very long line that runs over fourteen words for sure because status lines may be long\n2. ISS-2 merged',
      ),
    ).toEqual([]);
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
  it('the master pass names the guide and the draft door, and the guide keeps what 0778 added beside them', async () => {
    expect(NUDGE).toContain('guides/room-reply.md');
    expect(NUDGE).toContain('master-draft-checks');
    expect(NUDGE).toContain('"thread":"<thread you post into>"');
    const body = (await getGuide('room-reply'))?.body ?? '';
    expect(body).toContain('master-draft-checks');
    expect(body).toContain('standing');
    expect(body).not.toContain("keeps what it finds on the room's record");
  });
});

describe('the guide keeps one numbered question per thread at a time (ISS-2287 c51, FB-1801)', () => {
  it('teaches, beside its question block, to fold a second ask into lettered options or wait', async () => {
    const body = (await getGuide('room-reply'))?.body ?? '';
    const block = body.slice(
      body.indexOf('### A question to a person'),
      body.indexOf('### A list'),
    );
    expect(block).toContain('a bare "1" lands on both');
    expect(block).toContain('`Reply 1a 2b`, or wait for the first answer');
    expect(block).toContain('ROOM_REPLY_SECOND_OPEN_ASK');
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

import { ASK_BLOCK, askShapeIn, postShapeNote, shapeDays } from './reply-shape.js';

describe('a question put as an ask turn is the one block (ISS-2045 criterion 2)', () => {
  it('green: the guide block itself passes', () => {
    expect(askShapeIn(ASK_BLOCK)).toEqual([]);
  });

  it('red: a question with no options is named ROOM_ASK_OPTIONS', () => {
    expect(askShapeIn('Which size, M or L?').map((f) => f.rule)).toContain('ROOM_ASK_OPTIONS');
  });

  it('red: background above the question, no recommendation and a long option each name their own rule', () => {
    const text = [
      'Background: the customer wrote three times.',
      'Context: they sit in the north.',
      'Which do you pick?',
      '1) Ship now - costs the courier fee that we would then have to refund to the customer later on',
      '2) Hold - waits a day',
    ].join('\n');
    const rules = askShapeIn(text).map((f) => f.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        'ROOM_REPLY_BACKGROUND_FIRST',
        'ROOM_REPLY_NO_RECOMMENDATION',
        'ROOM_REPLY_OPTION_LONG',
      ]),
    );
  });
});

describe('a post off the shape is told, never held (ISS-2045 criteria 1, 3)', () => {
  it('names each rule in the note a post comes back with', () => {
    expect(postShapeNote('1\n2\n3\n4\n5\n6\n7')).toMatch(/ROOM_REPLY_LENGTH.*master-draft-checks/s);
  });

  it('says nothing about a post that keeps the shape', () => {
    expect(postShapeNote('Done: it is live.\nNothing else is open.')).toBeUndefined();
  });

  it('counts the share of posts that met the shape per day, and the rules broken', () => {
    const at = (d: string) => new Date(`${d}T10:00:00Z`);
    const days = shapeDays([
      { at: at('2026-12-22'), text: '1\n2\n3\n4\n5\n6\n7' },
      { at: at('2026-12-22'), text: 'ok' },
      { at: at('2026-12-23'), text: 'ok' },
      { at: at('2026-12-23'), text: 'fine' },
    ]);
    const none = { owed: 0, carried: 0 };
    expect(days).toEqual([
      {
        day: '2026-12-22',
        posts: 2,
        met: 1,
        share: 0.5,
        broke: { ROOM_REPLY_LENGTH: 1 },
        pictures: none,
      },
      { day: '2026-12-23', posts: 2, met: 2, share: 1, broke: {}, pictures: none },
    ]);
  });

  it('counts the posts that owed a picture and those that carried one (ISS-2318 c4)', () => {
    const at = new Date('2026-12-29T10:00:00Z');
    const screen = 'The refund button sits top right of the order.\nOpen the order to see it.';
    const [day] = shapeDays([
      { at, text: screen, pictured: 1 },
      { at, text: screen },
      { at, text: 'Once paid, the order is packed; after that it ships.', pictured: 0 },
      { at, text: 'Done: it is live.', pictured: 2 },
    ]);
    expect(day?.pictures).toEqual({ owed: 3, carried: 1 });
  });
});
