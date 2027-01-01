import { beforeAll, describe, expect, it } from 'vitest';
import { registerAllIntegrations } from '../integration-registry.js';
import { connectionCreateSchema, updateSchema } from './provider-schemas.js';

function said(result: { success: boolean; error?: { issues: { message: string }[] } }): string {
  return (result.error?.issues ?? []).map((issue) => issue.message).join(' | ');
}

describe('an integration write refuses a key it does not take (ISS-2421)', () => {
  beforeAll(() => registerAllIntegrations());

  it('refuses bindingConfig on the integration PATCH, naming where bindings are written', () => {
    // flexcore c54d749f, 2027-01-01: this body answered 200 and wrote nothing.
    const result = updateSchema.safeParse({ bindingConfig: { targets: ['primary', 'staging'] } });
    expect(result.success).toBe(false);
    expect(said(result)).toContain('`bindingConfig`');
    expect(said(result)).toContain('PUT /api/projects/:projectId/bindings/:bindingId');
  });

  it('refuses any other unknown key on the PATCH, naming it and the keys it takes', () => {
    const result = updateSchema.safeParse({ active: true, secret: { token: 'x' } });
    expect(result.success).toBe(false);
    expect(said(result)).toContain('`secret`');
    expect(said(result)).toContain('secrets');
  });

  it('takes a PATCH of known keys as before', () => {
    const result = updateSchema.safeParse({
      active: false,
      instructions: 'read only',
      config: { a: 1 },
    });
    expect(result.success).toBe(true);
  });

  it('refuses an unknown key on the connection create, naming it', () => {
    const result = connectionCreateSchema.safeParse({ provider: 'github', bindingConfig: {} });
    expect(result.success).toBe(false);
    expect(said(result)).toContain('`bindingConfig`');
  });
});
