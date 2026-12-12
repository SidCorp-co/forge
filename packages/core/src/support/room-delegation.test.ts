// ISS-1783 (REQ-128 BC-1): a room's standing delegation is a project admin's grant, on a team-only
// room, ended by its `until` or by the binding, and every act without it is refused naming who grants it.
// @direct-test-of packages/core/src/support/room-delegation.ts

import { roomSessionSchema } from '@forge/contracts/support';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  binding: vi.fn(),
  can: vi.fn(),
  names: vi.fn(),
  activity: vi.fn(),
}));
vi.mock('../integrations/index.js', () => ({ findBindingWithConnectionById: m.binding }));
vi.mock('../permissions/index.js', () => ({
  actorFor: (id: string) => ({ id }),
  can: m.can,
  projectResource: (id: string) => ({ id }),
  holderNames: m.names,
}));
vi.mock('../issues/index.js', () => ({ recordActivityTx: m.activity }));
vi.mock('../db/client.js', () => ({ db: {} }));

import {
  delegationRefusal,
  delegationWriteRefusals,
  recordUnderDelegation,
} from './room-delegation.js';

const room = { bindingId: 'b-1', projectId: 'p-1' };
const delegation = { acts: ['dispatch', 'land'], note: 'owner: ok to ship fixes on dev' };
const teamConfig = (over: Record<string, unknown> = {}, d: unknown = delegation) => ({
  rids: ['g1'],
  agent: { readers: 'team' },
  roomSession: { projects: ['forge'], ...(d ? { delegation: d } : {}) },
  ...over,
});
const live = (config: unknown, active = true) =>
  m.binding.mockResolvedValue({ binding: { active, config } });

beforeEach(() => {
  vi.resetAllMocks();
  m.names.mockResolvedValue(['chuongld']);
  m.can.mockResolvedValue(true);
});

describe('the contract: empty by default, a closed list, no production', () => {
  const base = { projects: ['forge'] };
  it('takes a binding with no delegation, and a delegation of listed acts', () => {
    expect(roomSessionSchema.safeParse(base).success).toBe(true);
    expect(roomSessionSchema.safeParse({ ...base, delegation }).success).toBe(true);
  });
  it.each([
    ['an act outside the list', { ...delegation, acts: ['rm_rf'] }],
    ['no act', { ...delegation, acts: [] }],
    ['a production target', { ...delegation, targets: ['production'] }],
    ['an end that is no date', { ...delegation, until: 'soon' }],
  ])('refuses %s', (_, d) => {
    expect(roomSessionSchema.safeParse({ ...base, delegation: d }).success).toBe(false);
  });
});

describe('a delegation saved by a non-admin (criterion 1)', () => {
  const write = (
    userId: string,
    config = teamConfig(),
    held: Record<string, unknown> | null = null,
  ) => delegationWriteRefusals({ projectId: 'p-1', userId, config, held });

  it('is refused by name, saying who can grant it', async () => {
    m.can.mockResolvedValue(false);
    const refused = await write('u-member');
    expect(refused.map((r) => r.code)).toEqual(['SUPPORT_DELEGATION_NOT_ADMIN']);
    expect(refused[0]?.detail).toContain('only a project admin saves it');
    expect(refused[0]?.detail).toContain('chuongld');
  });
  it('is taken from a project admin', async () => {
    expect(await write('u-admin')).toEqual([]);
  });
  it('asks nothing of a writer who leaves the held delegation as it is, or drops it', async () => {
    m.can.mockResolvedValue(false);
    expect(await write('u-member', teamConfig(), teamConfig())).toEqual([]);
    expect(await write('u-member', teamConfig({}, null), teamConfig())).toEqual([]);
  });
});

describe('a delegation on a room with outside members (criterion 3)', () => {
  const write = (config: Record<string, unknown>) =>
    delegationWriteRefusals({ projectId: 'p-1', userId: 'u-admin', config, held: null });

  it.each([
    ['readers are the users', { agent: { readers: 'users' } }],
    ['no readers are named', { agent: undefined, support: {} }],
    ['an outside agent answers a group', { outsideRids: ['g9'] }],
  ])('is refused at write where %s', async (_, over) => {
    const refused = await write(teamConfig(over));
    expect(refused.map((r) => r.code)).toEqual(['SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS']);
  });
  it('is taken at write on a team room and on an operations room', async () => {
    expect(await write(teamConfig())).toEqual([]);
    expect(await write(teamConfig({ agent: undefined, operations: { role: 'x' } }))).toEqual([]);
  });
  it('is refused at act where the room has since gained outsiders', async () => {
    live(teamConfig({ agent: { readers: 'users' } }));
    const out = await delegationRefusal(room, 'dispatch');
    expect(out && !out.ok && out.refusals[0]?.code).toBe('SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS');
  });
});

describe('an act with no or expired delegation (criterion 2)', () => {
  const refusalOf = async (act: 'dispatch' | 'deploy' = 'dispatch', now?: Date) => {
    const out = await delegationRefusal(room, act, now);
    return out && !out.ok ? out.refusals[0] : null;
  };

  it('is refused naming who grants it where the binding carries no delegation', async () => {
    live(teamConfig({}, null));
    const r = await refusalOf();
    expect(r?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(r?.detail).toContain('a project admin (chuongld) grants it');
  });
  it('is refused where the delegation names other acts', async () => {
    live(teamConfig());
    const r = await refusalOf('deploy');
    expect(r?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(r?.detail).toContain('delegated dispatch, land');
  });
  it('is refused SUPPORT_DELEGATION_EXPIRED past its until, and made before it', async () => {
    live(teamConfig({}, { ...delegation, until: '2026-12-12T12:00:00.000Z' }));
    const past = await refusalOf('dispatch', new Date('2026-12-12T12:00:01Z'));
    expect(past?.code).toBe('SUPPORT_DELEGATION_EXPIRED');
    expect(past?.detail).toContain('a project admin (chuongld) grants it');
    expect(await refusalOf('dispatch', new Date('2026-12-12T11:59:59Z'))).toBeNull();
  });
  it('is made where the room holds the act, unexpired, team-only', async () => {
    live(teamConfig());
    expect(await delegationRefusal(room, 'land')).toBeNull();
  });
});

describe('revoking the binding (criterion 4)', () => {
  it('refuses the next act once the binding is switched off or gone', async () => {
    live(teamConfig());
    expect(await delegationRefusal(room, 'dispatch')).toBeNull();
    live(teamConfig(), false);
    const off = await delegationRefusal(room, 'dispatch');
    expect(off && !off.ok && off.refusals[0]?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(off && !off.ok && off.refusals[0]?.detail).toContain('revokes any delegation');
    m.binding.mockResolvedValue(null);
    const gone = await delegationRefusal(room, 'dispatch');
    expect(gone && !gone.ok && gone.refusals[0]?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
  });
  it('refuses the next act once the saved binding drops the delegation', async () => {
    live(teamConfig({}, null));
    const out = await delegationRefusal(room, 'dispatch');
    expect(out && !out.ok && out.refusals[0]?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
  });
});

describe('the audit on the issue', () => {
  it('records the act, the delegating binding, who approved it and the member message quoted', async () => {
    await recordUnderDelegation({
      issueId: 'i-1',
      room,
      act: 'land',
      actorId: 'agent-1',
      message: { id: 'msg-9', text: 'ship it to dev' },
      note: delegation.note,
    });
    expect(m.activity).toHaveBeenCalledOnce();
    const input = m.activity.mock.calls[0]?.[1];
    expect(input).toMatchObject({
      issueId: 'i-1',
      action: 'delegated_act',
      payload: {
        act: 'land',
        binding: 'b-1',
        approvedBy: delegation.note,
        messageId: 'msg-9',
        message: 'ship it to dev',
      },
    });
  });
});
