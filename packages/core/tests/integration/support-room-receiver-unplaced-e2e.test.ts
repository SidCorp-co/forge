// @direct-test-of packages/core/src/support/health.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import { GrantedRoom } from '../helpers/support-grants-world.js';

// ISS-2111: the room health read, in the world support-room-health-e2e shares.

const g = new GrantedRoom();
const w = g.w;
let roomId = '';

beforeAll(async () => {
  await g.start();
  ({ roomId } = g);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-2111: a message the receiver failed to place is counted where the owner reads the room', () => {
  it('reads a room unhealthy with the count and cause of its unplaced messages, healthy once none is', async () => {
    const { insertAction } = await import('../../src/support/store.js');
    const [{ project_id: projectId } = { project_id: '' }] = await rows<{ project_id: string }>(
      sql`SELECT project_id FROM support_rooms WHERE id = ${roomId}::uuid`,
    );
    const failed = await insertAction({
      roomId,
      projectId,
      conversationId: null,
      thread: 'T-unplaced',
      deliveredAt: new Date(),
      kind: 'message_in',
      actorKind: 'member',
      actorKey: 'u-unplaced',
      actorLabel: 'Unplaced',
      tool: 'message_in',
      output: {
        receiver: {
          state: 'failed',
          attempt: 2,
          at: new Date().toISOString(),
          cause: 'no box free',
        },
      },
    });
    type Health = { causes: { code: string; detail: string }[] };
    const [sick] = await w.rooms();
    expect((sick?.health as Health | undefined)?.causes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RECEIVER_UNPLACED',
          detail: expect.stringContaining('no box free'),
        }),
      ]),
    );
    await rows(
      sql`UPDATE support_actions SET output = jsonb_set(output, '{receiver,state}', '"placed"') WHERE id = ${failed?.id}::uuid RETURNING id`,
    );
    expect(
      ((await w.rooms())[0]?.health as Health | undefined)?.causes.map((c) => c.code),
    ).not.toContain('RECEIVER_UNPLACED');
  });
});
