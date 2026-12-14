/**
 * ISS-1817 (c2): the 12-13 shape, a room agent's case ask about pending work that names neither `waitOn`
 * nor `followUpAt`, is planted through the room agent's own act and read from the record. The case waits
 * on the master and the master's owed read (`cases/owed.ts:casesOwedMaster`) counts it, so a master is
 * placed for it; an ask that names an owner wait or a follow-up keeps what it named.
 *
 * A say into an EXISTING case is not given this default: with no wait, resolve or follow-up it adds to
 * the log and moves nothing, by the case's own rule (`cases/rules.ts:sayMove`), and no `wait` move
 * exists without a `waitOn`.
 *
 * @direct-test-of packages/core/src/support/case-act.ts
 * @direct-test-of packages/core/src/cases/owed.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { casesOwedMaster } from '../../src/cases/index.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind({ product: 'HR desk', readers: 'team', grants: { abilities: ['file_items'] } });
}, 120_000);

afterAll(() => w.stop());

type Out = Record<string, unknown>;

async function ask(
  text: string,
  title: string,
  more: Record<string, unknown> = {},
): Promise<string> {
  await w.settleWarm();
  let opened: string | null = null;
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (typeof m.from === 'string' || opened || !m.text.includes(text)) continue;
      const out = (await act({
        action: 'case_say',
        thread: m.thread,
        title,
        body: 'When are the next rounds of the workbench cut?',
        ...more,
      })) as Out;
      const value = (out.structuredContent ?? out) as { id?: string };
      expect(value.id, JSON.stringify(out)).toBeTruthy();
      opened = String(value.id);
    }
  };
  await chat.say(chat.alice, text);
  await expect.poll(() => opened, { timeout: 20_000 }).not.toBeNull();
  await w.settleWarm();
  return opened as unknown as string;
}

const stateOf = async (id: string) =>
  (
    await rows<{ state: string; waiting_on_role: string | null; follow_up_at: string | null }>(
      sql`SELECT state, waiting_on_role, follow_up_at FROM cases WHERE id = ${id}::uuid`,
    )
  )[0];

describe('a room agent case ask with no waitOn puts a master in place (ISS-1817)', () => {
  it('waits on the master and is counted as owed to it', async () => {
    const id = await ask('Khi nào cắt đợt 3 và 4?', 'Rounds 3 and 4');
    expect(await stateOf(id)).toMatchObject({ state: 'waiting', waiting_on_role: 'master' });
    expect(await casesOwedMaster(w.projectId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, why: 'waiting' })]),
    );
  });

  it('keeps an owner wait the agent named, owed to no master', async () => {
    const id = await ask('Đợt 5 có làm không?', 'Round 5', {
      waitOn: { role: 'owner' },
      options: [{ label: 'Do it now' }, { label: 'Leave it' }],
      recommendation: 'Do it now',
    });
    expect(await stateOf(id)).toMatchObject({ state: 'waiting', waiting_on_role: 'owner' });
    expect((await casesOwedMaster(w.projectId)).map((c) => c.id)).not.toContain(id);
  });

  it('keeps a follow-up the agent set, with no master wait beside it', async () => {
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    const id = await ask('Đợt 6 khi nào?', 'Round 6', { followUpAt: at });
    const s = await stateOf(id);
    expect(s?.state).toBe('open');
    expect(s?.waiting_on_role).toBeNull();
    expect(s?.follow_up_at).not.toBeNull();
  });
});
