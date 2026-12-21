/**
 * ISS-2016: where followed projects share the ISS prefix, an issue key names the one project that
 * holds it; a key several hold is refused by name with the candidates and the `project` field.
 *
 * @direct-test-of packages/core/src/support/ops-scope.ts
 */

import { describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  held: {} as Record<string, string[]>,
}));

vi.mock('../projects/index.js', () => ({
  orgSiblingProjects: async () => [
    { id: 'pa', slug: 'sidchat', name: 'Sidchat', issuePrefix: 'ISS' },
    { id: 'pb', slug: 'forge', name: 'Forge', issuePrefix: 'ISS' },
  ],
}));
vi.mock('../issues/index.js', () => ({
  listIssues: async (projectId: string, filters: { key: string }) => {
    const rows = (world.held[projectId] ?? []).includes(filters.key) ? [{ id: 'i' }] : [];
    return { ok: true, rows, total: rows.length, buckets: null };
  },
}));
vi.mock('../ecosystem/index.js', () => ({ visiblePeerProjects: async () => [] }));
vi.mock('../integrations/index.js', () => ({ findBindingWithConnectionById: async () => null }));
vi.mock('./grants.js', () => ({ readersOf: async () => 'team' }));

import { projectOfKey } from './ops-scope.js';

const room = { id: 'r1', projectId: 'pa', kind: 'support', bindingId: 'b' } as unknown as RoomRow;

describe('an issue key where followed projects share its prefix (ISS-2016)', () => {
  it('resolves to the one project that holds the key, with no project named', async () => {
    world.held = { pa: ['ISS-7'], pb: [] };
    const out = await projectOfKey(room, 'ISS-7', undefined);
    expect(out.ok && out.value.slug).toBe('sidchat');
    world.held = { pa: [], pb: ['ISS-7'] };
    const other = await projectOfKey(room, 'ISS-7', undefined);
    expect(other.ok && other.value.slug).toBe('forge');
  });

  it('refuses a key two followed projects hold, naming both and the project field', async () => {
    world.held = { pa: ['ISS-9'], pb: ['ISS-9'] };
    const out = await projectOfKey(room, 'ISS-9', undefined);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    const text = JSON.stringify(out.refusals);
    expect(text).toContain('sidchat');
    expect(text).toContain('forge');
    expect(text).toContain('`project`');
  });

  it('takes the named project and never the other', async () => {
    world.held = { pa: ['ISS-9'], pb: ['ISS-9'] };
    const out = await projectOfKey(room, 'ISS-9', 'forge');
    expect(out.ok && out.value.slug).toBe('forge');
  });
});
