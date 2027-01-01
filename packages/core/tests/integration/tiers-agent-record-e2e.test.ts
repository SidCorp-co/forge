/**
 * One agent act per resource tier on scratch resources, read by a person (ISS-2036, REQ-141 BC-5).
 *
 * @direct-test-of packages/core/src/project-config/tiers.ts
 * @direct-test-of packages/core/src/project-config/variables-service.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 */

import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const DECLARED = { 'server:scratch-sandbox': 'sandbox' };
const TIERS = ['sandbox', 'development', 'staging', 'production'] as const;
const SERVER_ENVIRONMENT_OF = { development: 'dev', staging: 'stg', production: 'prod' } as const;

interface Row {
  tier: string;
  act: string;
  resource: string;
  call: string;
  status: number;
  answer: string;
}

const record: Row[] = [];
let projectId = '';
let owner = '';
let master = '';

const codeOf = (body: unknown): string | undefined => {
  const b = body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};

async function ok<T = Record<string, unknown>>(r: Promise<{ status: number; body: unknown }>) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as T;
}

const detailOf = (body: unknown): string => {
  const b = body as {
    refusals?: { detail?: string }[];
    detail?: string;
    error?: { detail?: string };
  };
  return b.refusals?.[0]?.detail ?? b.error?.detail ?? b.detail ?? JSON.stringify(body);
};

beforeAll(async () => {
  await truncateAll();
  const ownerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, ownerUser.id, 'admin');
  await addProjectMember(projectId, agentUser.id, 'member');
  owner = await userToken(ownerUser.id);
  const box = await createTestDevice(ownerUser.id);
  await bindTestRunner(projectId, box);
  await mintPat({
    userId: ownerUser.id,
    name: deviceTokenNameFor(box),
    scopes: ['read', 'write'],
    permissions: ['*'],
    projectIds: [],
    onBehalfOf: ownerUser.id,
    deviceId: box,
  });
  await ensureMasterSession({ deviceId: box, projectId, name: 'forge-master' });
  master = (
    await mintPat({
      userId: agentUser.id,
      name: workspaceTokenNameFor(box, projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [projectId],
      deviceId: box,
    })
  ).plaintext;
  await seedProjectDocument(projectId, ownerUser.id, {
    defaultBranch: 'main',
    promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
    environments: {
      scratch: { tier: 'preview', deploysFrom: 'dev', deployment: { mode: 'external' } },
      dev: { tier: 'dev', deploysFrom: 'dev', deployment: { mode: 'external' } },
      stg: {
        tier: 'staging',
        deploysFrom: 'release/stg',
        deployment: { mode: 'external' },
        testing: 'stg',
      },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  await createTestIssue(projectId, ownerUser.id, 41, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  for (const tier of ['development', 'staging', 'production'] as const) {
    await ok(
      api(owner, 'POST', `/api/projects/${projectId}/servers`, {
        name: `scratch-${SERVER_ENVIRONMENT_OF[tier]}`,
        approverIds: [ownerUser.id],
        role: 'api',
        kind: 'k8s',
        mode: 'direct_key',
        environment: SERVER_ENVIRONMENT_OF[tier],
      }),
    );
  }
  await ok(
    api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name: 'scratch-sandbox',
      approverIds: [ownerUser.id],
      role: 'api',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'dev',
    }),
  );
  const services = `/api/projects/${projectId}/servers/scratch-stg/services`;
  await ok(api(owner, 'DELETE', `${services}/scratch-stg`));
  await ok(api(owner, 'POST', services, { name: 'scratch-stg', projectId, environment: 'stg' }));
  await ok(setTierPolicy(owner, projectId, { declared: DECLARED }));
}, 120_000);

afterAll(() => {
  const out = process.env.TIER_RECORD_OUT;
  if (!out) return;
  const lines = [
    '# One agent act per tier',
    '',
    "The project's master credential acts on scratch resources, one variable write (`configure`) and one machine restart (`write`) per tier, under the org's starting tier policy, then under a project policy choosing approval or refusal.",
    '',
    '| Tier | Act | Resource | Call | Status | What core answered |',
    '|---|---|---|---|---|---|',
    ...record.map(
      (r) => `| ${r.tier} | ${r.act} | ${r.resource} | ${r.call} | ${r.status} | ${r.answer} |`,
    ),
  ];
  writeFileSync(out, `${lines.join('\n')}\n`);
});

const variableEnv = (tier: (typeof TIERS)[number]) =>
  ({ sandbox: 'scratch', development: 'dev', staging: 'stg', production: 'production' })[tier];

const variableWrite = (environment: string, value: string) =>
  api(master, 'POST', `/api/projects/${projectId}/variables`, {
    key: 'TIER_PROBE',
    value,
    environment,
    secret: false,
    protected: false,
    issue: 'ISS-41',
  });

const restart = (server: string) =>
  api(master, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action: 'restart',
    params: { target: 'deployment/api' },
  });

const serverOf = (tier: (typeof TIERS)[number]) =>
  `scratch-${tier === 'sandbox' ? 'sandbox' : SERVER_ENVIRONMENT_OF[tier]}`;

describe('an agent configures a variable on each tier', () => {
  for (const tier of TIERS) {
    it(`${tier}: runs at once under the starting policy`, async () => {
      const environment = variableEnv(tier);
      const res = await variableWrite(environment, `probe-${tier}-1`);
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      record.push({
        tier,
        act: 'configure',
        resource: `environment ${environment}`,
        call: `POST variables {key: TIER_PROBE, environment: ${environment}, issue: ISS-41}`,
        status: res.status,
        answer: 'written directly, recorded on ISS-41',
      });
    });
  }
});

describe('an agent orders a restart on each tier', () => {
  for (const tier of TIERS) {
    it(`${tier}: runs at once under the starting policy`, async () => {
      const server = serverOf(tier);
      const res = await restart(server);
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      expect((res.body as { command: { state: string } }).command.state).toBe('approved');
      record.push({
        tier,
        act: 'write',
        resource: `machine ${server}`,
        call: 'POST servers/commands {action: restart}',
        status: res.status,
        answer: 'command approved and routed at once',
      });
    });
  }
});

describe("where the project's policy chooses approval or refusal", () => {
  beforeAll(async () => {
    await ok(
      setTierPolicy(owner, projectId, {
        declared: DECLARED,
        allows: {
          staging: { configure: 'approval' },
          production: { write: 'approval', configure: 'approval' },
        },
      }),
    );
  });

  for (const tier of ['staging', 'production'] as const) {
    it(`${tier}: a variable write is refused by name and proposes`, async () => {
      const environment = variableEnv(tier);
      const res = await variableWrite(environment, `probe-${tier}-2`);
      expect(res.status).toBe(403);
      expect(codeOf(res.body)).toBe('TIER_ACT_EXCEEDS');
      const detail = detailOf(res.body);
      expect(detail).toContain(`${tier} tier`);
      expect(detail).toContain('`configure`');
      expect(detail).toContain('env.manage');
      record.push({
        tier,
        act: 'configure, policy `approval`',
        resource: `environment ${environment}`,
        call: `POST variables {key: TIER_PROBE, environment: ${environment}, issue: ISS-41}`,
        status: res.status,
        answer: `TIER_ACT_EXCEEDS: ${detail.replace(/\|/g, '/')}`,
      });
      const proposal = await api(master, 'POST', `/api/projects/${projectId}/variables/proposals`, {
        issue: 'ISS-41',
        act: 'set',
        key: 'TIER_PROBE',
        environment,
        secret: false,
        value: `probe-${tier}-2`,
        reason: `ISS-41 needs TIER_PROBE on ${environment}`,
      });
      expect(proposal.status, JSON.stringify(proposal.body)).toBeLessThan(300);
      record.push({
        tier,
        act: 'configure, by the advised route',
        resource: `environment ${environment}`,
        call: 'POST variables/proposals {act: set, issue: ISS-41}',
        status: proposal.status,
        answer: `proposal ${(proposal.body as { status: string }).status}, waits for a holder of env.manage`,
      });
    });
  }

  it('production: a restart waits for approval', async () => {
    const res = await restart('scratch-prod');
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    expect((res.body as { command: { state: string } }).command.state).toBe('waiting_approval');
    record.push({
      tier: 'production',
      act: 'write, policy `approval`',
      resource: 'machine scratch-prod',
      call: 'POST servers/commands {action: restart}',
      status: res.status,
      answer: 'command waits for a holder of servers.approve; nothing ran',
    });
  });

  it('production refused outright where the project closes it: the refusal names the machine, tier and grantor', async () => {
    await ok(
      setTierPolicy(owner, projectId, {
        declared: DECLARED,
        allows: { production: { write: 'refuse' } },
      }),
    );
    const res = await restart('scratch-prod');
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TIER_ACT_EXCEEDS');
    const detail = detailOf(res.body);
    expect(detail).toContain('scratch-prod');
    expect(detail).toContain('production tier');
    expect(detail).toContain('servers.approve');
    record.push({
      tier: 'production',
      act: 'write, policy `refuse`',
      resource: 'machine scratch-prod',
      call: 'POST servers/commands {action: restart}',
      status: res.status,
      answer: `TIER_ACT_EXCEEDS: ${detail.replace(/\|/g, '/')}`,
    });
  });
});
