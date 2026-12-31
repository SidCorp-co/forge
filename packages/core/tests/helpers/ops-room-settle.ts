import { settleOutbox } from './ecosystem-world.js';
import type { SessionBox } from './support-world.js';

/** Every room's session warmed and resting resident, with no turn running on the box. */
export async function settleWarm(
  box: SessionBox,
  rooms: () => Promise<Record<string, unknown>[]>,
  ms = 30_000,
): Promise<void> {
  const { warmColdRooms } = await import('../../src/support/index.js');
  const until = Date.now() + ms;
  let quiet = 0;
  while (quiet < 3) {
    if (Date.now() > until) throw new Error(`the rooms were still warming after ${ms}ms`);
    await box.beat();
    await settleOutbox();
    await warmColdRooms();
    const all = await rooms();
    const settled =
      all.length === 3 &&
      all.every((r) => r.resident === true && r.sessionStatus === 'completed') &&
      box.idle();
    quiet = settled ? quiet + 1 : 0;
    await new Promise((r) => setTimeout(r, 100));
  }
}
