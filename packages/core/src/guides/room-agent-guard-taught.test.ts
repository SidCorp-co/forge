// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/messaging/internal-codes.ts
import { describe, expect, it } from 'vitest';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { internalCodesIn } from '../messaging/internal-codes.js';
import { REPLY_CARD } from '../support/reply-card.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1602 c4 (judge, served build 335336b8a0): the guide said the guards do not read an
// environment variable name or a file path, and the guards read both, so the agent was steered
// into a refusal. The guide now names what is refused by pattern once, and only an MR or PR
// number is left to the agent's own judgement.
describe('the room-agent guide says which things the reply guards refuse by pattern', () => {
  const served = guideWithCards(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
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

  // ISS-1602 c4 (943 judge): support.reply's card said an MR number is refused SUPPORT_INTERNAL_CODE
  // while the guide said no guard reads one.
  it('has the reply card refuse by pattern only what the guard refuses, no MR number', () => {
    const watch = (REPLY_CARD.situations
      .map((s) => s.watch ?? '')
      .find((w) => w.includes('SUPPORT_INTERNAL_CODE')) ?? '') as string;
    expect(watch, 'the card line naming SUPPORT_INTERNAL_CODE').not.toBe('');
    expect(watch, 'card says an MR number is refused, but no guard reads one').not.toMatch(
      /\b(MR|PR)\b/,
    );
    expect(internalCodesIn('merged in MR 123', ['ISS'])).toEqual([]);
    for (const [word, sample] of [
      ['issue key', 'ISS-12'],
      ['variable name', 'SOME_VAR_NAME'],
      ['sha', 'a1b2c3d4e5f6'],
      ['credential word', 'password'],
    ] as const) {
      expect(watch, word).toContain(word);
      expect(internalCodesIn(`x ${sample} y`, ['ISS']).length, sample).toBeGreaterThan(0);
    }
  });

  it('leaves to the agent only what no guard reads: an MR or PR number', () => {
    expect(refusedByPattern).toMatch(/MR or PR number/);
    expect(internalCodesIn('merged in MR 123 and PR #45', ['ISS'])).toEqual([]);
  });
});
