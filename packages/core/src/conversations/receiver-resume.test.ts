// @direct-test-of packages/core/src/conversations/receiver-resume.ts
import { describe, expect, it } from 'vitest';
import { receiverResumes } from './receiver-resume.js';

describe('a channel receiver record that is woken for its next turn', () => {
  it('resumes its CLI conversation on the same box', () => {
    expect(receiverResumes({ claudeSessionId: 'c', deviceId: 'd1' }, 'd1')).toBe(true);
  });
  it('starts the CLI conversation afresh, in the same record, on another box', () => {
    expect(receiverResumes({ claudeSessionId: 'c', deviceId: 'd1' }, 'd2')).toBe(false);
  });
  it('never resumes a record whose first turn failed before its box reported a CLI session (red before: true on the same box, so the guide was skipped)', () => {
    expect(receiverResumes({ claudeSessionId: null, deviceId: 'd1' }, 'd1')).toBe(false);
  });
  it('a channel with no record starts one', () => {
    expect(receiverResumes(null, 'd1')).toBe(false);
  });
});
