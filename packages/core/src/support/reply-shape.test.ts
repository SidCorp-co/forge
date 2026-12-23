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

/** ISS-2040, each part of the rule by what a room agent would otherwise do (AdminHub reply NcLoGsyG, 2026-12-23). */
const CHORE_STAYS: Record<string, RegExp> = {
  'never tells the asker to open another session': /never tell the asker to open another session/,
  'never sends them to the owner': /never to ask the owner/,
  'shows it is checking': /shows you are checking/,
  'escalates internally':
    /to the project's master in a case \(a master: to the coordinator, roto\)/,
  'answers in the thread once it has the data': /answer in that thread once the data is in/,
};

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
