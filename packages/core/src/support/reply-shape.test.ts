// @direct-test-of packages/core/src/support/reply-shape.ts
// ISS-2045 criteria 2, 3 and 5 (REQ-112): the shape of a room post, planted red for each rule and green on
// the replay set through the guide `room-reply`; the measure is printed so the median is read, not claimed.

import { describe, expect, it } from 'vitest';
import { FORGE_MASTER_GUIDE } from '../guides/master-guide.js';
import { getGuide } from '../guides/registry.js';
import { ROOM_REPLY_GUIDE } from '../guides/room-reply-guide.js';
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

  it('the guide teaches the numbers the reading counts', () => {
    expect(ROOM_REPLY_GUIDE.body).toContain('At most 5 lines');
    expect(ROOM_REPLY_GUIDE.body).toContain('I recommend 1');
  });
});

describe('every writer to a room is sent to the guide (ISS-2045 criterion 1)', () => {
  it('serves the guide, and the room brief, the operations brief and the master guide each name it', () => {
    expect(getGuide('room-reply')?.body).toBe(ROOM_REPLY_GUIDE.body);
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
