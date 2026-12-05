// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/messaging/internal-codes.ts
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { internalCodesIn } from '../messaging/internal-codes.js';
import { ROOM_AGENT_GUIDE } from './room-agent-guide.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1602 c4 (judge, served build 335336b8a0): the guide said the guards do not read an
// environment variable name or a file path, and the guards read both, so the agent was steered
// into a refusal. The guide now names what is refused by pattern once, and only an MR or PR
// number is left to the agent's own judgement.
describe('the room-agent guide says which things the reply guards refuse by pattern', () => {
  const served = servedGuideBody(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
  const sentence = served.slice(served.indexOf('A refused draft is rewritten once'));
  const refusedByPattern = sentence.slice(0, sentence.indexOf('A direct question'));

  it('never tells the agent a variable name, box path or localhost link passes the guards', () => {
    expect(refusedByPattern).not.toMatch(/guards do not read[^.]*(variable|path|localhost)/i);
  });

  it('names each pattern the guards really refuse, and each one is refused by the guard', () => {
    const planted: [string, string][] = [
      ['environment variable name', 'SUPPORT_INTERNAL_CODE'],
      ['box path', '/home/dev/notes.txt'],
      ['file://', 'file:///tmp/a.png'],
      ['localhost', 'http://localhost:3000/x'],
      ['commit sha', 'a1b2c3d4e5f6'],
    ];
    for (const [named, sample] of planted) {
      expect(refusedByPattern.toLowerCase(), named).toContain(named.toLowerCase());
      expect(internalCodesIn(`see ${sample} here`, []).length, sample).toBeGreaterThan(0);
    }
  });

  it('leaves to the agent only what no guard reads: an MR or PR number', () => {
    expect(refusedByPattern).toMatch(/MR or PR number/);
    expect(internalCodesIn('merged in MR 123 and PR #45', ['ISS'])).toEqual([]);
  });
});
