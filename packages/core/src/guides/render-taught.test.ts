// @direct-test-of packages/core/src/support/render-cards.ts
// @direct-test-of packages/core/src/support/look-cards.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1526 (owner 2026-12-03): the room agent is taught when a picture beats text, and by what act.
// Each sentence is pinned: a card that loses one goes red here.

import { beforeAll, describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { RENDER_ACT_CARDS } from '../support/render-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

describe('the room agent is taught to show a process, numbers or a marked drawing as a picture', () => {
  let prose = '';
  beforeAll(() => {
    const guide = guideAsRead('room-agent');
    prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
  });

  it("serves support.render's card beneath the guide", () => {
    expect(prose).toContain('### `support.render`');
  });

  it('says when a picture is drawn and when text is enough', () => {
    expect(prose).toContain(
      'a reply walks a flow (steps in order, work passed on), lays out a choice with your recommendation, explains how logic or a workflow runs, numbers or a trend, or a sketch that marks up a screen',
    );
    expect(prose).toContain(
      'a flow of any length is drawn, a choice laid out is its options in rows, and only one fact stays text',
    );
  });

  it('names the act, the three forms, the reply that posts it, and the refusal to correct', () => {
    expect(prose).toContain(
      'draw it with support.render { thread, form: diagram | chart | drawing, spec } and post support.reply { thread, text, shots: [picture] }',
    );
    expect(prose).toContain(
      'a diagram is mermaid text (flowchart TD), a chart Chart.js config JSON',
    );
    expect(prose).toContain(
      'is refused SUPPORT_RENDER_SPEC_BAD with its words: correct it and render again',
    );
    expect(prose).toContain('never a path on the box');
  });

  it('keeps a screen as the product shows it a look, never a redraw', () => {
    expect(prose).toContain(
      'A screen as the product shows it is looked at (support.look) and marked, never redrawn',
    );
  });

  it('has a marked look that answers shown: false looked at again before its picture is posted', () => {
    expect(prose).toContain(
      'marked.shown: false means the overlay may be missing: look again before you post its picture.',
    );
  });

  it('holds each practice line within the card cap', () => {
    for (const line of RENDER_ACT_CARDS.render.practice)
      expect(line.length).toBeLessThanOrEqual(300);
  });
});
