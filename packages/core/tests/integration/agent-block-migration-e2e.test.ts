// @direct-test-of packages/core/drizzle/migrations/0758_the_agent_block_becomes_the_master_voice_and_owner_room_and_announce_are_gone.sql
// @direct-test-of packages/core/src/integrations/binding-target-types.ts
// @direct-test-of packages/core/src/integrations/rocketchat/schemas.ts
// @direct-test-of packages/core/src/integrations/rocketchat/types.ts

import { randomUUID } from 'node:crypto';
import { rocketchatBindingTargetShape } from '@forge/contracts/support-channel';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0758_the_agent_block_becomes_the_master_voice_and_owner_room_and_announce_are_gone';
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
const checks = [
  { name: 'morning-check', rid: 'G1', at: '01:30', ask: 'Read the dashboard and report.' },
];
const home = () => `p-${projectId.slice(0, 8)}`;

describe('0758: a room has one voice and the agent block is gone', () => {
  it('turns each agent binding into the voiced binding it stands for', async () => {
    const full = await binding('full', {
      rids: ['G1', 'G2'],
      agent: {
        product: 'SidCRM, the sales back office',
        persona: 'A support person who answers in plain, warm Vietnamese.',
        readers: 'users',
        answers: 'mentions',
        grants,
        rooms: { G2: { readers: 'team' } },
        limits: { messagesPerUserPerMinute: 5 },
        checks,
        ownerRoom: 'G2',
        announce: { releases: true },
        projects: ['sid-sso'],
      },
    });
    const plain = await binding('plain', { rids: ['G3'], agent: { readers: 'team', grants } });
    const beside = await binding('beside', {
      rids: ['G4'],
      agent: { readers: 'team' },
      masterVoice: { projects: ['a', 'b'], readers: 'team' },
    });
    const empty = await binding('null-block', { rids: ['G5'], agent: null });
    const untouched = await binding('voice-only', {
      rids: ['G6'],
      masterVoice: { projects: ['a'] },
    });

    await m.migrate();

    expect(await stored(full)).toEqual({
      config: {
        rids: ['G1', 'G2'],
        masterVoice: {
          projects: [home(), 'sid-sso'],
          readers: 'users',
          answers: 'mentions',
          grants,
          rooms: { G2: { readers: 'team' } },
          limits: { messagesPerUserPerMinute: 5 },
          checks,
        },
      },
      revision: 2,
    });
    expect(await stored(plain)).toEqual({
      config: { rids: ['G3'], masterVoice: { projects: [home()], readers: 'team', grants } },
      revision: 2,
    });
    expect(await stored(beside)).toEqual({
      config: { rids: ['G4'], masterVoice: { projects: ['a', 'b'], readers: 'team' } },
      revision: 2,
    });
    expect(await stored(empty)).toEqual({ config: { rids: ['G5'] }, revision: 2 });
    expect((await stored(untouched)).revision).toBe(1);
    for (const id of [full, plain, beside, empty]) {
      expect(target.safeParse((await stored(id)).config).success, id).toBe(true);
    }
  });

  it('aborts naming each binding it cannot represent, and changes none', async () => {
    const good = await binding('good', { rids: ['G1'], agent: { readers: 'team' } });
    const twoKinds = await binding('two-kinds', {
      rids: ['G2'],
      agent: { readers: 'team' },
      support: { readers: 'users' },
    });
    const notArray = await binding('projects-not-array', {
      rids: ['G3'],
      agent: { readers: 'team', projects: 'a' },
    });
    const narrower = await binding('narrower', {
      rids: ['G4'],
      agent: { projects: ['b'] },
      masterVoice: { projects: ['a'] },
    });
    const conflict = await binding('conflict', {
      rids: ['G5'],
      agent: { readers: 'users' },
      masterVoice: { projects: ['a'], readers: 'team' },
    });
    const strayRoom = await binding('stray-room', {
      rids: ['G6'],
      agent: { readers: 'team', rooms: { G9: { readers: 'team' } } },
    });
    const strayCheck = await binding('stray-check', {
      rids: ['G7'],
      agent: { readers: 'team', checks },
    });
    const alien = await binding('alien-key', {
      rids: ['G8'],
      agent: { readers: 'team', mystery: 1 },
    });
    const notObject = await binding('not-object', { rids: ['G9'], agent: 'on' });

    const failure = await failureOf(m.migrate());

    expect(failure).not.toBeNull();
    expect(failure).toContain(`binding ${twoKinds}`);
    expect(failure).toContain('names `support` or `operations` beside `agent`');
    expect(failure).toContain(`binding ${notArray}`);
    expect(failure).toContain('`agent.projects` is no array');
    expect(failure).toContain(`binding ${narrower}`);
    expect(failure).toContain('names a project `masterVoice.projects` does not');
    expect(failure).toContain(`binding ${conflict}`);
    expect(failure).toContain('`agent.readers` and `masterVoice.readers` hold different values');
    expect(failure).toContain(`binding ${strayRoom}`);
    expect(failure).toContain('`agent.rooms` names G9, no group in `rids`');
    expect(failure).toContain(`binding ${strayCheck}`);
    expect(failure).toContain('`agent.checks` morning-check name a group that is not in `rids`');
    expect(failure).toContain(`binding ${alien}`);
    expect(failure).toContain('`agent` holds mystery');
    expect(failure).toContain(`binding ${notObject}`);
    expect(failure).toContain('its `agent` is no object');
    expect(failure).not.toContain(`binding ${good}`);
    // nothing moved, the representable binding included
    expect(await stored(good)).toEqual({
      config: { rids: ['G1'], agent: { readers: 'team' } },
      revision: 1,
    });
  });
});
