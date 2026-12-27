// @direct-test-of packages/core/src/integrations/deploy/coolify/circuit-breaker.ts
// @direct-test-of packages/core/src/integrations/store.ts
// ISS-2095 c8: a connection re-enabled after its breaker tripped reads closed once it is active again.
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Conn = { id: string; active: boolean; breakerOpenedAt: Date | null };
let conn: Conn | null = null;
const patches: unknown[] = [];

vi.mock('../../index.js', () => ({
  BREAKER_COOLDOWN_MS: 10 * 60_000,
  findBindingById: vi.fn(),
  recentOutboundDeliveries: vi.fn(),
  findConnectionById: async () => conn,
  updateConnection: async (_id: string, patch: unknown) => {
    patches.push(patch);
    return null;
  },
}));

const { maybeResetBreaker } = await import('./circuit-breaker.js');
const { updateConnection } =
  await vi.importActual<typeof import('../../store.js')>('../../store.js');

const tripped = new Date('2026-12-20T10:00:00Z');

beforeEach(() => {
  patches.length = 0;
});

describe('a re-enabled connection reads healthy (ISS-2095 c8)', () => {
  it('clears a breaker stamp a re-enabled connection still carries once a deploy succeeds', async () => {
    conn = { id: 'c1', active: true, breakerOpenedAt: tripped };
    await maybeResetBreaker('c1', 'a deploy was accepted');
    expect(patches).toEqual([{ active: true, breakerOpenedAt: null, breakerRecord: null }]);
  });

  it('leaves a healthy active connection alone, and resets one the breaker tripped', async () => {
    conn = { id: 'c1', active: true, breakerOpenedAt: null };
    await maybeResetBreaker('c1', 'a deploy was accepted');
    expect(patches).toEqual([]);
    conn = { id: 'c1', active: false, breakerOpenedAt: tripped };
    await maybeResetBreaker('c1', 'a deploy was accepted');
    expect(patches).toEqual([{ active: true, breakerOpenedAt: null, breakerRecord: null }]);
  });

  it('closes the breaker when a person re-enables the connection, and keeps it when one disables it', async () => {
    const sets: Record<string, unknown>[] = [];
    const exec = {
      update: () => ({
        set: (s: Record<string, unknown>) => {
          sets.push(s);
          return { where: () => ({ returning: async () => [] }) };
        },
      }),
    } as unknown as Parameters<typeof updateConnection>[2];
    await updateConnection('c1', { active: true }, exec);
    await updateConnection('c1', { active: false }, exec);
    expect(sets[0]).toMatchObject({ active: true, breakerOpenedAt: null });
    expect(sets[1]).not.toHaveProperty('breakerOpenedAt');
  });
});
