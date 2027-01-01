// @direct-test-of packages/core/src/middleware/zod-validator.ts
// @direct-test-of packages/core/src/servers/order-values.ts
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { registerAllIntegrations } from '../integration-registry.js';
import { zValidator } from '../middleware/zod-validator.js';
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

describe('the request validator names a field-name key and keeps the schema message (ISS-2421 c1)', () => {
  // the judge's body on forge-dev 0.4.0-dev.1201 answered `Unrecognized key: "<key #0>"`
  const app = new Hono();
  app.patch('/integrations/:id', zValidator('json', updateSchema), (c) => c.json({}));
  app.post('/integration-connections', zValidator('json', connectionCreateSchema), (c) =>
    c.json({}),
  );
  const send = async (method: string, path: string, json: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(json),
    });
    return { status: res.status, text: await res.text() };
  };

  beforeAll(async () => {
    registerAllIntegrations();
    // register the servers key screen the way the route registry does
    await import('../servers/order-shapes.js');
  });

  it('the PATCH names bindingConfig and the bindings PUT', async () => {
    const out = await send('PATCH', '/integrations/x', {
      bindingConfig: { targets: ['primary', 'staging'] },
    });
    expect(out.status).toBe(400);
    expect(out.text).toContain('`bindingConfig`');
    expect(out.text).toContain('PUT /api/projects/:projectId/bindings/:bindingId');
    expect(out.text).not.toContain('<key #');
  });

  it('the connection create names bindingConfig and the bindings PUT', async () => {
    const out = await send('POST', '/integration-connections', {
      provider: 'github',
      bindingConfig: { targets: ['primary', 'staging'] },
    });
    expect(out.status).toBe(400);
    expect(out.text).toContain('`bindingConfig`');
    expect(out.text).toContain('PUT /api/projects/:projectId/bindings/:bindingId');
    expect(out.text).not.toContain('<key #');
  });

  it('a secret-looking key stays masked, and the schema message around it is kept', async () => {
    const token = 'k7Qz2mXp9LwR4tVb8NcY3hJd6FsG1aEu5oKi0TyW';
    for (const [method, path, json] of [
      ['PATCH', '/integrations/x', { [token]: 1 }],
      ['POST', '/integration-connections', { provider: 'github', [token]: 1 }],
    ] as const) {
      const out = await send(method, path, json);
      expect(out.status).toBe(400);
      expect(out.text).not.toContain(token);
      expect(out.text).not.toContain(token.slice(0, 12));
      expect(out.text).toContain('<key #0>');
      expect(out.text).toContain('takes no');
    }
  });
});
