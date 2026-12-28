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

// ISS-2282 c35 (FB-1460): adminhub-fe's brief asked twice for two questions its master had already put in the
// release thread, unanswered; a post naming the question in `asks` is the record the line reads.
describe('personQuestionsLine lists a question a post already put as asked (ISS-2282 c35)', () => {
  const asked = {
    at: '2026-12-25T08:07:00Z',
    rid: 'R1',
    thread: 'H5YtqRJbscQFayKxD',
    messageId: 'Mx1',
  };

  it('says asked at, where and no answer yet, and does not tell the master to put it again', () => {
    const line = personQuestionsLine([q('35893dd0', { asked: { ...asked, replied: false } })]);
    expect(line).toContain(
      '35893dd0 (645 h open, asked 2026-12-25T08:07:00Z in thread H5YtqRJbscQFayKxD of room R1 by message Mx1, no answer yet)',
    );
    expect(line).toContain('do not put it again');
    expect(line).not.toContain('core posts none of them');
  });

  it('says there is a reply to read once the person wrote in that thread', () => {
    const line = personQuestionsLine([q('35893dd0', { asked: { ...asked, replied: true } })]);
    expect(line).toContain('a reply in that thread since: read it');
    expect(line).not.toContain('no answer yet');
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

// ISS-2282 c34: the text the master reads says how to record an ask made in chat, at a door it may call.
describe('unaskedWaitLine teaches recording an ask made in chat (ISS-2282 c34)', () => {
  it('names a decision on the issue citing the post’s message id, at the events door', () => {
    const line = unaskedWaitLine([
      {
        projectId: 'p',
        issueId: 'i',
        key: 'ISS-226',
        status: 'needs_info',
        who: 'the owner',
        since: '2026-12-25T11:00:00Z',
        hours: 2,
        stage: 'master',
        rule: 'person-wait-unasked',
      },
    ]);
    const body = line.slice(line.indexOf("events -X POST -d '") + "events -X POST -d '".length);
    const decision = JSON.parse(body.slice(0, body.indexOf("'")));
    expect(decision).toMatchObject({ kind: 'decision', contract: 1 });
    expect(JSON.stringify(decision.fields)).toContain('<its message id>');
  });
});
