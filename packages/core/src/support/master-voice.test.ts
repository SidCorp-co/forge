// ISS-1885 (REQ-128 revision 2, BC-5): a converted room's owner is named by core by a fixed order, one
// owner per message; the relay acts are closed there by name; a binding names one voice, never two.
// @direct-test-of packages/core/src/support/master-voice.ts

import { masterVoiceSchema } from '@forge/contracts/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ binding: vi.fn() }));
vi.mock('../integrations/index.js', () => ({ findBindingWithConnectionById: m.binding }));
vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../projects/index.js', () => ({ orgSiblingProjects: vi.fn() }));

import { masterVoiceOf, ownerOfMessage, relayClosedRefusal } from './master-voice.js';

const base = {
  served: ['adminhub-api', 'sid-sso'],
  home: 'adminhub-api',
  threadOwner: null,
  text: '',
};

describe('the owner of a message, in the proposal order', () => {
  it('a thread that has an owner keeps it, whatever the text names', () => {
    expect(
      ownerOfMessage({ ...base, threadOwner: 'sid-sso', text: 'adminhub-api is down' }),
    ).toEqual({
      project: 'sid-sso',
      rule: 'thread',
    });
  });
  it('a room serving one project is that project, with nothing to read', () => {
    expect(ownerOfMessage({ ...base, served: ['epod'], home: 'epod', text: 'hi' })).toEqual({
      project: 'epod',
      rule: 'room',
    });
  });
  it('a room serving several takes the one project the text names', () => {
    expect(ownerOfMessage({ ...base, text: 'login on SID-SSO fails' })).toEqual({
      project: 'sid-sso',
      rule: 'named',
    });
  });
  it.each([
    ['names none', 'it does not work'],
    ['names two', 'adminhub-api and sid-sso both fail'],
    ['names one only inside another word', 'the sid-sso-proxy is slow'],
  ])('a room serving several whose text %s asks the home master which project', (_, text) => {
    expect(ownerOfMessage({ ...base, text })).toEqual({
      project: 'adminhub-api',
      rule: 'ask-which',
      chooser: true,
    });
  });
  it('a thread owner the binding no longer serves is not kept: the order goes on', () => {
    expect(ownerOfMessage({ ...base, threadOwner: 'gone', text: 'sid-sso' }).rule).toBe('named');
  });
});

describe('the binding names one voice', () => {
  it('masterVoice names at least one project, each once', () => {
    expect(masterVoiceSchema.safeParse({ projects: ['a'] }).success).toBe(true);
    expect(masterVoiceSchema.safeParse({ projects: [] }).success).toBe(false);
    expect(masterVoiceSchema.safeParse({ projects: ['a', 'a'] }).success).toBe(false);
    expect(masterVoiceSchema.safeParse({ projects: ['a'], delegation: {} }).success).toBe(false);
  });
});

describe('the relay is closed for a converted room and for it alone', () => {
  beforeEach(() => vi.resetAllMocks());
  const room = { bindingId: 'b-1', rid: 'g1' };
  it('refuses by name, naming the act and the route that serves instead', async () => {
    m.binding.mockResolvedValue({
      binding: { active: true, config: { masterVoice: { projects: ['p'] } } },
    });
    const out = await relayClosedRefusal(room, '`master_ask`', 'Answer in the thread.');
    expect(out && !out.ok && out.refusals[0]?.code).toBe('SUPPORT_RELAY_CLOSED');
    expect(out && !out.ok && out.refusals[0]?.detail).toContain('`master_ask`');
  });
  it.each([
    ['a room session room', { roomSession: { projects: ['p'] } }],
    ['an old Babo room', {}],
  ])('lets %s through', async (_, config) => {
    m.binding.mockResolvedValue({ binding: { active: true, config } });
    expect(await relayClosedRefusal(room, 'x', 'y')).toBeNull();
  });
  it('a binding switched off converts nothing', async () => {
    m.binding.mockResolvedValue({
      binding: { active: false, config: { masterVoice: { projects: ['p'] } } },
    });
    expect(await masterVoiceOf(room)).toBeNull();
  });
});
