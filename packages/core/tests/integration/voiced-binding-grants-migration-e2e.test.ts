// @direct-test-of packages/core/drizzle/migrations/0740_a_voiced_binding_holds_its_own_grants_and_no_room_agent_block.sql
/**
 * Migration 0740, run by drizzle's own migrator over the bindings a deploy can find (ISS-1885, owner
 * ruling: legacy deleted). A binding naming `masterVoice` beside the `agent` block it held before its
 * conversion has the block's `grants`, `readers` and `answers` moved onto the voice and the block
 * removed; a binding it cannot represent aborts the deploy naming its row, and changes nothing.
 */

import { randomUUID } from 'node:crypto';
import { rocketchatBindingTargetShape } from '@forge/contracts/support-channel';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0740_a_voiced_binding_holds_its_own_grants_and_no_room_agent_block';
const target = z.object(rocketchatBindingTargetShape);

let ground: MigrationGround;
let m: MigrationDb;
let projectId: string;
let connectionId: string;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

beforeEach(async () => {
  m = await ground.fresh();
  const userId = randomUUID();
  const orgId = randomUUID();
  projectId = randomUUID();
  connectionId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, ${`p-${projectId.slice(0, 8)}`}, 'P', ${orgId}, ${userId})`;
  await m.sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config) VALUES (${connectionId}, 'user', ${userId}, 'rocketchat', ${m.sql.json({ serverUrl: 'https://chat.example.test' })})`;
});

afterEach(async () => {
  await m.drop();
});

async function binding(label: string, config: Record<string, unknown>): Promise<string> {
  const [row] = await m.sql<{ id: string }[]>`
    INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
    VALUES (${projectId}, ${connectionId}, 'rocketchat', 'service', ${m.sql.json(config as never)}, ${label})
    RETURNING id`;
  return String(row?.id);
}

async function stored(id: string): Promise<{ config: Record<string, unknown>; revision: number }> {
  const [row] = await m.sql<{ config: Record<string, unknown>; revision: number }[]>`
    SELECT config, revision FROM integration_bindings WHERE id = ${id}`;
  if (!row) throw new Error(`binding ${id} is gone`);
  return row;
}

const grants = { abilities: [], owner: 'u-owner', confirmers: ['tung'] };

describe('0740: a voiced binding holds its own grants and no room agent block', () => {
  it('moves grants, readers, answers and rooms onto the voice and removes the agent block', async () => {
    const both = await binding('both', {
      rids: ['G1'],
      masterVoice: { projects: ['sid-growth'] },
      agent: {
        product: 'SidCRM, the sales back office',
        persona: 'A support person who answers in plain, warm Vietnamese.',
        readers: 'users',
        answers: 'mentions',
        grants,
        rooms: { G1: { readers: 'team' } },
      },
    });
    const voiceOnly = await binding('voice-only', {
      rids: ['G2'],
      masterVoice: { projects: ['a'] },
    });
    const agentOnly = await binding('agent-only', {
      rids: ['G3'],
      agent: { readers: 'team', grants },
    });
    const sameValue = await binding('same', {
      rids: ['G4'],
      masterVoice: { projects: ['a'], grants },
      agent: { grants },
    });

    await m.migrate();

    const moved = await stored(both);
    expect(moved).toEqual({
      config: {
        rids: ['G1'],
        masterVoice: {
          projects: ['sid-growth'],
          readers: 'users',
          answers: 'mentions',
          grants,
          rooms: { G1: { readers: 'team' } },
        },
      },
      revision: 2,
    });
    expect(target.safeParse(moved.config).success).toBe(true);
    expect((await stored(sameValue)).config).toEqual({
      rids: ['G4'],
      masterVoice: { projects: ['a'], grants },
    });
    // a binding with no voice, or no agent block, is not written
    expect(await stored(voiceOnly)).toEqual({
      config: { rids: ['G2'], masterVoice: { projects: ['a'] } },
      revision: 1,
    });
    expect(await stored(agentOnly)).toEqual({
      config: { rids: ['G3'], agent: { readers: 'team', grants } },
      revision: 1,
    });
  });

  it('aborts naming each binding it cannot represent, and changes none', async () => {
    const good = await binding('good', {
      rids: ['G1'],
      masterVoice: { projects: ['a'] },
      agent: { grants },
    });
    const rooms = await binding('rooms', {
      rids: ['G5'],
      masterVoice: { projects: ['a'] },
      agent: { grants, ownerRoom: 'G5', checks: [] },
    });
    const conflict = await binding('conflict', {
      rids: ['G6'],
      masterVoice: { projects: ['a'], readers: 'team' },
      agent: { readers: 'users' },
    });
    const projects = await binding('projects', {
      rids: ['G7'],
      masterVoice: { projects: ['a'] },
      agent: { projects: ['b'] },
    });

    const failure = await m.migrate().then(
      () => null,
      (e: unknown) => String((e as Error)?.cause ?? e) + String((e as Error)?.message ?? ''),
    );

    expect(failure).not.toBeNull();
    expect(failure).toContain(`binding ${rooms}`);
    expect(failure).toContain('`agent` holds checks, ownerRoom');
    expect(failure).toContain(`binding ${conflict}`);
    expect(failure).toContain('`agent.readers` and `masterVoice.readers` hold different values');
    expect(failure).toContain(`binding ${projects}`);
    expect(failure).not.toContain(`binding ${good}`);
    // nothing moved, the representable binding included
    expect((await stored(good)).revision).toBe(1);
    expect((await stored(good)).config).toHaveProperty('agent');
    expect((await stored(rooms)).revision).toBe(1);
  });
});
