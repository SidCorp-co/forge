// @direct-test-of packages/core/src/guides/screen-report-rule.ts
// REQ-135 BC-4: the master skill, the room agent's brief and the guides that teach reporting say one
// rule in the same words, and no served guide tells an agent to describe a layout in prose.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { roomConductLines } from '../support/room-conduct.js';
import type { GuideSlug } from './guide-ref.js';
import { getGuide, listGuides } from './registry.js';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { MARK_A_BOX_SHOT, SCREEN_REPORT_RULE } from './screen-report-rule.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (text: string) => text.split(/\s+/).join(' ');
const served = (slug: GuideSlug) => {
  const guide = guideAsRead(slug);
  if (!guide) throw new Error(`no guide ${slug}`);
  return flat(servedGuideBody(guide));
};
const SKILL_FILE = 'packages/runner/crates/runner-workspace/assets/forge-master-skill.md';
const SKILL = flat(readFileSync(new URL(`../../../../${SKILL_FILE}`, import.meta.url), 'utf8'));

/** A sentence that tells an agent to put a screen's layout into words or numbers. */
const DESCRIBES_LAYOUT =
  /\b(describe|explain|spell out|write out|list)\b[^.]*\b(the )?(layout|column widths?|breakpoints?)\b[^.]*\b(in (words|prose|text)|in px|with px|in pixels)\b/i;

describe('one rule for showing a screen matter, in the same words (REQ-135)', () => {
  it('is in the master skill, the room brief and each guide that teaches reporting', () => {
    const texts: Record<string, string> = {
      [SKILL_FILE]: SKILL,
      'room conduct lines (the room agent prompt)': flat(roomConductLines('https://x').join('\n')),
      'guide forge-master': served('forge-master'),
      'guide room-agent': served('room-agent'),
      'guide boxes': served('boxes'),
      'guide qa': served('qa'),
      'guide issue-flow': served('issue-flow'),
    };
    for (const [name, text] of Object.entries(texts))
      expect(text, `${name} does not say the rule`).toContain(SCREEN_REPORT_RULE);
  });

  it('carries each revision-2 clause: count, masking, Before then After, size, three lines', () => {
    for (const clause of [
      '1 to 3 screenshots taken at the width the problem appears at',
      'cropped to at most 1200 px wide around the spot',
      'unless it is seeded sample data',
      "never post a shot with a production person's data unmasked",
      'the page and the viewport by device class (phone, tablet or desktop)',
      'what is wrong or what changed and the one decision asked',
      'mask personal data (names, phones, emails, amounts tied to a person)',
      'Before then After, with the same viewport and crop',
      'each labelled',
      'at most three short lines',
    ])
      expect(SCREEN_REPORT_RULE, `rule lost "${clause}"`).toContain(clause);
  });

  it('teaches the box mask and the width cap where it teaches the mark', () => {
    expect(MARK_A_BOX_SHOT).toContain('--mask');
    expect(MARK_A_BOX_SHOT).toContain('1440 900');
    expect(MARK_A_BOX_SHOT).toContain('crop the PNG to at most 1200 px wide');
    expect(MARK_A_BOX_SHOT).not.toContain('never a wider one');
    expect(served('boxes')).toContain(MARK_A_BOX_SHOT);
    expect(flat(roomConductLines('https://x').join('\n'))).toContain('in its blur list');
  });

  it('no served guide tells an agent to describe a layout in prose or pixels', async () => {
    for (const { slug } of listGuides()) {
      const guide = await getGuide(slug);
      if (!guide) throw new Error(`no guide ${slug}`);
      let body: string;
      try {
        body = flat(servedGuideBody(guide));
      } catch (error) {
        // only the guide whose body the process entry provides is unservable here
        if (!String(error).includes('was not provided')) throw error;
        continue;
      }
      for (const sentence of body.split(/(?<=[.;])\s/))
        expect(DESCRIBES_LAYOUT.test(sentence), `guide ${slug}: "${sentence}"`).toBe(false);
    }
    expect(
      DESCRIBES_LAYOUT.test('Describe the layout in words and give the column widths in px.'),
    ).toBe(true);
  });
});
