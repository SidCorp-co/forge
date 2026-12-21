// @direct-test-of packages/core/drizzle/migrations/0755_a_room_has_one_voice_and_the_room_session_block_is_gone.sql
// @direct-test-of packages/core/src/integrations/binding-target-types.ts
// @direct-test-of packages/core/src/integrations/rocketchat/schemas.ts
// @direct-test-of packages/core/src/integrations/rocketchat/types.ts
/**
 * Migration 0755, run by drizzle's own migrator over the bindings a deploy can find (ISS-2027,
 * REQ-140 BC-3). A binding still carrying the retired `roomSession` block becomes the voiced binding
 * it stands for; a binding the voice cannot represent aborts the deploy naming its row and why, and
 * the representable bindings beside it are left as they were.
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

const TAG = '0755_a_room_has_one_voice_and_the_room_session_block_is_gone';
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

const failureOf = (run: Promise<void>) =>
  run.then(
    () => null,
    (e: unknown) => String((e as Error)?.cause ?? e) + String((e as Error)?.message ?? ''),
  );

const grants = { abilities: [], owner: 'u-owner', confirmers: ['tung'] };

describe('0755: a room has one voice and the roomSession block is gone', () => {
  it('turns each roomSession binding into the voiced binding it stands for', async () => {
    const plain = await binding('plain', {
      rids: ['G1'],
      roomSession: { projects: ['sid-growth', 'sid-sso'], unansweredMinutes: 10 },
    });
    const withAgent = await binding('agent', {
      rids: ['G2'],
      roomSession: { projects: ['sid-growth'] },
      agent: {
        product: 'SidCRM, the sales back office',
        persona: 'A support person who answers in plain, warm Vietnamese.',
        readers: 'users',
        answers: 'mentions',
        grants,
        rooms: { G2: { readers: 'team' } },
      },
    });
    const both = await binding('both', {
      rids: ['G3'],
      roomSession: { projects: ['a'] },
      masterVoice: { projects: ['a', 'b'], readers: 'team' },
    });
    const empty = await binding('null-block', { rids: ['G4'], roomSession: null });
    const untouched = await binding('voice-only', {
      rids: ['G5'],
      masterVoice: { projects: ['a'] },
    });
    const oldBabo = await binding('old-babo', { rids: ['G6'], agent: { readers: 'team', grants } });

    await m.migrate();

    expect(await stored(plain)).toEqual({
      config: { rids: ['G1'], masterVoice: { projects: ['sid-growth', 'sid-sso'] } },
      revision: 2,
    });
    expect(await stored(withAgent)).toEqual({
      config: {
        rids: ['G2'],
        masterVoice: {
          projects: ['sid-growth'],
          readers: 'users',
          answers: 'mentions',
          grants,
          rooms: { G2: { readers: 'team' } },
        },
      },
      revision: 2,
    });
    expect(await stored(both)).toEqual({
      config: { rids: ['G3'], masterVoice: { projects: ['a', 'b'], readers: 'team' } },
      revision: 2,
    });
    expect(await stored(empty)).toEqual({ config: { rids: ['G4'] }, revision: 2 });
    // a binding with no roomSession is not written
    expect((await stored(untouched)).revision).toBe(1);
    expect(await stored(oldBabo)).toEqual({
      config: { rids: ['G6'], agent: { readers: 'team', grants } },
      revision: 1,
    });
    for (const id of [plain, withAgent, both, empty]) {
      expect(target.safeParse((await stored(id)).config).success, id).toBe(true);
    }
  });

  it('aborts naming each binding it cannot represent, and changes none', async () => {
    const good = await binding('good', { rids: ['G1'], roomSession: { projects: ['a'] } });
    const delegating = await binding('delegating', {
      rids: ['G2'],
      roomSession: {
        projects: ['a'],
        delegation: { acts: ['dispatch'], note: 'approved by the owner on 2026-12-10' },
      },
    });
    const wait = await binding('wait', {
      rids: ['G3'],
      roomSession: { projects: ['a'], unansweredMinutes: 30 },
    });
    const narrower = await binding('narrower', {
      rids: ['G4'],
      roomSession: { projects: ['a', 'b'] },
      masterVoice: { projects: ['a'] },
    });
    const strayAgent = await binding('stray-agent', {
      rids: ['G5'],
      roomSession: { projects: ['a'] },
      agent: { grants, ownerRoom: 'G5', checks: [] },
    });
    const conflict = await binding('conflict', {
      rids: ['G6'],
      roomSession: { projects: ['a'] },
      masterVoice: { projects: ['a'], readers: 'team' },
      agent: { readers: 'users' },
    });
    const noProjects = await binding('no-projects', {
      rids: ['G7'],
      roomSession: { projects: [] },
    });

    const failure = await failureOf(m.migrate());

    expect(failure).not.toBeNull();
    expect(failure).toContain(`binding ${delegating}`);
    expect(failure).toContain('`roomSession` holds delegation');
    expect(failure).toContain(`binding ${wait}`);
    expect(failure).toContain('`roomSession.unansweredMinutes` is 30');
    expect(failure).toContain(`binding ${narrower}`);
    expect(failure).toContain('names a project `masterVoice.projects` does not');
    expect(failure).toContain(`binding ${strayAgent}`);
    expect(failure).toContain('`agent` holds checks, ownerRoom');
    expect(failure).toContain(`binding ${conflict}`);
    expect(failure).toContain('`agent.readers` and `masterVoice.readers` hold different values');
    expect(failure).toContain(`binding ${noProjects}`);
    expect(failure).not.toContain(`binding ${good}`);
    // nothing moved, the representable binding included
    expect(await stored(good)).toEqual({
      config: { rids: ['G1'], roomSession: { projects: ['a'] } },
      revision: 1,
    });
    expect((await stored(delegating)).revision).toBe(1);
  });
});
