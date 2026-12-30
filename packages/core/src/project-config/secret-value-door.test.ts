// @direct-test-of packages/core/src/project-config/secret-value-door.ts
// FB-1680 (ISS-2284 c84): a profile read names only a command the reading box's runner has.

import { describe, expect, it } from 'vitest';
import { JUDGE_EXEC_RUNNER, profileValueDoor, runnerHasJudgeExec } from './secret-value-door.js';

const PROFILE = {
  actors: { admin: { credential: 'secret://test/a', role: 'admin' } },
  services: {},
};

describe('the profile read offers judge-exec by the reading box runner (ISS-2284 c84)', () => {
  const says = (runner: string | null) => profileValueDoor('live', PROFILE as never, runner).says;

  it('tells a box older than judge-exec which runner brings it, never advising the command', () => {
    const old = says('0.18.0-dev.65');
    expect(old).toContain(`runner 0.18.0-dev.65 has no \`judge-exec\``);
    expect(old).toContain(`runner ${JUDGE_EXEC_RUNNER} brings it`);
    expect(old).not.toContain('`forge-runner judge-exec` runs');
    expect(says('0.17.4')).toContain('has no `judge-exec`');
  });

  it('offers it to a box that has it, and names the version to a reader that is no box', () => {
    for (const v of ['0.18.0-dev.75', '0.18.0-dev.86', '0.18.0', '0.19.0-dev.1']) {
      expect(says(v), v).toContain('`forge-runner judge-exec` runs a command');
      expect(says(v), v).not.toContain('has no');
    }
    expect(says(null)).toContain(`(runner ${JUDGE_EXEC_RUNNER} or later)`);
    expect(runnerHasJudgeExec('not a version')).toBeNull();
  });
});
