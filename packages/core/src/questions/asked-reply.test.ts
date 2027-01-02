import { describe, expect, it } from 'vitest';
import { aboutTheAsk } from './asked-reply.js';

// @direct-test-of packages/core/src/questions/asked-reply.ts

const ask = '@roto is the temporary password sent by email to each account?';
const about = {
  words: 'Is the temporary password mailed to each account holder?',
  options: ['Mailed', 'Shown once'],
  issueKey: 'ISS-226',
};

describe('aboutTheAsk: a line that only follows the ask answers it by its issue, an option or its subject (ISS-2432 c8, c9)', () => {
  it('ties a line naming the question’s own issue, though the post named none, an option, or its subject', () => {
    expect(aboutTheAsk('ISS-226: one password per account', ask, about)).toBe(true);
    expect(aboutTheAsk('shown once is fine', ask, about)).toBe(true);
    expect(aboutTheAsk('The temporary password goes by email to each person', ask, about)).toBe(
      true,
    );
  });

  it('never a short line on another matter, a lowercase other key, or one shared word', () => {
    for (const line of [
      'Mailpit on staging got the mail',
      'I have a meeting this afternoon',
      'iss-223 use Mailpit',
      'Marketing runs an advertising email campaign this week, please take a look',
    ])
      expect(aboutTheAsk(line, ask, about), line).toBe(false);
  });
});
