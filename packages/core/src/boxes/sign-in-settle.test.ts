// @direct-test-of packages/core/src/boxes/sign-in.ts
// ISS-2024: a sign-in is judged on the page once it has settled, not on `open`'s first url.
// The box is a script of what each act answers; the real-browser proof is the judge's.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const answers: { url: string[]; text: string } = { url: [], text: '' };
const ran: string[][] = [];

vi.mock('./acts.js', () => ({
  SESSION_SHOWN: '[session]',
  agentAct: async (_a: unknown, _b: string, command: string[]) => {
    ran.push(command);
    const key = command.slice(0, 2).join(' ');
    const stdout =
      key === 'get url'
        ? answers.url.length > 1
          ? answers.url.shift()
          : answers.url[0]
        : key === 'get text'
          ? answers.text
          : '';
    return { act: { state: 'done', stdout } };
  },
}));

const { modeSignInRefusal, settledPage } = await import('./sign-in.js');
const actor = {} as never;
const asked = new URL('https://app.shop.test/contacts/1');

beforeEach(() => {
  ran.length = 0;
  answers.url = [];
  answers.text = 'Contacts';
});

describe('settledPage', () => {
  it('passes a page that stays on the page asked and says nothing of a missing session', async () => {
    answers.url = ['https://app.shop.test/contacts/1'];
    const r = await settledPage(actor, 'box', asked);
    expect(r).toMatchObject({
      signedIn: true,
      why: null,
      landed: 'https://app.shop.test/contacts/1',
    });
    expect(ran[0]).toEqual(['wait', '--load', 'networkidle']);
  });

  it('refuses a page that redirects to the sign-in page after open answered', async () => {
    // open's own url is the page asked; the app redirects a moment later
    answers.url = ['https://app.shop.test/contacts/1', 'https://app.shop.test/login'];
    const r = await settledPage(actor, 'box', asked);
    expect(r.signedIn).toBe(false);
    expect(r.why).toMatch(/\/login/);
  });

  it('refuses a page that settles on its own not-signed-in screen', async () => {
    answers.url = ['https://app.shop.test/contacts/1'];
    answers.text = 'You are not signed in\nYou came back from sign-in without a session.';
    const r = await settledPage(actor, 'box', asked);
    expect(r.signedIn).toBe(false);
    expect(r.why).toMatch(/not-signed-in/);
  });
});

describe('a box with no browser to sign in (FB-1792, ISS-2284 c93)', () => {
  it('is refused naming the step that signs its app in and why no act does', () => {
    expect(modeSignInRefusal('browser')).toBeNull();
    for (const mode of ['android', 'desktop', 'ios']) {
      const why = modeSignInRefusal(mode) ?? '';
      expect(why, mode).toContain(`a ${mode} box has no browser`);
      expect(why, mode).toContain('The step that signs the app in is a person');
      expect(why, mode).toContain('would stand on the record');
    }
  });
});
