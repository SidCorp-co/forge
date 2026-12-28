import { describe, expect, it, vi } from 'vitest';
import { forgeRequirementsMcpTool } from './requirements-tool.js';

const PROJECT = '00000000-0000-4000-8000-000000000001';

// a signed-in stranger: no role and no grant on the project the call names
vi.mock('../lib/authz.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/authz.js')>()),
  loadProjectAccess: async (projectId: string) => ({ projectId, role: null, grants: [] }),
}));

const looked = vi.hoisted(() => ({ designs: 0 }));
vi.mock('../requirements/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../requirements/index.js')>()),
  designIdNamed: async () => {
    looked.designs += 1;
    throw new Error('NOT_FOUND: the design lookup answered before the grant check');
  },
}));
// create resolves its designs through this, inside draftRequirement
vi.mock('../requirements/issue-links.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../requirements/issue-links.js')>()),
  designIdsOf: async (_projectId: string, names: readonly string[]) => {
    looked.designs += 1;
    return { ok: false, missing: [...names], withdrawn: [] };
  },
}));

const tool = forgeRequirementsMcpTool({
  principal: {
    kind: 'pat',
    userId: 'stranger',
    tokenId: 't',
    permissions: null,
    scopes: ['write'],
  },
} as never);

describe('forge_requirements on a project the caller holds no grant in', () => {
  it.each([
    ['link_design', { requirement: 'REQ-1', workflow: 'checkout' }],
    ['unlink_design', { requirement: 'REQ-1', workflow: 'checkout' }],
    ['create', { title: 'A wish', designs: ['checkout'] }],
  ])('%s is refused project.write before a design is looked up', async (action, args) => {
    looked.designs = 0;
    await expect(tool.handler({ action, projectId: PROJECT, ...args })).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('project.write'),
    });
    expect(looked.designs).toBe(0);
  });
});
