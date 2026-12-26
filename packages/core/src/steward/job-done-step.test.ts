import { ROLE_RUBRICS } from '@forge/contracts/support-reply-audit';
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

// ISS-1850 c4 (ISS-2285 c4): the steward learned its rubric from a refusal (`rubricFaults`) and took
// the nearest line, so the closing step lists every line from the one list the done door accepts.
describe('the steward job closing step lists the rubric the done door accepts', () => {
  const listed = new Map(
    [...step.matchAll(/^- `([a-z_]+)`: (.+)$/gm)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );

  it('names every line of the steward rubric as written, and no line it does not hold', () => {
    expect(Object.fromEntries(listed)).toEqual(ROLE_RUBRICS.steward);
  });
});

// ISS-1850 c3, c5 (ISS-2285 c3, c5): FB-1143 and FB-988 filed verdict and note misses under the lesson
// lines (`anchored`, `delta_only`, `read_first`). Each correction is replayed against the line that
// grades what it got wrong: a check for evidence, build, current state or repeated verdicts, never a
// line about lessons or cards.
describe('a verdict or note miss has a steward line of its own (ISS-1850)', () => {
  const LESSON_LINES = ['delta_only', 'read_first', 'anchored'];
  const LINE_OF: Record<string, { line: string; names: string }> = {
    evidence: { line: 'claims_checked', names: 'claims only what this run read or ran' },
    build: { line: 'build_named', names: 'names a build that holds the change it judges' },
    'current state': { line: 'read_before_write', names: 'on the item as it stood right then' },
    'repeated verdicts': { line: 'no_repeat', names: 'repeats one already on the same criterion' },
  };
  const replay: [string, keyof typeof LINE_OF, string][] = [
    ['FB-1143', 'evidence', 'a UPC-A sentence written from checking bcKey only, not findByCode'],
    ['FB-1143', 'build', 'judged-build named 0.72.0, which does not hold the reopened fix'],
    ['FB-1143', 'current state', 'a REQ-62 note said ISS-261 was not linked; the link had landed'],
    ['FB-988', 'evidence', 'criterion 4 judged from the test as written, the test not rerun'],
    ['FB-988', 'repeated verdicts', 'a second pass on criteria that held a pass on that build'],
    ['FB-988', 'current state', 'verdicts recorded before the comments showing passes were read'],
    ['FB-988', 'current state', "a requirement comment sent before the door's shape was read"],
  ];

  it.each(replay)('%s, %s: %s', (_fb, check, _said) => {
    const { line, names } = LINE_OF[check] as { line: string; names: string };
    const rubric: Record<string, string> = ROLE_RUBRICS.steward;
    expect(LESSON_LINES).not.toContain(line);
    expect(rubric[line]).toContain(names);
    expect(listed(line)).toBe(rubric[line]);
  });

  const listed = (line: string) => step.match(new RegExp(`^- \`${line}\`: (.+)$`, 'm'))?.[1];
});
