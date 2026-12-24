import { operationsRoomConfigSchema } from '@forge/contracts/support-operations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

// ISS-1951: an operations binding names its owner, every owner check reads him, a room naming none
// has none (refused by name where a check needs one), and naming him adds no ability.

const binding = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock('../integrations/index.js', () => ({
  findBindingWithConnectionById: async () => ({ binding: { config: binding.config } }),
}));
vi.mock('./rooms.js', () => ({ heldRoomsOfProject: async () => [] }));
vi.mock('../projects/index.js', () => ({ orgSiblingProjects: async () => [] }));
vi.mock('./thread.js', () => ({ projectSlugsOfRecordedThreads: async () => new Map() }));
vi.mock('../permissions/index.js', () => ({ holderNames: async () => [] }));

import { DEFAULT_GRANT, grantsOf, isNamedOwner, supportConfigOf } from './grants.js';
import { ownerForProject } from './owner-of-thread.js';

const room = {
  id: 'r1',
  kind: 'operations',
  projectId: 'p1',
  bindingId: 'b1',
  rid: 'GENERAL',
} as RoomRow;

describe('an operations room names its owner', () => {
  beforeEach(() => {
    binding.config = { operations: { scope: 'forge', owner: 'owner-uid' } };
  });

  it('shows the owner message to be his and a non-owner message not', async () => {
    const grants = grantsOf(await supportConfigOf(room));
    expect(isNamedOwner(grants, 'owner-uid')).toBe(true);
    expect(isNamedOwner(grants, 'someone-else')).toBe(false);
    expect(await ownerForProject(room, 'p1')).toBe('owner-uid');
  });

  it('adds no ability: the room holds what it held before', async () => {
    expect(grantsOf(await supportConfigOf(room)).abilities).toEqual(DEFAULT_GRANT.abilities);
  });

  it('a room naming no owner has none, and no message is shown to be his', async () => {
    binding.config = { operations: { scope: 'forge' } };
    const grants = grantsOf(await supportConfigOf(room));
    expect(grants.owner).toBeUndefined();
    expect(isNamedOwner(grants, 'owner-uid')).toBe(false);
    expect(await ownerForProject(room, 'p1')).toBeNull();
  });

  it('the contract takes owner and still refuses an unknown key', () => {
    expect(operationsRoomConfigSchema.safeParse({ scope: 'forge', owner: 'abc123' }).success).toBe(
      true,
    );
    expect(operationsRoomConfigSchema.safeParse({ scope: 'forge', grants: {} }).success).toBe(
      false,
    );
  });
});
