/**
 * ISS-2111 / ISS-2190: a wait the record answered is closed, except one a person has since followed up on:
 * that follow-up was answered by nobody, so the wait stays live and the result names it.
 *
 * @direct-test-of packages/core/src/conversations/wait-settle.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeLiveWaitsMatching } from '../../src/conversations/index.js';
import { db } from '../../src/db/client.js';
import {
  call,
  detail,
  room,
  say,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import type { Doc } from '../helpers/ecosystem-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

async function waitOn(key: string, text: string): Promise<{ id: string; message: string }> {
  const m = await say(w.groupA, { userId: w.ownerId }, text);
  const r = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
    message: m,
    acts: [{ act: 'open', kind: 'wait', statement: `Waiting on ${key} to land` }],
  });
  expect(r.status, detail(r)).toBe(201);
  return { id: String(((r.body.placed as Doc[])[0]?.node as Doc).id), message: m };
}

const stateOf = async (id: string) =>
  ((await db.execute(sql`SELECT state FROM conversation_nodes WHERE id = ${id}`)) as unknown as Array<{ state: string }>)[0]?.state;

describe('closing the waits a record answered', () => {
  it('closes a plain wait, and leaves one with a live follow-up open, naming it', async () => {
    const plain = await waitOn('ISS-9101', 'waiting for nine one zero one');
    const followed = await waitOn('ISS-9101', 'also waiting for nine one zero one');
    const detailMsg = await say(w.groupA, { userId: w.ownerId }, 'and please also check the second part');
    const att = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: detailMsg,
      acts: [{ act: 'attach', node: followed.id, kind: 'question', statement: 'Asks whether the second part is covered too' }],
    });
    expect(att.status, detail(att)).toBe(201);

    const out = await closeLiveWaitsMatching(w.project, '\\mISS-9101\\M', () => true);
    expect(out.closed).toEqual([plain.id]);
    expect(out.keptForFollowUp).toEqual([followed.id]);
    expect(await stateOf(plain.id)).toBe('closed');
    expect(['open', 'waiting']).toContain(await stateOf(followed.id));
  });
});
