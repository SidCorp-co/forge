import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { openAsksQuery } from '../../src/support/owner-answer.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/owner-answer.ts
//
// ISS-2027: `ask_owner` is retired, so no ask is put to the owner in the technical channel any more;
// what a message there still runs is the read of a room's open asks, which migration 0674's rid
// index keeps off a table scan (debt 868356b3).

const w = new AgentWorld();
let DM = '';

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  DM = w.stand.rid3;
}, 120_000);

afterAll(() => w.stop());

describe('a room’s open asks are read through an index', () => {
  it('finds a room’s open asks through the rid index, in a custom plan and in the generic plan a prepared statement settles on', async () => {
    // debt 868356b3: every message in an operations room or a DM runs this read; without migration
    // 0674's index it reads support_actions end to end. Sequential scans are priced out, so a plan
    // with no usable index falls back to some other index or the scan and names no rid index.
    const q = openAsksQuery(DM).toSQL();
    const client = (db as unknown as { $client: postgres.Sql }).$client;
    // EXPLAIN takes no bound parameter whose type its inner statement implies, so the statement is
    // prepared with its types and executed with its values as literals
    const types = q.params.map(() => 'text').join(', ');
    const args = (q.params as string[]).map((v) => `'${v.replaceAll("'", "''")}'`).join(', ');
    const plans = await client.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      await tx.unsafe(`PREPARE open_asks_plan(${types}) AS ${q.sql}`);
      const planned = async (mode: string) => {
        await tx.unsafe(`SET LOCAL plan_cache_mode = ${mode}`);
        return JSON.stringify(
          await tx.unsafe(`EXPLAIN (FORMAT JSON) EXECUTE open_asks_plan(${args})`),
        );
      };
      const custom = await planned('force_custom_plan');
      const generic = await planned('force_generic_plan');
      await tx`DEALLOCATE open_asks_plan`;
      return { custom, generic };
    });
    expect(plans.custom).toContain('"Index Name":"support_actions_output_rid_idx"');
    expect(plans.generic).toContain('"Index Name":"support_actions_output_rid_idx"');
  });
});
