// @direct-test-of packages/core/src/support/room-incident-read.ts
import { describe, expect, it } from 'vitest';
import lines from './room-incident-read.fixture.json' with { type: 'json' };
import { firstAskOf, memberSignalOf, type RoomLine } from './room-incident-read.js';

describe('what a person’s message signals', () => {
  it.each(lines.given)('reads "%s" as an answer already given', (text) => {
    expect(memberSignalOf(text)).toBe('answer_already_given');
  });

  it.each(lines.complaint)('reads "%s" as a complaint', (text) => {
    expect(memberSignalOf(text)).toBe('complaint');
  });

  it.each(lines.nothing)('reads nothing in "%s"', (text) => {
    expect(memberSignalOf(text)).toBeNull();
  });

  it('reads a line written for someone else only where it speaks of the agent', () => {
    expect(memberSignalOf(lines.said.toALan, 'others')).toBeNull();
    expect(memberSignalOf(lines.said.toALanUpset, 'others')).toBeNull();
    expect(memberSignalOf(lines.said.toALanOfTheAgent, 'others')).toBe('complaint');
  });
});

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 9, min)).toISOString();
let n = 0;
const line = (
  who: 'member' | 'agent',
  min: number,
  text: string,
  over: Partial<RoomLine> = {},
) => ({
  who,
  messageId: `m${++n}`,
  thread: 't1',
  author: who,
  authorKey: who,
  text,
  at: at(min),
  ...over,
});
const ASK = lines.said.ask;
const AGAIN = lines.said.again;

describe('a question asked again', () => {
  it('names the first ask while nobody has answered, in this thread or another', () => {
    const first = line('agent', 0, ASK);
    const again = line('agent', 20, AGAIN, { thread: 't2' });
    expect(firstAskOf(again, [first, again])?.messageId).toBe(first.messageId);
  });

  it('is not counted once a person answered', () => {
    const first = line('agent', 0, ASK);
    const again = line('agent', 20, AGAIN);
    expect(firstAskOf(again, [first, line('member', 5, lines.said.answer), again])).toBeNull();
    const quoted = line('member', 5, lines.said.answerQuoting, {
      thread: 'x',
      replyTo: first.messageId,
    });
    expect(firstAskOf(again, [first, quoted, again])).toBeNull();
  });

  it('counts a complaint as no answer', () => {
    const first = line('agent', 0, ASK);
    const again = line('agent', 20, AGAIN);
    const complaint = line('member', 5, lines.said.complaint);
    expect(firstAskOf(again, [first, complaint, again])?.messageId).toBe(first.messageId);
  });

  it('tells questions apart by subject and by number, and lets an old one go', () => {
    const other = line('agent', 0, lines.said.otherAsk);
    expect(firstAskOf(line('agent', 9, AGAIN), [other])).toBeNull();
    const a = line('agent', 0, lines.said.order1201);
    expect(firstAskOf(line('agent', 9, lines.said.order1202), [a])).toBeNull();
    const old = line('agent', 0, ASK, { at: '2025-12-01T00:00:00.000Z' });
    expect(firstAskOf(line('agent', 9, AGAIN), [old])).toBeNull();
  });
});
