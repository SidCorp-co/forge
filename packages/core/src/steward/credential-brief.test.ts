// @direct-test-of packages/core/src/steward/job.ts
// FB-1406: the brief said never to write the token down and showed it only inside a one-call example,
// so a steward sending several verdicts copied the example, token and all, into a script file.

import { describe, expect, it } from 'vitest';
import { stewardCredentialBrief } from './job.js';

describe('the steward brief shows how one script makes several calls (FB-1406)', () => {
  const brief = stewardCredentialBrief('https://forge.example', 'fpat_secret_value');

  it('keeps the rule and names the variable given on the command that runs the script', () => {
    expect(brief).toContain('Never write it anywhere.');
    expect(brief).toContain('`STEWARD_TOKEN=<the token above> sh calls.sh`');
    expect(brief).toContain('`-H "Authorization: Bearer $STEWARD_TOKEN"`');
    // the token is in the one example the brief always had, never in the script's own lines
    expect(brief.split('fpat_secret_value')).toHaveLength(2);
  });

});
