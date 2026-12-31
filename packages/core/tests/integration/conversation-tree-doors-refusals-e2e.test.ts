/**
 * @direct-test-of packages/core/src/conversations/tree-shared.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLocalSink,
  createToolset,
  type TreeToolDoor,
} from '../../../argument-tree/src/index.js';
import { UNKNOWN_ROOM, UNKNOWN_ROOM_CALLS } from '../../../argument-tree/tests/contract.js';
import { db } from '../../src/db/client.js';
import { conversationMessages } from '../../src/db/schema-conversations.js';
import {
  call,
  code,
  detail,
  room,
  say,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
beforeAll(async () => {
  w = await treeWorld();
}, 120_000);
afterAll(closeWorld);

describe('ISS-2137', () => {
  it('a decision names its person by the key the decisions read prints, and the bare id still works', async () => {
    const m = await say(
      w.groupA,
      { userId: w.ownerId },
      'we ship the autumn sale on Friday, no later',
    );
    const body = (decidedBy: string, subject: string) => ({
      decidedBy,
      subject,
      statement: 'The autumn sale ships on Friday at the latest',
      evidence: [m],
    });
    const printed = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(`user:${w.ownerId}`, 'Autumn sale ship day'),
    );
    expect(printed.status, detail(printed)).toBe(201);
    const read = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    const [d] = read.body.decisions as { decidedBy: string }[];
    const echoed = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(d?.decidedBy ?? '', 'Autumn sale ship day'),
    );
    expect(echoed.status, detail(echoed)).toBe(200);
    const stranger = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(`user:${randomUUID()}`, 'Another subject here'),
    );
    expect([stranger.status, code(stranger)]).toEqual([422, 'TREE_PERSON_UNKNOWN']);
    expect(detail(stranger)).toContain(`user:${w.ownerId}`);
  });

  it('a chat message id resolves to its transcript id, and an unknown one is refused by name', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'a message with a chat id');
    await db
      .update(conversationMessages)
      .set({ externalId: 'RDJAkAgNzqJNttd8b' })
      .where(eq(conversationMessages.id, m));
    const hit = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/message')}?externalId=RDJAkAgNzqJNttd8b`,
    );
    expect(hit.status, detail(hit)).toBe(200);
    expect((hit.body.messages as { id: string }[]).map((x) => x.id)).toEqual([m]);
    const miss = await call(w.ownerTok, 'GET', `${room(w.groupA, '/message')}?externalId=nope`);
    expect([miss.status, code(miss)]).toEqual([404, 'TREE_MESSAGE_UNKNOWN']);
    const bare = await call(w.ownerTok, 'GET', room(w.groupA, '/message'));
    expect([bare.status, code(bare)]).toEqual([400, 'BAD_REQUEST']);
  });
});

describe('ISS-2400 c4', () => {
  it('a room that does not exist is refused alike by Forge and the local store, at every door', async () => {
    const tools = createToolset(createLocalSink({ path: ':memory:' }));
    const at = (tail: string) => room(UNKNOWN_ROOM, tail);
    const { askId, node } = {
      askId: UNKNOWN_ROOM_CALLS.sent.askId,
      node: UNKNOWN_ROOM_CALLS.archive.node,
    };
    const rest: Record<Exclude<TreeToolDoor, 'analyse'>, ['GET' | 'POST', string]> = {
      place: ['POST', at('/place')],
      ask: ['POST', at('/asks')],
      sent: ['POST', at(`/asks/${askId}/sent`)],
      settle: ['POST', at(`/asks/${askId}/settle`)],
      decision: ['POST', at('/decisions')],
      branch: [
        'GET',
        `${at('/branch')}?message=${(UNKNOWN_ROOM_CALLS.branch.payload as { message: string }).message}`,
      ],
      precedents: ['GET', `${at('/precedents')}?kind=approval%20rule`],
      nodes: ['GET', at('/nodes')],
      asks: ['GET', at('/asks')],
      decisions: ['GET', at('/decisions')],
      unplaced: ['GET', at('/unplaced')],
      archive: ['POST', at(`/nodes/${node}/archive`)],
    };
    const said = (r: { status: number; body: Record<string, unknown> }) =>
      `${r.status} ${code(r)} ${(r.body.error as { refusals: { path: string }[] }).refusals[0]?.path}`;
    const forge: Record<string, string> = {};
    const local: Record<string, string> = {};
    for (const [door, [method, path]] of Object.entries(rest)) {
      const input = UNKNOWN_ROOM_CALLS[door as TreeToolDoor];
      forge[door] = said(
        await call(w.ownerTok, method, path, method === 'POST' ? input.payload : undefined),
      );
      const o = await tools.call(
        { conversation: UNKNOWN_ROOM, actor: 'agent' },
        { door: door as TreeToolDoor, ...input },
      );
      local[door] = o.ok ? '200 ok' : `404 ${o.refusals.map((x) => `${x.code} ${x.path}`).join()}`;
    }
    forge.message = said(await call(w.ownerTok, 'GET', `${at('/message')}?externalId=nope`));
    const one = '404 TREE_ROOM_UNKNOWN /conversation';
    expect(local).toEqual(Object.fromEntries(Object.keys(rest).map((d) => [d, one])));
    expect(forge).toEqual({ ...local, message: one });
  });
});
