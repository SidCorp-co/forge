/**
 * @direct-test-of packages/core/src/assistant/babo-account.ts
 * @direct-test-of packages/core/src/questions/ask.ts
 * @direct-test-of packages/core/src/questions/product-decider.ts
 * @direct-test-of packages/core/src/credentials/turn-credential.ts
 * @direct-test-of packages/core/src/db/schema-org-agent-accounts.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { baboAccountOf, mintBaboTurnCredential } from '../../src/assistant/babo-account.js';
import { resolveTurnAuthority } from '../../src/permissions/index.js';
import { askAs } from '../../src/questions/ask.js';
import { readOpenPersonQuestions } from '../../src/questions/index.js';
import { api } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestRequirement,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(closeWorld);

async function world() {
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id);
  await addProjectMember(project.id, owner.id, 'owner');
  return { owner, project };
}

async function requirementOf(projectId: string) {
  return (await createTestRequirement(projectId, 1, 'Export')).key;
}

async function authorityOf(userId: string, projectId: string) {
  const resolved = await resolveTurnAuthority({ userId, projectId, viaTokenId: null });
  if (!resolved.ok) throw new Error(resolved.refusal.message);
  return resolved.authority;
}

describe('a Babo turn writes as Babo (BC-4, BC-6)', () => {
  it('holds the token as the org Babo agent account, on behalf of the person it answers', async () => {
    const { owner, project } = await world();
    const credential = await mintBaboTurnCredential({
      authority: await authorityOf(owner.id, project.id),
      ttlMs: 60_000,
    });
    const baboId = await baboAccountOf(project.id);
    expect(credential.principal.userId).toBe(baboId);
    expect(credential.principal.userId).not.toBe(owner.id);
    expect(credential.principal.agency).toBe('agent');
    expect(credential.principal.onBehalfOf).toBe(owner.id);
    const [babo] = await rows<{ kind: string; display_name: string }>(
      sql`SELECT kind, display_name FROM users WHERE id = ${baboId}`,
    );
    expect(babo).toEqual({ kind: 'agent', display_name: 'Babo' });
    await credential.revoke();
  });

  it('shows Babo as the author of what the turn writes', async () => {
    const { owner, project } = await world();
    const issue = await createTestIssue(project.id, owner.id, 1, {
      status: 'open',
      createdAt: new Date(),
    });
    const credential = await mintBaboTurnCredential({
      authority: await authorityOf(owner.id, project.id),
      ttlMs: 60_000,
    });
    const made = await api(credential.token, 'POST', `/api/issues/${issue.id}/comments`, {
      body: 'Export is queued.',
      intent: 'note',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const authors = await rows<{ display_name: string }>(
      sql`SELECT u.display_name FROM comments c JOIN users u ON u.id = c.author_id
          WHERE c.issue_id = ${issue.id}`,
    );
    expect(authors).toEqual([{ display_name: 'Babo' }]);
    await credential.revoke();
  });

  it('is one account per organization, a member of each project it acts in', async () => {
    const { owner, project } = await world();
    const second = await createTestProject(owner.id, { orgId: project.orgId });
    await addProjectMember(second.id, owner.id, 'owner');
    const first = await baboAccountOf(project.id);
    expect(await baboAccountOf(second.id)).toBe(first);
    expect(await baboAccountOf(project.id)).toBe(first);
    const members = await rows<{ project_id: string }>(
      sql`SELECT project_id FROM project_members WHERE user_id = ${first}`,
    );
    expect(members.map((m) => m.project_id).sort()).toEqual([project.id, second.id].sort());
    const [counted] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM org_agent_accounts WHERE org_id = ${project.orgId}`,
    );
    expect(counted?.n).toBe(1);
    const other = await world();
    expect(await baboAccountOf(other.project.id)).not.toBe(first);
  });

  it('never writes where the person it answers could not: a viewer is handed the reads alone', async () => {
    const { owner, project } = await world();
    const viewer = await createTestUser({ verified: true });
    await addProjectMember(project.id, viewer.id, 'viewer');
    const credential = await mintBaboTurnCredential({
      authority: await authorityOf(viewer.id, project.id),
      ttlMs: 60_000,
    });
    expect(credential.principal.permissions.some((p) => p.endsWith(':write'))).toBe(false);
    expect(credential.principal.scopes).toEqual(['read']);
    expect(credential.principal.onBehalfOf).toBe(viewer.id);
    const writer = await mintBaboTurnCredential({
      authority: await authorityOf(owner.id, project.id),
      ttlMs: 60_000,
    });
    expect(writer.principal.permissions).toContain('issues:write');
    await credential.revoke();
    await writer.revoke();
  });
});

describe('an owner question goes through one representative per group (BC-6)', () => {
  const choice = (id: string, label: string) => ({
    id,
    label,
    authority: 'writer' as const,
    bindsTo: 'this_call' as const,
    executedBy: 'core' as const,
    fingerprint: 'babo-identity',
  });
  const dropOrKeep = {
    shape: 'choice' as const,
    options: [choice('drop', 'Drop it'), choice('keep', 'Keep it')],
    recommendedOptionId: 'drop',
  };
  const ask = async (userId: string, projectId: string, product: boolean) =>
    askAs({
      userId,
      agency: 'agent',
      projectId,
      product,
      serious: true,
      prompt: 'May I drop the old export?',
      blockerKind: 'human',
      // a product question offers its options with the one recommended (QUESTION_PRODUCT_NOT_A_QUESTION)
      answer: product ? dropOrKeep : { shape: 'free_text', needed: 'yes or no' },
      about: { requirement: await requirementOf(projectId) },
    });

  it("addresses an agent's ordinary question to the project owner and narrows nobody", async () => {
    const { owner, project } = await world();
    const admin = await createTestUser({ verified: true });
    await addProjectMember(project.id, admin.id, 'admin');
    await declareControls(project.id, owner.id, { gates: { profile: 'strict' } });
    const baboId = await baboAccountOf(project.id);
    const asked = await ask(baboId, project.id, false);
    const [row] = await rows<{ addressed: string | null; asked_of: string | null }>(
      sql`SELECT addressed_to_user_id AS addressed, asked_of_user_id AS asked_of FROM agent_questions WHERE id = ${asked?.id}`,
    );
    expect(row).toEqual({ addressed: owner.id, asked_of: null });
    const open = await readOpenPersonQuestions(project.id);
    const mine = open.find((q) => q.id === asked?.id);
    expect(mine?.askedOf).toBeNull();
    expect(mine?.addressedTo).toBe(owner.id);
  });

  it('keeps one representative for a product question: it narrows to them alone', async () => {
    const { owner, project } = await world();
    await declareControls(project.id, owner.id, { gates: { profile: 'strict' } });
    const baboId = await baboAccountOf(project.id);
    const asked = await ask(baboId, project.id, true);
    const [row] = await rows<{ addressed: string | null; asked_of: string | null }>(
      sql`SELECT addressed_to_user_id AS addressed, asked_of_user_id AS asked_of FROM agent_questions WHERE id = ${asked?.id}`,
    );
    expect(row).toEqual({ addressed: null, asked_of: owner.id });
  });

  it("names nobody when nobody holds the write, and a person's own question names nobody either", async () => {
    const { owner, project } = await world();
    const asked = await askAs({
      userId: owner.id,
      agency: 'human',
      projectId: project.id,
      prompt: 'Is this right?',
      blockerKind: 'human',
      answer: { shape: 'free_text', needed: 'yes or no' },
      about: { requirement: await requirementOf(project.id) },
    });
    const [row] = await rows<{ addressed: string | null }>(
      sql`SELECT addressed_to_user_id AS addressed FROM agent_questions WHERE id = ${asked?.id}`,
    );
    expect(row?.addressed).toBeNull();
  });
});
