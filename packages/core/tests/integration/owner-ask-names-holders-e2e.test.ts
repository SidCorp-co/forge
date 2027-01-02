/**
 * ISS-2284 c98 (FB-1806, REQ-129 BC-2): a question an agent puts to the owner for an account or a
 * human step a recorded holder has is taken, and its answer names that holder and how to ask them.
 *
 * @direct-test-of packages/core/src/questions/ask.ts
 * @direct-test-of packages/core/src/capabilities/holders-said.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { baboAccountOf } from '../../src/assistant/babo-account.js';
import { askAs } from '../../src/questions/ask.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestRequirement,
  createTestUser,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import { seedProjectDocument } from '../helpers/release-world.js';

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(closeWorld);

const HOLDER = {
  kind: 'account' as const,
  who: 'Hanh, the EPOD ops lead',
  what: 'the EPOD Orvio test account',
  ask: 'the #epod-ops room',
};

async function askOwner(holders: (typeof HOLDER)[], prompt: string) {
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id);
  await addProjectMember(project.id, owner.id, 'owner');
  await declareControls(project.id, owner.id, { gates: { profile: 'strict' } });
  await seedProjectDocument(project.id, owner.id, {
    environments: {},
    ...(holders.length ? { extra: { holders } } : {}),
  });
  return askAs({
    userId: await baboAccountOf(project.id),
    agency: 'agent',
    projectId: project.id,
    serious: true,
    prompt,
    blockerKind: 'human',
    answer: { shape: 'free_text', needed: 'the result of the sign-up check' },
    about: { requirement: (await createTestRequirement(project.id, 1, 'Sign-up')).key },
  });
}

const EPOD =
  'Can you run the sign-up check with the Orvio test account on EPOD and tell me what it shows?';

describe('an ask of the owner for what a recorded holder has (ISS-2284 c98)', () => {
  it('is taken, and its answer names the holder, how to ask them, and that the owner comes after', async () => {
    const asked = (await askOwner([HOLDER], EPOD)) as { id: string; holders?: { say: string } };
    expect(asked?.id).toBeTruthy();
    expect(asked.holders?.say).toContain('Hanh, the EPOD ops lead');
    expect(asked.holders?.say).toContain('the #epod-ops room');
    expect(asked.holders?.say).toContain(`/api/questions/${asked.id}/void`);
    expect(asked.holders?.say).toContain("the owner's own only where no recorded holder has it");
  });

  it('names nobody where no holder is recorded, or none has what is asked', async () => {
    expect((await askOwner([], EPOD)) as object).not.toHaveProperty('holders');
    const other = await askOwner([HOLDER], 'May I drop the old export job?');
    expect(other as object).not.toHaveProperty('holders');
  });
});
