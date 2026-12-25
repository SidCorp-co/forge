// ISS-2304: forge's 142 steward asks made 41 KB of its owed line; the line names the first ones and
// counts the rest at the standings door.
import { describe, expect, it } from 'vitest';
import { stewardAsksLine } from './owed-steward-asks.js';
import type { StewardAsk } from './ports.js';

const asks: StewardAsk[] = Array.from({ length: 30 }, (_, n) => ({
  actId: `a${n}`,
  ask: `ISS-${n}: move it on`,
  subject: { kind: 'issue', key: `ISS-${n}` },
  answeredOn: [{ kind: 'issue', key: `ISS-${n}` }],
}));

describe('stewardAsksLine: a long list of asks', () => {
  it('lists the first asks and counts the rest at the standings door', () => {
    const line = stewardAsksLine(asks);
    expect(line).toContain('act on 30 items');
    expect(line).toContain('ISS-11: move it on');
    expect(line).not.toContain('ISS-12: move it on');
    expect(line).toContain('and 18 more, each item');
  });

  it('lists every ask where there are no more than it names', () => {
    const line = stewardAsksLine(asks.slice(0, 12));
    expect(line).toContain('ISS-11: move it on');
    expect(line).not.toContain('more, each item');
  });
});
