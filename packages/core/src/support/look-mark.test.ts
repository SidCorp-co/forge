// @direct-test-of packages/core/src/support/look-mark.ts
// ISS-1522 (owner 2026-12-02): the marked picture a room agent posts. The script is the real one, run
// against a stand-in page (`tests/helpers/mark-dom.ts`); each rule is planted and goes red without it.

import { describe, expect, it } from 'vitest';
import { makePage } from '../../tests/helpers/mark-dom.js';
import { markNamesSpot, markResultOf, markScript, unmarkScript } from './look-mark.js';

const SAVE = { left: 100, top: 200, width: 80, height: 30 };
const page = () =>
  makePage([
    { selector: '#save', rect: SAVE },
    {
      selector: 'input[type=password]',
      rect: { left: 0, top: 0, width: 5, height: 5 },
      secret: true,
    },
    { selector: '.customer-email', rect: { left: 0, top: 50, width: 90, height: 12 } },
  ]);

describe('a look’s mark is drawn in the page and hides what a picture may not show', () => {
  it('draws a box around the element a selector names, with its label, and answers that it marked', () => {
    const p = page();
    const said = markResultOf(p.run(markScript({ selector: '#save', label: 'Create' })));
    expect(said).toEqual({ marked: true, blurred: 1 });
    const drawn = p.overlay() ?? '';
    expect(drawn).toContain('Create');
    // 3px red edge, 3px beyond the element's own rectangle
    expect(drawn).toContain('left:97px;top:197px;width:86px;height:36px;border:3px solid #e11d48');
  });

  it('marks a rectangle by coordinates, an arrow beside it, a highlight as a fill', () => {
    const arrow = page();
    arrow.run(markScript({ at: { x: 300, y: 120, width: 40, height: 20 }, kind: 'arrow' }));
    expect(arrow.overlay()).toContain('→');
    const light = page();
    light.run(markScript({ selector: '#save', kind: 'highlight' }));
    expect(light.overlay()).toContain('background:rgba(250,204,21,0.45)');
    expect(light.overlay()).not.toContain('3px solid');
  });

  it('hides a password field whether or not the agent named it, and every element it names in blur', () => {
    const p = page();
    p.run(markScript({ selector: '#save', blur: ['.customer-email'] }));
    expect(p.blurred().sort()).toEqual(['.customer-email', 'input[type=password]']);
  });

  it('answers that nothing was marked for a spot the screen does not hold, and for a selector that is no selector', () => {
    for (const selector of ['#nowhere', 'div[']) {
      const said = markResultOf(page().run(markScript({ selector })));
      expect(said, selector).toMatchObject({
        marked: false,
        why: `no element matches ${selector}`,
      });
    }
  });

  it('carries the agent’s words as data: a selector that tries to close its string runs nothing', () => {
    const planted = '"); globalThis.__forgePwned = 1; ("';
    const p = page();
    p.run(markScript({ selector: planted, label: planted }));
    expect((globalThis as Record<string, unknown>).__forgePwned).toBeUndefined();
  });

  it('takes the overlay and the blur away, leaving the page as it was', () => {
    const p = page();
    p.run(markScript({ selector: '#save', blur: ['.customer-email'] }));
    p.run(unmarkScript());
    expect(p.overlay()).toBeNull();
    expect(p.blurred()).toEqual([]);
  });

  it('reads the script’s answer from its stdout, and nothing from silence or noise', () => {
    expect(markResultOf('{"marked":true,"blurred":2}\n')).toEqual({ marked: true, blurred: 2 });
    expect(markResultOf('"{\\"marked\\":false,\\"blurred\\":0,\\"why\\":\\"x\\"}"')).toEqual({
      marked: false,
      blurred: 0,
      why: 'x',
    });
    expect(markResultOf('')).toBeNull();
    expect(markResultOf('undefined')).toBeNull();
  });

  it('knows a mark that names no spot', () => {
    expect(markNamesSpot({ blur: ['.x'] })).toBe(false);
    expect(markNamesSpot({ selector: '#a' })).toBe(true);
    expect(markNamesSpot({ at: { x: 1, y: 1, width: 1, height: 1 } })).toBe(true);
  });
});
