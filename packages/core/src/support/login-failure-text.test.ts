// @direct-test-of packages/core/src/support/login-failed.ts
// ISS-1524: a login failure is matched as the FAILURE (the turn's whole answer is the login error),
// never as the word: a reply that mentions /login, or tells someone to run it, is a healthy room.
import { describe, expect, it } from 'vitest';
import { loginFailedIn } from './login-failure-text.js';

const blocks = (text: string) => [{ type: 'text', text }];

describe('a turn that ends on the login failure', () => {
  it.each([
    ['the failure as a string', 'Login expired · Please run /login'],
    ['the failure as a text block', blocks('Login expired · Please run /login')],
    ['the failure in a text object', { text: 'Login expired · Please run /login' }],
    ['with a trailing full stop and spaces', blocks('  Login expired - Please run /login.  ')],
    ['the run-login line alone', blocks('Please run /login')],
    [
      'as a stored turn: { value: { type, message: { content } } }',
      {
        value: {
          type: 'assistant',
          message: { role: 'assistant', content: blocks('Login expired · Please run /login') },
        },
      },
    ],
    ['an API 401 form', blocks('API Error: 401 · Login expired · Please run /login')],
  ])('reads unhealthy: %s', (_n, content) => {
    expect(loginFailedIn(content)).toBe(true);
  });
});

describe('a reply that only mentions the word is no failure', () => {
  it.each([
    [
      'tells a person to run it',
      blocks(
        'If the page asks again, please run /login in your terminal and retry; your order is placed.',
      ),
    ],
    [
      'explains the failure',
      blocks('Your CLI says "Login expired" after 30 days; that is expected.'),
    ],
    [
      'a long answer holding the line',
      blocks('Here is what to do.\nLogin expired · Please run /login\nThen reopen the page.'),
    ],
    [
      'a code block of the error',
      blocks('The error was:\n```\nLogin expired · Please run /login\n```\nIt is fixed now.'),
    ],
    [
      'a tool use beside the text',
      [
        { type: 'text', text: 'Looking at it.' },
        { type: 'tool_use', name: 'support.read', input: { q: 'please run /login' } },
      ],
    ],
    [
      'a stored turn that only mentions it',
      {
        value: {
          type: 'assistant',
          message: { content: blocks('Please run /login again if it asks; your order is placed.') },
        },
      },
    ],
    ['an empty entry', []],
    ['null', null],
  ])('reads healthy: %s', (_n, content) => {
    expect(loginFailedIn(content)).toBe(false);
  });
});
