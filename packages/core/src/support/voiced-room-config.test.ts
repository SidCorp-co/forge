// ISS-1885 (REQ-128, legacy deleted): a voiced binding carries its own grants, readers and answers, read
// where a room reads its binding; the `agent` block is retired (ISS-2027).
// @direct-test-of packages/core/src/support/grants.ts
// @direct-test-of packages/core/src/integrations/rocketchat/support-binding.ts

import { masterVoiceSchema } from '@forge/contracts/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ binding: vi.fn() }));
vi.mock('../integrations/index.js', () => ({
  findBindingWithConnectionById: m.binding,
  forgeReads: vi.fn(),
  listBindingsForConnection: vi.fn(),
  listActiveBindingsNamingRid: vi.fn(),
  listActiveDeployBindingsForProvider: vi.fn(),
}));
vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../projects/index.js', () => ({ orgSiblingProjects: vi.fn() }));
vi.mock('../permissions/index.js', () => ({ holderNames: vi.fn() }));
vi.mock('./thread.js', () => ({ scrubbedForRoom: vi.fn() }));

import { settleSupportRoom } from '../integrations/rocketchat/support-binding.js';
import {
  answersOfConfig,
  grantsOf,
  isConfirmer,
  isNamedOwner,
  readersOf,
  supportConfigOf,
} from './grants.js';

const grants = { abilities: [], owner: 'u-owner', confirmers: ['Tung'] };
const voice = { projects: ['sid-growth'], grants, readers: 'team', answers: 'mentions' };
const room = (kind: 'support' | 'agent') =>
  ({ kind, bindingId: 'b-1', rid: 'g1', projectId: 'p-1' }) as never;

describe('a voiced binding holds its own grants', () => {
  beforeEach(() => vi.resetAllMocks());

  it('the schema takes grants, readers and answers and nothing else', () => {
    expect(masterVoiceSchema.safeParse(voice).success).toBe(true);
    expect(masterVoiceSchema.safeParse({ ...voice, persona: 'x'.repeat(30) }).success).toBe(false);
    expect(masterVoiceSchema.safeParse({ ...voice, readers: 'everyone' }).success).toBe(false);
  });

  it.each(['support', 'agent'] as const)(
    'a %s-kind room of it reads the owner, confirmers, readers and answers from the voice, with no agent block',
    async (kind) => {
      m.binding.mockResolvedValue({ binding: { active: true, config: { masterVoice: voice } } });
      const config = await supportConfigOf(room(kind));
      expect(config).toEqual({ grants, readers: 'team', answers: 'mentions' });
      expect(isNamedOwner(grantsOf(config), 'u-owner')).toBe(true);
      expect(isNamedOwner(grantsOf(config), 'someone')).toBe(false);
      expect(isConfirmer(grantsOf(config), { key: 'x', label: 'tung' })).toBe(true);
      expect(await readersOf(room(kind))).toBe('team');
      expect(answersOfConfig({ rid: 'g1' }, config)).toBe('mentions');
    },
  );

  it('a voice naming no grants holds the default grant', async () => {
    m.binding.mockResolvedValue({
      binding: { active: true, config: { masterVoice: { projects: ['a'] } } },
    });
    expect(grantsOf(await supportConfigOf(room('agent'))).owner).toBeUndefined();
  });

  it('a binding with no voice reads its support block as before', async () => {
    m.binding.mockResolvedValue({
      binding: { active: true, config: { support: { readers: 'team', grants } } },
    });
    expect((await supportConfigOf(room('support')))?.grants).toEqual(grants);
    expect((await supportConfigOf(room('support')))?.readers).toBe('team');
  });

  it('carries the voice limits, checks and per-room readers the master reads', async () => {
    const checks = [{ name: 'morning', rid: 'g1', at: '01:30', ask: 'Read the dashboard now.' }];
    const limits = { messagesPerUserPerMinute: 5 };
    const rooms = { g1: { readers: 'users' } };
    m.binding.mockResolvedValue({
      binding: {
        active: true,
        config: { masterVoice: { projects: ['a'], checks, limits, rooms } },
      },
    });
    expect(await supportConfigOf(room('support'))).toEqual({ checks, limits, rooms });
  });
});

describe('a voiced binding settles by its own rules (ISS-2027)', () => {
  it('refuses a check or a per-room word naming a group the binding does not voice', async () => {
    const check = { name: 'morning', rid: 'g9', at: '01:30', ask: 'Read the dashboard now.' };
    const out = await settleSupportRoom({
      bindingId: 'b-1',
      held: null,
      config: {
        rids: ['g1'],
        masterVoice: { projects: ['a'], checks: [check], rooms: { g8: { readers: 'team' } } },
      },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.refusals.map((r) => [r.code, r.path])).toEqual([
        ['SUPPORT_ROOM_OVERRIDE_UNKNOWN', '/masterVoice/rooms/g8'],
        ['SUPPORT_CHECK_ROOM_UNKNOWN', '/masterVoice/checks/0/rid'],
      ]);
    }
  });

  it('refuses support beside operations, a room having one kind', async () => {
    const out = await settleSupportRoom({
      bindingId: 'b-1',
      held: null,
      config: { rids: ['g1'], operations: { scope: 'project' }, support: { readers: 'users' } },
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.refusals[0]?.code).toBe('SUPPORT_ROOM_TWO_KINDS');
  });

  it('a voice with its own grants settles', async () => {
    const out = await settleSupportRoom({
      bindingId: 'b-1',
      held: null,
      config: { rids: ['g1'], masterVoice: voice },
    });
    expect(out.ok).toBe(true);
  });
});
