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

const { lostOnReopen, modeSignInRefusal, placementFault, sessionSteps, settledPage } = await import(
  './sign-in.js'
);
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

describe('a session with a refresh cookie scoped to an auth path (ISS-2061 c1, ISS-2284 c9)', () => {
  const cookie = (over: Record<string, unknown>) => ({
    name: 'refresh',
    value: 'r-2061-value',
    url: 'https://api.shop.test',
    domain: null,
    path: '/api/auth',
    httpOnly: true,
    secure: true,
    sameSite: 'Strict' as const,
    ...over,
  });

  it('places it for the page at its own path, Secure kept, and opens the page asked', () => {
    const page = new URL('https://app.shop.test/contacts');
    expect(placementFault([cookie({})], page)).toBeNull();
    const [set, open] = sessionSteps({ cookies: [cookie({})], storage: null } as never, page.href);
    expect(set?.run).toEqual([
      'cookies',
      'set',
      'refresh',
      'r-2061-value',
      '--url',
      'https://app.shop.test',
      '--path',
      '/api/auth',
      '--http-only',
      '--secure',
      '--same-site',
      'Strict',
    ]);
    expect(open?.run).toEqual(['open', page.href]);
  });

  it('refuses by name the part it cannot place, never the value', () => {
    const plain = placementFault([cookie({})], new URL('http://app.shop.test/'));
    expect(plain).toContain('cookie refresh is Secure');
    expect(plain).toContain('Secure flag cannot be placed');
    expect(placementFault([cookie({})], new URL('http://localhost:5173/'))).toBeNull();
    const host = placementFault(
      [cookie({ name: '__Host-sid', domain: 'shop.test' })],
      new URL('https://app.shop.test/'),
    );
    expect(host).toContain('names domain shop.test');
    expect(`${plain}${host}`).not.toContain('r-2061-value');
  });
});

describe('a sign-in judged again on reopening the page (ISS-2085 c1, c2; ISS-2284 c10, c11)', () => {
  it('passes a page that stays signed in when reopened', async () => {
    answers.url = ['https://app.shop.test/contacts/1'];
    expect(await lostOnReopen(actor, 'box', asked)).toBeNull();
    expect(ran[0]).toEqual(['open', asked.toString()]);
  });

  it('fails one that reopens on its sign-in page or its signed-out screen', async () => {
    answers.url = ['https://app.shop.test/login'];
    expect(await lostOnReopen(actor, 'box', asked)).toContain('reopening /contacts/1');
    answers.url = ['https://app.shop.test/contacts/1'];
    answers.text = 'You are not signed in';
    expect(await lostOnReopen(actor, 'box', asked)).toContain('not-signed-in screen');
  });
});
