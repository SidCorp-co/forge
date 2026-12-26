// @direct-test-of packages/core/src/support/process-words.ts
// @direct-test-of packages/core/src/support/reply-patterns.ts
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({ readers: 'users', recorded: [] as unknown[] }));
vi.mock('./grants.js', () => ({ readersOf: async () => world.readers }));
vi.mock('./store.js', () => ({
  insertAction: async (row: unknown) => {
    world.recorded.push(row);
    return row;
  },
}));

const { processWordRefusal } = await import('./process-words.js');
const replies = JSON.parse(
  readFileSync(new URL('../../tests/fixtures/capacity-replies.json', import.meta.url), 'utf8'),
) as { refused: string[]; passed: string[] };

const room = { id: 'r-1', projectId: 'p-1' } as unknown as RoomRow;
const refuse = (text: string, tool = 'reply') => processWordRefusal(room, null, 'T1', text, tool);

beforeEach(() => {
  world.readers = 'users';
  world.recorded = [];
});

describe('ISS-1717 c11 (ruling 3): no capacity or configuration talk in a client room', () => {
  it.each(replies.refused)(
    'refuses %j by name with its passing form, posting nothing',
    async (text) => {
      const out = await refuse(text);
      expect(out?.ok).toBe(false);
      const said = JSON.stringify(out);
      expect(said).toContain('SUPPORT_PROCESS_WORD');
      expect(said).toContain("capacity or the room's configuration");
      expect(said).toContain('technical thread');
      expect(world.recorded).toHaveLength(1);
    },
  );

  it('lets the same words through in a team room and on another tool', async () => {
    expect(await refuse('The rate limit is 30 a minute.', 'note')).toBeNull();
    world.readers = 'team';
    expect(await refuse('The rate limit is 30 a minute.')).toBeNull();
    expect(world.recorded).toEqual([]);
  });

  it.each(replies.passed)('lets a product setting through: %j', async (text) => {
    expect(await refuse(text)).toBeNull();
  });
});
