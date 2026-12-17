import { describe, expect, it } from 'vitest';
import { jobDoneStep } from './job.js';

const step = jobDoneStep({ id: 'run-1', projectId: 'proj-1' } as Parameters<typeof jobDoneStep>[0]);

// ISS-1515 (FB-896): the brief said "each write a door refused", the run listed a refusal it had
// corrected by resending, and the done door closed a run whose writes all landed as failed.
describe('the steward job closing step lists only writes that never landed', () => {
  it('limits refused and broken to a write no resend landed, and clears a corrected one', () => {
    expect(step).toContain('one a door refused (a 4xx) that no corrected resend landed');
    expect(step).toContain('that never landed');
    expect(step).toContain(
      'A write you corrected and resent, or a probe you expected to be refused, is not refused',
    );
    expect(step).toContain('leave both empty where every write landed');
    expect(step).toContain('{"refused": []}');
  });

  it('no longer tells the job to name each write a door refused', () => {
    expect(step).not.toMatch(/each write a door refused/);
    expect(step).not.toMatch(/each a door could not answer/);
  });
});
