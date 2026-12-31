// ISS-2095 c29 (FB-1694) against real Postgres: the placed master decides a revision suggestion.
// @direct-test-of packages/core/src/suggestions/decide-gate.ts
// @direct-test-of packages/core/src/suggestions/service.ts

import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  makeAgreeReady,
} from '../helpers/factories.js';
import { underStrict } from '../helpers/project-controls.js';
import { placedMasterToken } from '../helpers/support-master.js';

let projectId = '';
let req = '';
let owner = '';
let master = '';
let plainAgent = '';
let ownerId = '';
const at = (path: string) => `/api/projects/${projectId}${path}`;

const KEPT = { code: 'BC-1', body: 'A saved board shows every card it had.' };

async function suggest(body: string): Promise<string> {
  const read = await api(owner, 'GET', at(`/requirements/${req}`));
  const res = await api(owner, 'POST', at('/suggestions'), {
    kind: 'revision_diff',
    requirement: req,
    baseRevision: (read.body.latestRevision as { revision: number }).revision,
    payload: { reason: 'a builder found the criterion too loose', criteria: [KEPT, { body }] },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body.suggestion as { id: string }).id;
}

beforeAll(async () => {
  const person = await createTestUser({ verified: true });
  const agent = await createTestUser({ kind: 'agent' });
  const other = await createTestUser({ kind: 'agent' });
  ownerId = person.id;
  projectId = (await createTestProject(person.id)).id;
  await addProjectMember(projectId, agent.id, 'member');
  await addProjectMember(projectId, other.id, 'member');
  owner = await userToken(person.id);
  master = await placedMasterToken(agent.id, projectId);
  plainAgent = await patToken(other.id, [projectId]);
  const made = await api(owner, 'POST', at('/requirements'), {
    title: 'The board keeps its cards',
    reason: 'the rule it states',
    criteria: [{ body: KEPT.body }],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  req = made.body.key as string;
  await api(owner, 'POST', at(`/requirements/${req}/revisions/1/propose`), {});
  const agreed = await api(owner, 'POST', at(`/requirements/${req}/revisions/1/accept`), {
    reason: 'BA review',
  });
  expect(agreed.status, JSON.stringify(agreed.body)).toBe(200);
}, 120_000);

describe("a builder's revision suggestion is the master's to decide outside strict (ISS-2095 c29)", () => {
  it('is accepted by the placed master, writing the proposed revision', async () => {
    const id = await suggest('A board opens in under a second.');
    const res = await api(master, 'POST', at(`/suggestions/${id}/accept`), {
      reason: 'the builder is right',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const read = await api(owner, 'GET', at(`/requirements/${req}`));
    expect(read.body.latestRevision).toEqual({ revision: 2, state: 'proposed' });
  });

  it('on the proposed revision, is accepted in place, still proposed, or rejected keeping its reason', async () => {
    const kept = await suggest('A board opens in under half a second.');
    const accepted = await api(master, 'POST', at(`/suggestions/${kept}/accept`), {
      reason: 'tighter is right',
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const read = await api(owner, 'GET', at(`/requirements/${req}`));
    expect(read.body.latestRevision).toEqual({ revision: 2, state: 'proposed' });
    const dropped = await suggest('A board opens in under a tenth of a second.');
    const res = await api(master, 'POST', at(`/suggestions/${dropped}/reject`), {
      reason: 'too strict for the phones it runs on',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).toContain('rejected');
  });

  it('refuses a member agent that is not the placed master, by name, saying who holds it', async () => {
    const id = await suggest('A board names its owner.');
    const res = await api(plainAgent, 'POST', at(`/suggestions/${id}/accept`), { reason: 'x' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('suggestions.approve');
  });
});

describe('a breakdown is rejected under the switch that accepts it (ISS-2402, ISS-2095 c65)', () => {
  async function breakdown(): Promise<string> {
    const made = await api(owner, 'POST', at('/requirements'), {
      title: 'The board shows its owner',
      reason: 'the rule it states',
      criteria: [{ body: KEPT.body }],
    });
    const key = made.body.key as string;
    await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
    await api(owner, 'POST', at(`/requirements/${key}/revisions/1/propose`), {});
    await api(owner, 'POST', at(`/requirements/${key}/revisions/1/accept`), { reason: 'BA' });
    await api(owner, 'POST', at(`/requirements/${key}/agree`), { revision: 1, reason: 'r1' });
    const res = await api(owner, 'POST', at('/suggestions'), {
      kind: 'breakdown',
      requirement: key,
      baseRevision: 1,
      payload: {
        issues: [
          {
            title: 'Save every card',
            criteria: [{ body: 'a reload shows every card', tracesTo: 'BC-1' }],
            complexity: 's',
            builds: null,
          },
        ],
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body.suggestion as { id: string }).id;
  }
  const reject = (id: string) =>
    api(master, 'POST', at(`/suggestions/${id}/reject`), { reason: 'one slice is missing' });

  it('by the placed master where the switch is off', async () => {
    const res = await reject(await breakdown());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('by nobody short of suggestions.approve on a strict project, refused by name', async () => {
    const id = await breakdown();
    const res = await underStrict(projectId, ownerId, () => reject(id));
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('rejecting a breakdown');
  });
});
