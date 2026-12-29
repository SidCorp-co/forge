/**
 * FB-1649 (ISS-2286 c76): agreeing a requirement that has no current revision is refused naming the
 * next acts in order, propose then accept, and sends the reader to a person only where the project's
 * gate asks for one. Outside strict the master holds both acts.
 *
 * @direct-test-of packages/core/src/requirements/agree.ts
 * @direct-test-of packages/core/src/requirements/rules.ts
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { declareControls, underStrict } from '../helpers/project-controls.js';

let projectId = '';
let ownerId = '';
let owner = '';

beforeAll(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  owner = await userToken(ownerId);
  await declareControls(projectId, ownerId, { gates: { profile: 'standard' } });
}, 60_000);

async function agreeFreshDraft(): Promise<string> {
  const made = await api(owner, 'POST', `/api/projects/${projectId}/requirements`, {
    title: 'Reminders reach the nurse',
    reason: 'planted',
    criteria: [{ body: 'A nurse sees the reminder' }],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const r = await api(
    owner,
    'POST',
    `/api/projects/${projectId}/requirements/${made.body.key}/agree`,
    {
      revision: 1,
      reason: 'agreed for this test',
    },
  );
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  const refusals = (r.body.error as { refusals: { code: string; detail: string }[] }).refusals;
  const head = refusals.find((x) => x.code === 'REQUIREMENT_REVISION_NOT_CURRENT');
  expect(head, JSON.stringify(refusals)).toBeDefined();
  return head?.detail ?? '';
}

const acts =
  'propose its draft revision (`POST /api/projects/:id/requirements/:req/revisions/:n/propose`), then accept it with a reason (`POST /api/projects/:id/requirements/:req/revisions/:n/accept`), then agree it.';

describe('agreeing a requirement with no current revision', () => {
  it('outside strict, names propose then accept and says the master holds both', async () => {
    const detail = await agreeFreshDraft();
    expect(detail).toContain(acts);
    expect(detail).toContain('the master holds both acts');
    expect(detail).not.toMatch(/a person accepts|waits on a person/);
  });

  it('under strict, names the same acts and the person its gate asks to accept', async () => {
    const detail = await underStrict(projectId, ownerId, agreeFreshDraft);
    expect(detail).toContain(acts);
    for (const said of [
      'The accept waits on a person here',
      'requirements.approve',
      'approval_revisions',
    ])
      expect(detail).toContain(said);
    expect(detail).not.toContain('the master holds both acts');
  });
});
