import { describe, expect, it } from 'vitest';
import { personQuestionsLine, unaskedWaitLine } from './owed-stale.js';
import type { PersonQuestionOwed } from './ports.js';

// @direct-test-of packages/core/src/masters/owed-stale.ts

const q = (id: string, over: Partial<PersonQuestionOwed['facts']> = {}): PersonQuestionOwed => ({
  id,
  on: null,
  facts: {
    ageHours: 645,
    duplicateOf: null,
    owedBy: 'person',
    namedDecider: false,
    onIssue: false,
    heardSince: null,
    posts: [],
    answeredOnRecord: null,
    asked: null,
    ...over,
  },
});

describe('personQuestionsLine (ISS-2228 c1/c2, ISS-2229 c3)', () => {
  it('is empty with no question and lists a person’s open question with its facts, posting nothing', () => {
    expect(personQuestionsLine([])).toBe('');
    expect(personQuestionsLine(undefined)).toBe('');
    const line = personQuestionsLine([q('a8ce5ce9')]);
    expect(line).toContain('a8ce5ce9 (645 h open)');
    expect(line).toContain('core posts none of them');
  });

  it('shows a pair of one matter as one ask, naming the second under the first', () => {
    const line = personQuestionsLine([q('437091ec'), q('d086a8b5', { duplicateOf: '437091ec' })]);
    expect(line).toContain('1 open question waits');
    expect(line).toContain('437091ec (645 h open, the same matter as d086a8b5, one ask)');
  });
});

describe('personQuestionsLine lists a question a post already put as asked (ISS-2282 c35)', () => {
  const asked = {
    at: '2026-12-25T08:07:00Z',
    rid: 'R1',
    thread: 'H5YtqRJbscQFayKxD',
    messageId: 'Mx1',
    to: null,
  };

  it('says asked at, where and no answer yet, and does not tell the master to put it again', () => {
    const line = personQuestionsLine([q('35893dd0', { asked: { ...asked, replied: false } })]);
    expect(line).toContain(
      '35893dd0 (645 h open, asked 2026-12-25T08:07:00Z in thread H5YtqRJbscQFayKxD of room R1 by message Mx1, no answer yet)',
    );
    expect(line).toContain('do not put it again');
    expect(line).not.toContain('core posts none of them');
  });

  it('says no reply is tied to it where the person wrote in that thread only after other posts (ISS-2395 c14)', () => {
    const line = personQuestionsLine([q('35893dd0', { asked: { ...asked, replied: true } })]);
    expect(line).toContain(
      'no reply tied to it yet: no later message in that thread quotes it or names its issue',
    );
    expect(line).not.toContain('answered there');
  });

  it('names the messages a kept step read and found no answer (ISS-2395 c13)', () => {
    const kept = { ...asked, replied: false, keptAgainst: ['6x4yTyaklNXK9NlGU'] };
    const line = personQuestionsLine([q('f8003212', { asked: kept })]);
    expect(line).toContain(
      'by message Mx1, kept open against message 6x4yTyaklNXK9NlGU, read and found no answer to it, no answer yet',
    );
  });

  it('still lists a question nobody put as one to ask, naming `asks` as the way to record it', () => {
    const line = personQuestionsLine([
      q('ca0235c8'),
      q('35893dd0', { asked: { ...asked, replied: false } }),
    ]);
    expect(line).toContain(
      '1 open question waits on a person and no post has put it to them (ca0235c8 (645 h open))',
    );
    expect(line).toContain('`"asks":"<its id>"`');
    expect(line).toContain('1 open question was already put to its person (35893dd0');
  });
});

describe('personQuestionsLine names the door that records an earlier post as the ask (ISS-2282 c49)', () => {
  it('teaches recording the post by its message id instead of asking again', () => {
    const line = personQuestionsLine([q('f8003212')]);
    expect(line).toContain('support/master-posts/<messageId>/asks -X POST');
    expect(line).toContain('made before the question was filed included');
    expect(line).toContain('never asked again');
  });
});

describe('personQuestionsLine says who a question was put to, and teaches naming it (ISS-2400 c5)', () => {
  it('names the person, room, thread and time of an ask, and the tree ask holding it', () => {
    const line = personQuestionsLine([
      q('35893dd0', {
        asked: {
          at: '2027-01-01T08:00:00Z',
          rid: 'R1',
          thread: 'TA',
          messageId: null,
          to: 'Lan',
          ask: 'a5k',
          replied: false,
        },
      }),
    ]);
    expect(line).toContain(
      '35893dd0 (645 h open, asked of Lan 2027-01-01T08:00:00Z in thread TA of room R1 held by ask a5k, no answer yet)',
    );
    expect(line).toContain('do not put it again');
  });

  it('teaches naming the question in an ask, so a second ask of it is refused', () => {
    expect(personQuestionsLine([q('ca0235c8')])).toContain(
      '`ask.question` where it reserves an ask',
    );
  });
});

describe('personQuestionsLine lists a question that asks nothing as not for the owner (ISS-2432 c1)', () => {
  it('keeps it off the ones to ask, telling the master to read it and void a note', () => {
    const line = personQuestionsLine([q('a8ce5ce9'), q('0badc0de', { notAnAsk: true })]);
    const notes = line.slice(line.indexOf('offers no choice'));
    expect(line.slice(0, line.indexOf('offers no choice'))).not.toContain('0badc0de');
    expect(notes).toContain('not for the owner as it stands (0badc0de (');
    expect(notes).toContain('questions/<id>/void');
  });
});

describe('unaskedWaitLine teaches recording an ask made in chat (ISS-2282 c34)', () => {
  it('names a decision on the issue citing the post’s message id, at the events door', () => {
    const line = unaskedWaitLine([
      {
        issueId: 'i',
        key: 'ISS-226',
        status: 'needs_info',
        who: 'the owner',
        since: '2026-12-25T11:00:00Z',
        hours: 2,
        rule: 'person-wait-unasked',
      },
    ]);
    const body = line.slice(line.indexOf("events -X POST -d '") + "events -X POST -d '".length);
    const decision = JSON.parse(body.slice(0, body.indexOf("'")));
    expect(decision).toMatchObject({ kind: 'decision', contract: 1 });
    expect(JSON.stringify(decision.fields)).toContain('<its message id>');
  });
});

describe('personQuestionsLine: the gwork iPhone agreement case is one pending decision (ISS-2395 c3, c4)', () => {
  const post = (messageId: string, at: string) => ({ at, rid: 'R1', thread: messageId, messageId });
  const p1 = post('7f13b617', '2026-12-24T06:05:00Z');
  const p2 = post('abedeb45', '2026-12-24T21:10:00Z');

  it('lists the original once, naming its repeat question and both chat posts, as put already', () => {
    const line = personQuestionsLine([
      q('437091ec', { posts: [p1], asked: { ...p1, to: null, replied: false } }),
      q('d086a8b5', {
        duplicateOf: '437091ec',
        posts: [p2],
        asked: { ...p2, to: null, replied: false },
      }),
      q('price000'),
    ]);
    expect(line).toContain('1 open question was already put to its person (437091ec (');
    expect(line).toContain('the same matter as d086a8b5, one ask');
    expect(line).toContain('put in chat by 2 posts (7f13b617, abedeb45), one ask');
    expect(line).not.toMatch(/d086a8b5 \(/);
    // the separate decision about the same app stays its own row
    expect(line).toContain(
      '1 open question waits on a person and no post has put it to them (price000 (645 h open))',
    );
  });
});

describe('personQuestionsLine lists a question the record already answers as stale, put to nobody (ISS-2395 c2)', () => {
  it('names where the record answers it and keeps it off the list to ask', () => {
    const line = personQuestionsLine([
      {
        ...q('urgent01', {
          answeredOnRecord: { by: 'decision', ref: 'd-1', at: '2026-12-24T17:54:00Z' },
        }),
        on: 'ISS-4',
      },
      q('cf000001', {
        answeredOnRecord: { by: 'question', ref: 'cf000000', at: '2026-12-24T12:00:00Z' },
      }),
      q('cf000002', { duplicateOf: 'cf000001' }),
    ]);
    expect(line).toContain('2 open questions are stale, the record already answering them (');
    expect(line).toContain(
      'answered on the record by decision d-1 on its issue at 2026-12-24T17:54:00Z',
    );
    expect(line).toContain(
      'cf000001 (645 h open, the same matter as cf000002, one ask, answered on the record as question cf000000',
    );
    expect(line).toContain('put none of them to anyone');
    expect(line).not.toContain('waits on a person and no post has put');
  });
});
