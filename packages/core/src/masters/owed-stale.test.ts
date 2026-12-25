import { describe, expect, it } from 'vitest';
import { personQuestionsLine } from './owed-stale.js';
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
