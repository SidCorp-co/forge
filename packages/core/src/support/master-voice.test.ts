// @direct-test-of packages/core/src/support/master-voice.ts

import { masterVoiceSchema } from '@forge/contracts/support';
import { rocketchatBindingTargetShape } from '@forge/contracts/support-channel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const m = vi.hoisted(() => ({ binding: vi.fn(), siblings: vi.fn() }));
vi.mock('../integrations/index.js', () => ({ findBindingWithConnectionById: m.binding }));
vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../projects/index.js', () => ({ orgSiblingProjects: m.siblings }));
vi.mock('./thread.js', () => ({ scrubbedForRoom: vi.fn() }));

import { mastersOfVoicedRoom, masterVoiceOf, relayClosedRefusal } from './master-voice.js';

describe('the binding names one voice', () => {
  it('masterVoice names at least one project, each once, and nothing else', () => {
    expect(masterVoiceSchema.safeParse({ projects: ['a'] }).success).toBe(true);
    expect(masterVoiceSchema.safeParse({ projects: [] }).success).toBe(false);
    expect(masterVoiceSchema.safeParse({ projects: ['a', 'a'] }).success).toBe(false);
    expect(masterVoiceSchema.safeParse({ projects: ['a'], delegation: {} }).success).toBe(false);
  });

  it('refuses the retired roomSession block by name, naming masterVoice instead', () => {
    const binding = z.strictObject(rocketchatBindingTargetShape);
    const refused = binding.safeParse({ rids: ['G1'], roomSession: { projects: ['a'] } });
    expect(refused.success).toBe(false);
    const issue = !refused.success && refused.error.issues[0];
    expect(issue ? issue.path : undefined).toEqual(['roomSession']);
    expect(issue ? issue.message : undefined).toMatch(
      /`roomSession` was retired.*name `masterVoice`/,
    );
    expect(binding.safeParse({ rids: ['G1'], masterVoice: { projects: ['a'] } }).success).toBe(
      true,
    );
  });
});

describe('the one room-voice model (ISS-2027)', () => {
  const binding = z.strictObject(rocketchatBindingTargetShape);
  it('refuses the retired agent block by name, naming masterVoice instead', () => {
    const refused = binding.safeParse({ rids: ['G1'], agent: { readers: 'team' } });
    expect(refused.success).toBe(false);
    const issue = !refused.success && refused.error.issues[0];
    expect(issue ? issue.path : undefined).toEqual(['agent']);
    expect(issue ? issue.message : undefined).toMatch(/`agent` was retired.*name `masterVoice`/);
  });
  it("holds limits and checks as the voice's own config, and no ownerRoom or announce", () => {
    const check = { name: 'morning-check', rid: 'G1', at: '01:30', ask: 'Read the dashboard.' };
    expect(
      masterVoiceSchema.safeParse({
        projects: ['a'],
        limits: { messagesPerUserPerMinute: 5 },
        checks: [check],
      }).success,
    ).toBe(true);
    expect(masterVoiceSchema.safeParse({ projects: ['a'], ownerRoom: 'G1' }).success).toBe(false);
    expect(
      masterVoiceSchema.safeParse({ projects: ['a'], announce: { releases: true } }).success,
    ).toBe(false);
    expect(masterVoiceSchema.safeParse({ projects: ['a'], checks: [check, check] }).success).toBe(
      false,
    );
  });
});

describe('the masters a voiced message wakes', () => {
  beforeEach(() => vi.resetAllMocks());
  it('are the room home and every named project, once each, with none picked as owner', async () => {
    m.siblings.mockResolvedValue([
      { id: 'p-home', slug: 'adminhub-api' },
      { id: 'p-sso', slug: 'sid-sso' },
    ]);
    const ids = await mastersOfVoicedRoom(
      { projectId: 'p-home' },
      { projects: ['adminhub-api', 'sid-sso'] },
    );
    expect(ids).toEqual(['p-home', 'p-sso']);
  });
  it('refuse by name a slug that left the organization, never wake another in its place', async () => {
    m.siblings.mockResolvedValue([{ id: 'p-home', slug: 'adminhub-api' }]);
    await expect(
      mastersOfVoicedRoom({ projectId: 'p-home' }, { projects: ['gone'] }),
    ).rejects.toThrow(/gone is named by the binding's masterVoice/);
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
  it.each([['an old Babo room', {}]])('lets %s through', async (_, config) => {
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
