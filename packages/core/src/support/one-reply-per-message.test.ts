// @direct-test-of packages/core/src/support/room-voice.ts
// @direct-test-of packages/core/src/support/case-cards.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// ISS-1523 (owner 2026-12-02, Forge-Communicate, AdminHub): each message got two replies, the room
// turn's and a second one carrying a master's facts in the master's words, and the master handed the
// owner a path on its box. The room agent is taught, where a master's answer lands on a message it
// already answered, to say only what changed or stay silent; a master is taught its answer is facts
// for the agent. Each sentence is held here; the audit names a second answer, never refuses it.

import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE } from '../guides/dispatch-guide.js';
import { ROOM_AGENT_GUIDE } from '../guides/room-agent-guide.js';
import { actCard } from './act-cards.js';
import { masterToldNote } from './master-tell.js';
import { type AuditedReply, codeFindings } from './reply-audit/judge.js';
import { ALREADY_ANSWERED, OPENABLE_IN_CHAT } from './room-voice.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');

describe('a message already answered stays answered when a master’s facts land (ISS-1523)', () => {
  it('the turn note of a master’s facts carries the one sentence, and the openable-in-chat rule', () => {
    for (const note of [masterToldNote('facts')]) {
      expect(note).toContain(ALREADY_ANSWERED);
      expect(note).toContain(OPENABLE_IN_CHAT);
    }
    expect(ALREADY_ANSWERED).toContain('facts for you, never a second answer');
    expect(ALREADY_ANSWERED).toContain('never your earlier reply again or a contradiction of it');
    expect(OPENABLE_IN_CHAT).toContain('never a file path or a link to a file on a box');
  });

  it('the room agent guide says what is handed is facts, never a second answer, and never a path on a box', () => {
    const g = flat(ROOM_AGENT_GUIDE.body);
    expect(g).toContain(
      'is facts for you, never words for the room and never a second answer to a message you already answered',
    );
    expect(g).toContain('never a file path or a link to a file on a box');
  });

  it('the case card says a message already answered gets only what changed, or silence', () => {
    expect(actCard('case_read').practice.join(' ')).toContain(
      'an answered message gets only what changed, or silence',
    );
  });

  it('the dispatch guide says a master’s answer in the case is facts for the agent, with no path on its box, and the agent says only what changed', () => {
    const g = flat(DISPATCH_GUIDE.body);
    expect(g).toContain('Your answer is facts for the agent, not words for the room');
    expect(g).toContain('never a file path on this box to show them');
    expect(g).toContain('or, where it already answered, only what changed');
  });
});

describe('a second answer to a message already answered is named in the audit, never refused (ISS-1523)', () => {
  const reads = { thisTurn: false, earlierAt: null, looked: false, handedOn: false };
  const reply = (r: object): AuditedReply =>
    ({
      text: 'Done.',
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, ...r },
    }) as AuditedReply;

  it('names it under one_voice where a master’s answer landed after the agent had replied', () => {
    const found = codeFindings(reply({ masterAnswered: true, answeredBefore: true }));
    expect(found.filter((f) => f.line === 'one_voice')).toEqual([
      {
        line: 'one_voice',
        why: expect.stringContaining('posts again on a message it already answered'),
        by: 'code',
      },
    ]);
  });

  it('names nothing for a first answer', () => {
    expect(codeFindings(reply({ masterAnswered: true, answeredBefore: false }))).toEqual([]);
  });

  // ISS-1713, ISS-1717: a second reply on an answered message is named whoever reached the thread, a master or not
  it('names a second reply on an answered message in a turn no master’s answer opened', () => {
    expect(
      codeFindings(reply({ masterAnswered: false, answeredBefore: true })).map((f) => f.line),
    ).toEqual(['one_voice']);
  });

  // ISS-1819: a follow-up that reports a state change, a block or a slipped promise is news, not a repeat
  it.each([
    'This is blocked on the payment provider, and the next step is their answer; I will tell you when it moves.',
    'The fix I promised for today slipped to tomorrow.',
    'Update: your order is now live.',
    'Phần này đang bị chặn, bước tiếp theo là chờ bên thanh toán.', // i18n-allow: a Vietnamese post of a block
  ])('names no one_voice for a follow-up that carries news: %s', (text) => {
    const r = { ...reply({ answeredBefore: true }), text };
    expect(codeFindings(r).filter((f) => f.line === 'one_voice')).toEqual([]);
  });

  it('still names a pure repeat of the earlier answer', () => {
    const r = { ...reply({ answeredBefore: true }), text: 'Your invoice was sent to your email.' };
    expect(codeFindings(r).map((f) => f.line)).toEqual(['one_voice']);
  });
});
