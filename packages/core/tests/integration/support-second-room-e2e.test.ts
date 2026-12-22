import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { bindSecondRoom, type SecondRoom } from '../helpers/support-second-room.js';
import { refusalCodes } from '../helpers/support-world.js';

// ISS-2027 (REQ-140): a binding answers one group, so two rooms are two sibling projects' bindings, each
// answered by the same one turn loop. The fixture a test needing a second room binds, and what it holds.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let second: SecondRoom;

beforeAll(async () => {
  await w.openAgent();
  second = await bindSecondRoom(w);
}, 180_000);

afterAll(() => w.stop());

describe('a second room beside the first', () => {
  it('is answered by its own sibling project, and no room holds the other', async () => {
    expect(second.roomId).not.toBe('');
    const first = await w.rooms();
    expect(first.map((r) => r.rid)).toEqual([w.stand.rid]);
    const got = await api(w.owner, 'GET', `/api/projects/${second.projectId}/support/rooms`);
    expect((got.body.rooms as { rid: string }[]).map((r) => r.rid)).toEqual([w.stand.rid2]);
  });

  it('hands a message of the second group to a turn naming that room, and the first room none of it', async () => {
    const turns: { messages: { text: string }[] }[] = [];
    w.box.model = async (turn) => {
      turns.push(turn as never);
    };
    await w.stand.sayIn(w.stand.rid2, w.stand.bob, 'Hỏi phòng thứ hai: đơn 55 đâu rồi?');
    await expect
      .poll(() => turns.some((t) => t.messages.some((m) => m.text.includes('đơn 55'))), {
        timeout: 20_000,
      })
      .toBe(true);
    const mine = await w.actions(String((await w.rooms())[0]?.id));
    expect(JSON.stringify(mine)).not.toContain('đơn 55');
  });

  it('refuses a second binding of a group a room already answers, by name', async () => {
    await expect(bindSecondRoom(w, { rid: w.stand.rid })).rejects.toThrow(/ANSWERED|answered/i);
    expect(refusalCodes({})).toEqual([]);
  });
});
