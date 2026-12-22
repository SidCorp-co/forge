// @direct-test-of packages/core/src/support/reply-audit/code-lines.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/contracts/src/support-reply-audit.ts
// ISS-1745 (FB-1048, FB-1049, FB-1050) and ISS-1747 (FB-1050, FB-1051, FB-1097, FB-1113): three audit
// results the room agent was corrected for that were wrong. (1) `short` failed a technical asker's reply
// for the route names they asked for; the text the agent followed was the rubric line, the audit card's
// practice line, the guide's Answering paragraph and the brief's rooms line. (2) a decision about what
// will be built (a Vietnamese "by default it shows only ...") was read as a claim about what a screen shows. (3) the short
// follow-up a case answer asks for was failed as a repeat: the follow-up reading is the semantic judge's
// (`semantic-judge.ts:FOLLOW_UP_NEWS_JUDGE_SYSTEM`). Each case is the quoted reply or text, and the
// assertion is red on the text served before the fix.

import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../../lib/door-catalog.js';
import { servedDoorCatalog } from '../../mcp/door-catalog.js';
import { roomsLine } from '../prompt.js';
import { ROOM_ACT_CARDS } from '../room-cards.js';
import { FOLLOW_UP_NEWS_JUDGE_SYSTEM } from '../semantic-judge.js';
import { screenClaimIn } from './code-lines.js';
import { codeFindings, judgeReply } from './judge.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (s: string) => s.split(/\s+/).join(' ');

// the 2026-12-10 05:12 reply of sid-growth's room (FB-1049), the decision lines of it
const DECISION =
  'Đợt đầu của Bàn làm việc đã bắt đầu xây. Em đã tự chốt 4 điểm phụ: dòng có 5 cột phải như mockup; mặc định chỉ hiện việc xong trong 7 ngày.'; // i18n-allow: a real post

describe('a decision about what will be built is no claim about what a screen shows (FB-1049)', () => {
  it('names no screen claim in the 05:12 reply, and still names a real unseen claim', () => {
    expect(screenClaimIn(DECISION)).toBeNull();
    expect(screenClaimIn('Nút Lưu đang hiện ở góc phải.')).toBe('Nút Lưu đang hiện'); // i18n-allow: a real unseen claim
    expect(screenClaimIn('The Save button appears in the top right.')).not.toBeNull();
  });
});

describe('the texts the technical asker reads and the agent follows (FB-1048)', () => {
  const guide = flat(ROOM_AGENT_GUIDE.body);
  const card = flat(JSON.stringify(ROOM_ACT_CARDS.audit));

  it('the rubric line counts detail the asker asked for as needed, never surplus', () => {
    expect(REPLY_RUBRIC.short).toContain('asked for');
  });
  it('the audit card reads who asked and what was asked before it counts detail as surplus', () => {
    expect(card).toContain('technical asker');
  });
  it('the guide gives a technical asker the detail at once, never promised for later', () => {
    expect(guide).toContain('a technical asker');
    expect(guide).toContain('the route, the contract, the field');
  });
  it('a users room line yields to the asker the channel reads as detail', () => {
    const line = roomsLine([{ rid: 'g1', readers: 'users', answers: 'mentions' }]);
    expect(line).toContain('detail');
    expect(line).not.toContain('rules over any other');
  });
});

describe('a follow-up that adds a new fact is no repeat (FB-1050, FB-1051, FB-1097, FB-1113)', () => {
  it('the follow-up judge is told a case answer’s short what-changed follow-up carries news', () => {
    expect(FOLLOW_UP_NEWS_JUDGE_SYSTEM).toContain('asks of the person');
  });
  const reads = (followUp: 'news' | 'repeat' | 'unread') => ({
    thisTurn: true,
    earlierAt: null,
    looked: false,
    handedOn: false,
    answeredBefore: true,
    followUp,
  });
  const post = 'Em đã bắt đầu làm spec; anh gửi giúp em file mockup ở đây.'; // i18n-allow: the 04:43 follow-up
  const audit = (followUp: 'news' | 'repeat' | 'unread') =>
    codeFindings({ text: post, roomKind: 'support', apiHosts: [], reads: reads(followUp) }).filter(
      (f) => f.line === 'one_voice',
    );
  it('names one_voice only on a reading of a repeat', () => {
    expect(audit('news')).toEqual([]);
    expect(audit('repeat')).toHaveLength(1);
  });
  it('keeps no pass for a follow-up the judge could not read', () => {
    const j = judgeReply(
      { text: post, roomKind: 'support', apiHosts: [], reads: reads('unread') },
      [],
    );
    expect(j.unchecked.map((u) => u.line)).toEqual(['one_voice']);
  });
});
