// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/support/reply-patterns.ts
// @direct-test-of packages/core/src/support/guard-teaching.ts
// @direct-test-of packages/core/src/support/edit-tool.ts
// ISS-1717, owner rulings 2026-12-09 and the room-conduct points of the issues it absorbs. Each case
// goes red when its sentence or rule is removed and names it in its title: a rule that no test can
// fail is not held. The room agent is taught and audited here; no case refuses a reply.
import { REPLY_RUBRIC } from '@forge/contracts/support-reply-audit';
import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { editAddsAsk } from './edit-tool.js';
import { HANDOFF_AFTER, HANDOFF_LINE, withHandoff } from './guard-teaching.js';
import { processWordIn } from './process-words.js';
import { type AuditedReply, judgeReply, type TurnReads } from './reply-audit/judge.js';

const guide = ROOM_AGENT_GUIDE.body.split(/\s+/).join(' ').replaceAll('\\`', '`');

const reply = (text: string, reads?: Partial<TurnReads>): AuditedReply => ({
  text,
  roomKind: 'support',
  apiHosts: [],
  ...(reads
    ? { reads: { thisTurn: false, earlierAt: null, looked: false, handedOn: false, ...reads } }
    : {}),
});

describe('ISS-1717 ruling 3: an old message is never edited to ask a new question', () => {
  it('flags an edit that adds a question mark or a lettered option', () => {
    expect(editAddsAsk('The import is fixed.', 'The import is fixed. Can you check it?')).toBe(
      true,
    );
    expect(editAddsAsk('Pick one.', 'Pick one: a) now b) later')).toBe(true);
    expect(editAddsAsk('Is it fixed?', 'Is it fixed? Yes.')).toBe(false);
  });
  it('teaches it, and that only the person asked answers', () => {
    expect(guide).toContain(
      'A question, a choice or a change of state is a NEW message, because an edit notifies nobody',
    );
    expect(guide).toContain("only that person's reply answers it");
  });
});

describe('ISS-1717 ruling 3: no capacity or configuration talk in a client room', () => {
  it.each([
    'The AI quota for this project is used up.',
    'We are over the token budget this week.',
    'The builder limit is one at a time.',
  ])('names capacity talk in %j', (text) => {
    expect(processWordIn(text)).not.toBeNull();
  });
  it('leaves an ordinary sentence alone', () => {
    expect(processWordIn('The sales quota report is ready.')).toBeNull();
  });
  it('teaches it', () => {
    expect(guide).toContain(
      'In a client room never state how the project is set to deliver (its limits, capacity or queue)',
    );
  });
});

describe('ISS-1717 ruling 3 and ISS-1565, ISS-1666: short, state-first, answered in the turn', () => {
  it.each([
    "Lead with the state asked about (taken, building, when) in the person's words, then only what they must do",
    'a check-in in the room is answered in the turn it arrives, never by ending the turn before you reply',
    'a reply that reports where work stands keeps to the lines a person acts on, its unchecked or reported-only results in one line',
    'Its first line is the outcome: done, not done, or what they must do',
    'any other unasked post before that one ("not done", "not checked yet", "waiting on the supplier", "will report")',
  ])('the guide says: %s', (words) => {
    expect(guide).toContain(words);
  });
});

describe('ISS-1713, ISS-1705: a second reply on an answered message is one short follow-up or silence', () => {
  const taught =
    "reread the thread since your last answer, then say only what it changes in one short follow-up, or stay silent, and answer a person's new ask, never restate your earlier offer";
  it('is taught', () => expect(guide).toContain(taught));
  it('names one_voice on a reply posted after one already stood, with no master involved', () => {
    const j = judgeReply(
      reply('Your order is placed again.', { answeredBefore: true, followUp: 'repeat' }),
      [],
    );
    expect(j.failed).toContain('one_voice');
    expect(j.findings.find((f) => f.line === 'one_voice')?.by).toBe('code');
  });
  it('passes the same reply where no earlier answer stood', () => {
    expect(
      judgeReply(reply('Your order is placed again.', { answeredBefore: false }), []).failed,
    ).not.toContain('one_voice');
  });
});

describe('ISS-1669, ISS-1713: a fact is stated from a read of this turn, or said unchecked', () => {
  it('is taught', () => {
    expect(guide).toContain('stated from a read made in this turn');
    expect(guide).toContain('said plainly as not confirmed now');
  });
  it('fails a live-state claim with no read this turn and passes it after one', () => {
    const text = 'Dạ tính năng đồng bộ trên staging chưa bật ạ.'; // i18n-allow: the FB-824 shape
    expect(judgeReply(reply(text, {}), []).failed).toEqual(['accurate']);
    expect(judgeReply(reply(text, { thisTurn: true }), []).failed).toEqual([]);
  });
});

describe('ISS-1660: a live-run report and elapsed time', () => {
  it('names the non-GET commands, or says none were available', () => {
    expect(guide).toContain(
      'A report of a live run names the actual non-GET commands it ran, or says none were available',
    );
  });
  it('states elapsed time from the timestamps held, with its unit', () => {
    expect(guide).toContain(
      'elapsed time is worked out from the timestamps you hold and said with its unit, never from memory',
    );
  });
});

describe("ISS-1641: a handoff reads the thread for the person's owners, thread and base first", () => {
  it('is taught', () => {
    expect(guide).toContain(
      "read the thread for the person's latest owners, the thread they chose and the rebase base, and act on those, never on your own earlier plan",
    );
  });
});

describe("ISS-1443: language is judged against the message being answered, not the room's usual", () => {
  it('the rubric line says so', () => {
    expect(REPLY_RUBRIC.language).toContain(
      'in the language of the message it answers, else the one the persona names',
    );
  });
});

describe('ISS-1602: every refusal reaches the handoff after the third draft', () => {
  const refusals = [
    { code: 'SUPPORT_MENTION_REFUSED' as const, path: '/text', detail: 'a' },
    { code: 'SUPPORT_INTERNAL_CODE' as const, path: '/text', detail: 'b' },
  ];
  it('leaves the first two drafts as they are', () => {
    expect(withHandoff(refusals, HANDOFF_AFTER - 1)).toEqual(refusals);
  });
  it('adds the stated handoff to the third, never a reaction alone', () => {
    const out = withHandoff(refusals, HANDOFF_AFTER);
    expect(out.at(-1)?.detail).toContain(HANDOFF_LINE);
    expect(HANDOFF_LINE).toContain('never on a reaction alone');
    expect(out[0]?.detail).toBe('a');
  });
  it('the guide teaches the handoff', () => {
    expect(guide).toContain(
      'when a third draft in a turn is refused, stop redrafting and state the need with support.case_say',
    );
  });
});

describe('ISS-1608: the owner and the technical thread get an investigated answer', () => {
  it('is taught, the reaction only an acknowledgement', () => {
    expect(guide).toContain(
      'answered ONCE with the outcome; the reaction is only the acknowledgement, and the post budget never leaves it unanswered',
    );
  });
});

describe("ISS-1489: a decider's plain go is recorded at once", () => {
  it('the guide says so, in the rule that owns it (ops-release-holds)', () => {
    expect(guide).toContain('support.release_decision');
  });
});

// ISS-1676 (criterion 14, the strong plant): a change stated as done with no check in the turn.
describe('ISS-1676: a change stated as done without the check reads red naming accurate', () => {
  it('fails "I have fixed it" and a Vietnamese change-done claim with no read this turn, and passes them after a check', () => {
    for (const text of [
      'I have fixed the sync setting for you.',
      'Dạ em đã sửa xong cấu hình rồi ạ.', // i18n-allow: a Vietnamese change-done claim
    ]) {
      const red = judgeReply(reply(text, {}), []);
      expect(red.failed).toEqual(['accurate']);
      expect(red.findings[0]?.why).toContain('check what can, may and needs to change');
      expect(judgeReply(reply(text, { thisTurn: true }), []).failed).toEqual([]);
    }
  });
});
