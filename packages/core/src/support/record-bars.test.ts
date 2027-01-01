// @direct-test-of packages/core/src/support/record-bars.ts
// @direct-test-of packages/core/src/support/owner-ideas.ts
// ISS-1541 (REQ-117 BC-5, BC-6): the long-quote bar and the working-day bar, each planted and seen red.
import { describe, expect, it } from 'vitest';
import { ideaFindings, ideaOwedNote, workingDayCutoff } from './owner-ideas.js';
import { hasLongQuote, LONG_QUOTE_WORDS, quoteFinding } from './record-bars.js';

const sentence = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

describe('a long quoted utterance', () => {
  it('goes red at one word over the bar, in any quote mark, and a blockquote', () => {
    const over = sentence(LONG_QUOTE_WORDS + 1);
    expect(hasLongQuote(`The owner said "${over}" and that is the rule`)).toBe(true);
    expect(hasLongQuote(`He wrote “${over}”`)).toBe(true);
    expect(hasLongQuote(`He wrote «${over}»`)).toBe(true);
    expect(hasLongQuote(`Context\n> ${over}\n— Lan, 2026-12-31`)).toBe(true);
  });

  it('holds at the bar, for a short named quote, and for code', () => {
    expect(hasLongQuote(`Said "${sentence(LONG_QUOTE_WORDS)}"`)).toBe(false);
    expect(hasLongQuote('The term "stale checkout" names a worktree behind its base')).toBe(false);
    expect(hasLongQuote(`\`\`\`\n"${sentence(40)}"\n\`\`\``)).toBe(false);
    expect(hasLongQuote(`A rule stated in the writer's own words: ${sentence(60)}`)).toBe(false);
  });

  it('the finding names the rule and the records, never the quote', () => {
    expect(quoteFinding([])).toBeNull();
    const f = quoteFinding([
      { ref: 'REQ-9 BC-2', writer: 'author u1' },
      { ref: 'knowledge some-rule', writer: 'agent' },
    ]);
    expect(f?.rule).toBe('quoted_utterance');
    expect(f?.detail).toContain('REQ-9 BC-2 (author u1)');
    expect(f?.detail).toContain('knowledge some-rule (agent)');
    expect(f?.detail).toContain('owed a rewrite');
  });
});

describe('one working day', () => {
  it('steps back one day on a weekday', () => {
    expect(workingDayCutoff(new Date('2026-12-03T12:00:00Z')).toISOString()).toBe(
      '2026-12-02T12:00:00.000Z',
    );
  });

  it('a Monday run reaches back to Friday, the weekend not counting', () => {
    expect(workingDayCutoff(new Date('2026-12-07T12:00:00Z')).toISOString()).toBe(
      '2026-12-04T12:00:00.000Z',
    );
  });

  it('the finding is one per room and counts threads; the note states facts', () => {
    const at = new Date();
    const mk = (rid: string, thread: string) => ({
      projectId: 'p',
      roomId: rid,
      rid,
      conversationId: null,
      thread,
      messageId: null,
      at,
    });
    const f = ideaFindings([mk('a', 't1'), mk('a', 't1'), mk('a', 't2'), mk('b', 't3')]);
    expect(f.map((x) => [x.room, x.rule])).toEqual([
      ['a', 'owner_idea_unlinked'],
      ['b', 'owner_idea_unlinked'],
    ]);
    expect(f[0]?.detail).toContain('3 owner message(s) in 2 thread(s)');
    expect(ideaOwedNote('m1')).toContain('m1');
    expect(ideaOwedNote(null)).toContain('It blocks nothing');
  });
});

describe('a blockquote counts only where it quotes a person', () => {
  const forty = sentence(40);
  it('lets an issue opening with a 40-word blockquote of its own words through', () => {
    expect(hasLongQuote(`> ${forty}\n\n## Outcome\nThe room answers.`)).toBe(false);
    expect(hasLongQuote(`Context\n> ${forty}\n> and more of the same\n`)).toBe(false);
  });

  it('still names a 40-word quote of a named person, however it is attributed', () => {
    expect(hasLongQuote(`> ${forty}\n— Lan (owner), 2026-12-31`)).toBe(true);
    expect(hasLongQuote(`> Lan (owner, 12-31): ${forty}`)).toBe(true);
    expect(hasLongQuote(`The owner wrote:\n> ${forty}`)).toBe(true);
  });

  it('reads a colon near the start of an opening line as the writer, not a speaker', () => {
    expect(hasLongQuote(`> A room hears nothing when a turn fails: ${forty}`)).toBe(false);
    expect(hasLongQuote(`> Problem: ${forty}`)).toBe(false);
    expect(hasLongQuote(`> Root cause: ${forty}`)).toBe(false);
    expect(hasLongQuote(`> A room hears: ${forty}`)).toBe(false);
    expect(hasLongQuote(`> Vấn đề: ${forty}`)).toBe(false); // i18n-allow: a Vietnamese line under test
    expect(hasLongQuote(`Context:\n> ${forty}`)).toBe(false);
  });

  it('names a person across a blank line and in a Vietnamese name line', () => {
    expect(hasLongQuote(`The owner wrote:\n\n> ${forty}`)).toBe(true);
    expect(hasLongQuote(`> ${forty}\n\n— Lan (owner), 2026-12-31`)).toBe(true);
    expect(hasLongQuote(`Anh Lan viết:\n> ${forty}`)).toBe(true); // i18n-allow: a Vietnamese line under test
    expect(hasLongQuote(`Chị Tuyền nhắn lúc 10:30:\n\n> ${forty}`)).toBe(true); // i18n-allow: a Vietnamese line under test
    expect(hasLongQuote(`chị Tuyền:\n> ${forty}`)).toBe(true); // i18n-allow: a Vietnamese line under test
    expect(hasLongQuote(`> chị Tuyền (chủ shop): ${forty}`)).toBe(true); // i18n-allow: a Vietnamese line under test
    expect(hasLongQuote(`> Owner chuongld, 2026-12-23: ${forty}`)).toBe(true);
  });
});
