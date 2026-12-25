// @direct-test-of scripts/deploy-gap-probe.mjs
//
// ISS-2140: a deploy that stops the only container before its replacement is healthy is read as an
// outage by name; a deploy that serves throughout reads clean.
import { describe, expect, it } from 'vitest';
import { gapMessage, gapOf } from './deploy-gap-probe.mjs';

describe('the deploy gap is read from the health samples', () => {
  it('names the 503 run of a stop-then-start deploy', () => {
    const gap = gapOf([200, 200, 503, 503, 0, 502, 200, 503, 200]);
    expect(gap).toEqual({ samples: 9, failed: 5, longest: 4, firstFailAt: 2 });
    expect(gapMessage(gap, 'https://x/api/health')).toMatch(/^DEPLOY_GAP: .*longest run 4 s/);
  });
  it('reads a deploy that served throughout as clean', () => {
    expect(gapMessage(gapOf([200, 200, 200]), 'u')).toBeNull();
  });
  it('reads no samples as clean, never as an outage', () => {
    expect(gapOf([])).toEqual({ samples: 0, failed: 0, longest: 0, firstFailAt: null });
  });
});
