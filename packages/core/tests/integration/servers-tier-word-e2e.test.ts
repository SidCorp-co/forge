// ISS-2418 c1, c2, c4 (1202's judge): a server order follows the tier policy like every other act.
// Under the starting policy a migration exec, a scale, a pod delete and a delete run at once; an
// order a project's own policy holds and a person then approves leaves its production act with who
// approved it; and a person's word recorded for the machine opens the order that waited for it.
// @direct-test-of packages/core/src/servers/approval.ts
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/exec-argv.ts
// @direct-test-of packages/core/src/project-config/tier-approvals.ts
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { productionActs } from '../../src/db/schema-production-acts.js';
import { keepTierApproval } from '../../src/project-config/index.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `rke2-${tag}`;
let projectId = '';
let owner = '';
let ownerId = '';
let agent = '';
let agentTokenId = '';

const base = () => `/api/projects/${projectId}/servers/commands`;
const ORDERS = {
  exec: { target: 'deployment/api', command: ['php', 'artisan', 'migrate', '--force'] },
  scale: { target: 'deployment/api', replicas: 2 },
  delete_pod: { target: 'deployment/api' },
  delete: { target: 'configmap/old-migrate' },
  restart: { target: 'deployment/api' },
} as const;
const order = async (action: keyof typeof ORDERS) => {
  const res = await api(agent, 'POST', base(), { server: machine, action, params: ORDERS[action] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.command as { id: string; state: string };
};
const actsOn = async (door: string) =>
  (await db.select().from(productionActs).where(eq(productionActs.projectId, projectId))).filter(
    (a) => a.door === door,
  );

beforeAll(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  owner = await userToken(ownerId);
  const bot = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, bot.id, 'member');
  const minted = await mintPat({
    userId: bot.id,
    name: `forge-master-${tag}`,
    scopes: ['read', 'write'],
    permissions: ['*'],
    projectIds: [projectId],
  });
  agent = minted.plaintext;
  agentTokenId = minted.row.id;
  const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: machine,
    approverIds: [ownerId],
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'prod',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
}, 120_000);

describe('c1: under the starting policy no server order waits for a person', () => {
  it('runs a migration exec, a scale, a pod delete and a delete on production at once, each recorded', async () => {
    for (const action of ['exec', 'scale', 'delete_pod', 'delete'] as const) {
      expect((await order(action)).state, action).toBe('approved');
      expect(await actsOn(`server.${action}`), action).toHaveLength(1);
    }
  });
});

describe('where the project’s own policy holds a production write', () => {
  beforeAll(async () => {
    const set = await setTierPolicy(owner, projectId, {
      allows: { production: { write: 'approval' } },
    });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  });

  it('c2: records a held order’s act when a person approves it, naming who approved and the orderer’s credential', async () => {
    const held = await order('scale');
    expect(held.state).toBe('waiting_approval');
    expect(await actsOn('server.scale')).toHaveLength(1);
    const approved = await api(owner, 'POST', `${base()}/${held.id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const acts = await actsOn('server.scale');
    expect(acts).toHaveLength(2);
    const act = acts.find((a) => (a.detail as Record<string, string>).command === held.id);
    expect(act).toMatchObject({ act: 'write', tier: 'production', tokenId: agentTokenId });
    expect(act?.detail).toMatchObject({ approvedBy: ownerId });
  });

  it('c4: a word on another kind of the same name opens no server order', async () => {
    await keepTierApproval({
      projectId,
      act: 'write',
      resource: { kind: 'variable', name: machine },
      approvedBy: ownerId,
      recordedBy: null,
      cited: { rid: 'ROOM', thread: 'm-var', message: 'm-var' },
    });
    expect((await order('delete_pod')).state).toBe('waiting_approval');
  });

  it('c4: a person’s word for the machine opens the same order that waited, recorded with the word', async () => {
    const waited = await order('restart');
    expect(waited.state).toBe('waiting_approval');
    await keepTierApproval({
      projectId,
      act: 'write',
      resource: { kind: 'server', name: machine },
      approvedBy: ownerId,
      recordedBy: null,
      cited: { rid: 'ROOM', thread: 'm-restart', message: 'm-restart' },
    });
    const again = await order('restart');
    expect(again).toMatchObject({ id: waited.id, state: 'approved' });
    const [act] = await actsOn('server.restart');
    expect(act?.detail).toMatchObject({ approvedBy: ownerId, message: 'm-restart' });
  });
});
