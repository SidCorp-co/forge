import { describe, expect, it } from 'vitest';
import { passModel } from './owed.js';

// REQ-122 BC-5: the tier a pass runs on follows its work. Only the counts the tier reads are given.
type Owed = Parameters<typeof passModel>[1];
const none = {
  designs: [],
  designApprovals: [],
  revisions: [],
  breakdowns: [],
  triages: [],
  confirms: [],
  comments: [],
  documents: [],
  builderRuns: [],
  releaseNotes: [],
  warnedNotes: [],
  unnamedReleases: [],
  releaseMerges: [],
  releaseApprovals: [],
  releaseActs: [],
  standingActs: [],
  answers: [],
  stewardAsks: [],
  questions: [],
  landedWork: [],
  wedgedWork: [],
  marks: [],
  filings: [],
  recordings: [],
  releaseHolds: [],
  endedRunHolds: [],
  requests: [],
  carriers: [],
  intakeFailures: [],
  reviews: [],
  liveChecks: [],
  contentLanguage: 'en',
} as unknown as Owed;

describe('passModel: the tier a pass runs on', () => {
  const issue = [{ issueId: 'a' }] as unknown as Parameters<typeof passModel>[0];

  it('reads state or triages on the small model', () => {
    const comments = [{ issueKey: 'ISS-1', commentId: 'c1' }];
    expect(passModel([], { ...none, comments })).toBe('small');
    expect(passModel([], { ...none, questions: [{ id: 'q1', on: null }] })).toBe('small');
  });

  it('runs code, landing and every decision on the large one, and an empty board there too', () => {
    expect(passModel(issue, none)).toBe('large');
    const marks = [{ issueId: 'i', commit: 'abc' }] as unknown as Owed['marks'];
    const comments = [{ issueKey: 'ISS-1', commentId: 'c1' }];
    expect(passModel([], { ...none, comments, marks })).toBe('large');
    expect(passModel([], none)).toBe('large');
  });
});
